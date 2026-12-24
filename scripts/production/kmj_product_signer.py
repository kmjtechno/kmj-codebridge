"""KMJ offline release signer. Run with python3 -I. No network or publish step.

Root installs once. An approved release pipeline runs:
kmj-sign approve PRODUCT VERSION FILE SHA256 [--windows]
Use the independent build receipt as SHA256. The timer signs approved copies.
Verify with a separately pinned public key:
kmj-sign verify PUBLIC_KEY PRODUCT VERSION FILE RECEIPT_DIRECTORY
For Windows mode verify the signed copy. Never install this private test
certificate as a public trust root. Keep root-only keys in encrypted backups.
Stop with systemctl disable --now kmj-product-sign.timer
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

BASE = Path('/var/lib/kmj-product-sign')
KEYS = Path('/etc/kmj-product-sign')
BIN = Path('/usr/local/bin/kmj-sign')
UNIT = Path('/etc/systemd/system/kmj-product-sign')
SERVICE = """[Unit]
Description=KMJ approved release signatures
[Service]
Type=oneshot
DynamicUser=yes
StateDirectory=kmj-product-sign-results
StateDirectoryMode=0755
LoadCredential=release.key:/etc/kmj-product-sign/release.key
LoadCredential=windows.key:/etc/kmj-product-sign/windows.key
ExecStart=/usr/local/bin/kmj-sign worker
UMask=0022
PrivateTmp=yes
PrivateDevices=yes
PrivateNetwork=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_UNIX
LimitCORE=0
TimeoutStartSec=10min
"""
TIMER = """[Unit]
Description=Sign approved KMJ products
[Timer]
OnActiveSec=10s
OnUnitInactiveSec=60s
AccuracySec=5s
[Install]
WantedBy=timers.target
"""
RESULTS = Path('/var/lib/kmj-product-sign-results')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args):
    subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def identity(product, version, name):
    for value in (product, version):
        require(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}', value), 'Invalid product/version')
    require(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._+() -]{0,169}', name)
            and name not in ('manifest.json', 'manifest.sig', 'request.json'), 'Invalid filename')
    return hashlib.sha256(json.dumps([product, version, name]).encode()).hexdigest()


def approve(queue, product, version, source, expected, windows=False):
    name = source.name
    target = queue / identity(product, version, name)
    require(source.is_file() and not source.is_symlink(), 'Regular file required')
    require(not windows or source.suffix.lower() == '.exe', 'Windows mode requires an EXE')
    require(re.fullmatch('[a-fA-F0-9]{64}', expected), 'Expected SHA-256 required')
    req = dict(product=product, version=version, name=name, sha256=expected.lower(), windows=windows)
    if target.exists():
        require(json.loads((target / 'request.json').read_text()) == req, 'Version already reserved')
        return target
    with tempfile.TemporaryDirectory(dir=queue) as tmp:
        stage = Path(tmp) / 'job'
        stage.mkdir(mode=0o755)
        dest = stage / name
        shutil.copyfile(source, dest)
        require(digest(dest) == req['sha256'], 'Build digest mismatch')
        dest.chmod(0o644)
        request = stage / 'request.json'
        request.write_text(json.dumps(req))
        request.chmod(0o644)
        stage.chmod(0o755)
        stage.rename(target)
    return target


def verify(pub, product, version, artifact, folder):
    manifest = folder / 'manifest.json'
    run('openssl', 'pkeyutl', '-verify', '-pubin', '-inkey', pub, '-rawin',
        '-in', manifest, '-sigfile', folder / 'manifest.sig')
    m = json.loads(manifest.read_text())
    require((m['schema'], m['product'], m['version'], m['name']) ==
            ('kmj.release.v1', product, version, artifact.name), 'Wrong release')
    require(m['size'] == artifact.stat().st_size and digest(artifact) == m['sha256'], 'Changed file')


def sign(job, out, creds, public):
    req = json.loads((job / 'request.json').read_text())
    product, version, name = (req[k] for k in ('product', 'version', 'name'))
    require(job.name == identity(product, version, name), 'Wrong queue path')
    src = job / name
    dest = out / job.name
    if dest.exists():
        return
    require(digest(src) == req['sha256'], 'Changed input')
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        stage = Path(tmp) / 'receipt'
        stage.mkdir()
        artifact = src
        if req['windows']:
            artifact = stage / name
            cert = public / 'windows.crt'
            run('osslsigncode', 'sign', '-certs', cert, '-key', creds / 'windows.key',
                '-h', 'sha256', '-in', src, '-out', artifact)
            run('osslsigncode', 'verify', '-CAfile', cert, '-in', artifact)
        data = dict(schema='kmj.release.v1', product=product, version=version, name=name,
                    source_sha256=req['sha256'], sha256=digest(artifact), size=artifact.stat().st_size,
                    windows_self_signed=req['windows'])
        manifest = stage / 'manifest.json'
        manifest.write_bytes(json.dumps(data, sort_keys=True, separators=(',', ':')).encode())
        run('openssl', 'pkeyutl', '-sign', '-inkey', creds / 'release.key',
            '-rawin', '-in', manifest, '-out', stage / 'manifest.sig')
        verify(public / 'release.pub', product, version, artifact, stage)
        stage.rename(dest)
        print('SIGNED', product, version, name, dest)


def generate(keys, public):
    run('openssl', 'genpkey', '-algorithm', 'ED25519', '-out', keys / 'release.key')
    run('openssl', 'pkey', '-in', keys / 'release.key', '-pubout', '-out', public / 'release.pub')
    run('openssl', 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '365',
        '-subj', '/O=KMJ TECHNO/CN=KMJ TECHNO Internal Code Signing',
        '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'extendedKeyUsage=codeSigning',
        '-addext', 'keyUsage=critical,digitalSignature', '-keyout', keys / 'windows.key',
        '-out', public / 'windows.crt')
    for f in keys.iterdir():
        f.chmod(0o600)
    for f in public.iterdir():
        f.chmod(0o644)


def test():
    with tempfile.TemporaryDirectory() as tmp:
        q, out, keys, pub = [Path(tmp) / s for s in ('q', 'out', 'keys', 'public')]
        for d in (q, out, keys, pub):
            d.mkdir()
        generate(keys, pub)
        for product in ('OmniDesk', 'Studio', 'CloudOS'):
            src = Path(tmp) / 'sample.bin'
            src.write_bytes(product.encode())
            job = approve(q, product, 'test', src, digest(src))
            sign(job, out, keys, pub)
            sign(job, out, keys, pub)
            src.write_bytes(b'altered')
            try:
                verify(pub / 'release.pub', product, 'test', src, out / job.name)
            except ValueError:
                continue
            raise RuntimeError('Tamper accepted')
        print('SELFTEST=PASS')


def install():
    os.umask(0o022)
    test()
    script = b'#!/usr/bin/python3 -I\n' + Path(__file__).read_bytes().removeprefix(b'#!/usr/bin/python3 -I\n')
    files = {BIN: script, UNIT.with_suffix('.service'): SERVICE.encode(), UNIT.with_suffix('.timer'): TIMER.encode()}
    for path, data in files.items():
        require(not path.is_symlink() and (not path.exists() or path.read_bytes() == data), 'Existing installation differs')
    if not KEYS.exists():
        require(not BASE.exists() and not RESULTS.exists(), 'Existing state requires recovery')
        KEYS.mkdir(mode=0o700)
        BASE.mkdir()
        (BASE / 'approved').mkdir()
        (BASE / 'public').mkdir()
        generate(KEYS, BASE / 'public')
    for folder in (BASE, BASE / 'approved', BASE / 'public'):
        require(not folder.is_symlink() and folder.stat().st_uid == 0, 'Unsafe owner')
        folder.chmod(0o755)
    require(not KEYS.is_symlink() and KEYS.stat().st_uid == 0 and
            stat.S_IMODE(KEYS.stat().st_mode) == 0o700, 'Unsafe key directory')
    for key in ('release.key', 'windows.key'):
        f = KEYS / key
        require(f.is_file() and not f.is_symlink() and f.stat().st_uid == 0 and
                stat.S_IMODE(f.stat().st_mode) == 0o600, 'Key protection failed')
    for path, data in files.items():
        if not path.exists():
            with path.open('xb') as handle:
                handle.write(data)
            path.chmod(0o755 if path == BIN else 0o644)
    run('systemctl', 'daemon-reload')
    probe = BASE / 'public/release.pub'
    job = approve(BASE / 'approved', 'KMJ-Signer', 'selftest-v1', probe, digest(probe))
    run('systemctl', 'start', 'kmj-product-sign.service')
    verify(probe, 'KMJ-Signer', 'selftest-v1', probe, RESULTS / job.name)
    print('SERVICE_VERIFY=PASS')
    run('systemctl', 'enable', '--now', 'kmj-product-sign.timer')
    run('systemctl', 'is-active', 'kmj-product-sign.timer')
    print('TIMER=ACTIVE PUBLIC_KEY_SHA256=' + digest(BASE / 'public/release.pub'))
    print('WINDOWS_TOOL=' + str(shutil.which('osslsigncode')))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest='cmd', required=True)
    for cmd in ('install', 'worker', 'test'):
        sub.add_parser(cmd)
    a = sub.add_parser('approve')
    a.add_argument('product')
    a.add_argument('version')
    a.add_argument('file', type=Path)
    a.add_argument('sha256')
    a.add_argument('--windows', action='store_true')
    v = sub.add_parser('verify')
    v.add_argument('public', type=Path)
    v.add_argument('product')
    v.add_argument('version')
    v.add_argument('file', type=Path)
    v.add_argument('folder', type=Path)
    args = p.parse_args()
    if args.cmd == 'test':
        test()
    elif args.cmd == 'verify':
        verify(args.public, args.product, args.version, args.file, args.folder)
        print('VERIFIED')
    elif args.cmd == 'worker':
        creds = Path(os.environ['CREDENTIALS_DIRECTORY'])
        failures = 0
        for job in (BASE / 'approved').iterdir():
            if re.fullmatch('[a-f0-9]{64}', job.name):
                try:
                    sign(job, RESULTS, creds, BASE / 'public')
                except Exception as e:
                    print('FAILED', job.name, type(e).__name__, file=sys.stderr)
                    failures += 1
        sys.exit(bool(failures))
    else:
        require(os.getuid() == 0, 'Root required')
        os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin'
        if args.cmd == 'install':
            install()
        else:
            require(not args.windows or shutil.which('osslsigncode'), 'Install osslsigncode first')
            job = approve(BASE / 'approved', args.product, args.version, args.file, args.sha256, args.windows)
            print('QUEUED', RESULTS / job.name)


if __name__ == '__main__':
    main()
