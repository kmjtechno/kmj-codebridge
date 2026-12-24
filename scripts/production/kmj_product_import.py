#!/usr/bin/python3 -I
"""KMJ release handoff, Python 3.11+. No publishing, no CI signing credentials.

Builder (unprivileged, existing restricted SFTP alias with pinned host key):
  python3 -I bridge.py send kmj-omnidesk 1.0.1 KMJ-OmniDesk-1.0.1-setup.exe kmj-drop
Or use an existing gh login on the builder to pull the exact release asset:
  python3 -I bridge.py github kmj-omnidesk 1.0.1 KMJ-OmniDesk-1.0.1-setup.exe kmj-omnidesk-releases kmj-drop
Send prints a proposed approval. Independently verify its hash and size.
On Elite, create /etc/kmj-product-import (root:root 0700). Put each approved
JSON record there as a separate root-owned *.json file (0644 or tighter).
For internal signing of a fresh EXE change windows to true before approval.
The existing non-root SFTP account must land in /var/spool/kmj-product-drop.
Never give it access to approvals, private keys or host commands.
Install as root via python3 -I bridge.py install (local scan every minute).
Keep the existing signing timer. Use 'test' without privileges for offline QA.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

PIN = 'db3b59e8e619a60950319971cfffd0e088dcbb5dd82780cc1af89b4196683d2f'
SIGN = '/usr/local/bin/kmj-sign'
BASE = Path('/var/lib/kmj-product-sign')
RESULTS = Path('/var/lib/kmj-product-sign-results')
RULES = Path('/etc/kmj-product-import')
DROP = Path('/var/spool/kmj-product-drop')


def check(ok):
    if not ok:
        raise ValueError('Invalid approval, artifact or receipt')


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def validate(r):
    check(set(r) == {'product', 'version', 'name', 'sha256', 'size', 'windows'})
    for k in ('product', 'version'):
        check(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}', r[k]))
    check(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._+() -]{0,169}', r['name']))
    check(r['name'] not in ('manifest.json', 'manifest.sig', 'request.json'))
    check(re.fullmatch('[a-f0-9]{64}', r['sha256']))
    check(type(r['size']) is int and 0 < r['size'] <= 2**31)
    check(type(r['windows']) is bool and (not r['windows'] or r['name'].lower().endswith('.exe')))
    return hashlib.sha256(json.dumps([r['product'], r['version'], r['name']]).encode()).hexdigest()


def send(product, version, file, host):
    src = Path(file)
    check(src.is_file() and not src.is_symlink() and re.fullmatch('[A-Za-z0-9][A-Za-z0-9.-]*', host))
    r = dict(product=product, version=version, name=src.name, size=src.stat().st_size,
             sha256=sha(src), windows=False)
    validate(r)
    print(json.dumps(r), flush=True)
    subprocess.run(['scp', '-B', '-oStrictHostKeyChecking=yes', str(src.resolve()),
                    host + ':' + r['sha256']], check=True)


def github(product, version, name, repo, host):
    """Run only on the builder with existing gh read access, including drafts."""
    check(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}', repo))
    validate(dict(product=product, version=version, name=name, size=1, sha256='0'*64, windows=False))
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['gh', 'release', 'download', 'v' + version, '--repo',
                        'github.com/kmjtechno/' + repo, '--pattern', name, '--dir', tmp], check=True)
        send(product, version, Path(tmp) / name, host)


def stage(r, drop, tmp):
    validate(r)
    dst = tmp / r['name']
    fd = os.open(drop / r['sha256'], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as source:
        info = os.fstat(fd)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == r['size'])
        with dst.open('xb') as out:
            remaining = r['size']
            while remaining:
                block = source.read(min(remaining, 1048576))
                check(block)
                out.write(block)
                remaining -= len(block)
            check(not source.read(1))
    check(sha(dst) == r['sha256'])
    return dst


def process(r):
    key = validate(r)
    product, version, name = (r[k] for k in ('product', 'version', 'name'))
    job = BASE / 'approved' / key
    receipt = RESULTS / key
    if not job.exists():
        if not (DROP / r['sha256']).exists():
            return 'WAITING'
        with tempfile.TemporaryDirectory(dir='/var/tmp') as tmp:
            src = stage(r, DROP, Path(tmp))
            subprocess.run([SIGN, 'approve', product, version, src, r['sha256']] +
                           (['--windows'] if r['windows'] else []), check=True)
    check(json.loads((job / 'request.json').read_bytes()) == {k:v for k,v in r.items() if k != 'size'})
    if not receipt.exists():
        return 'QUEUED'
    pub = BASE / 'public/release.pub'
    check(sha(pub) == PIN)
    artifact = (receipt if r['windows'] else job) / name
    subprocess.run([SIGN, 'verify', pub, product, version, artifact, receipt], check=True)
    m = json.loads((receipt / 'manifest.json').read_bytes())
    check(m['source_sha256'] == r['sha256'] and m['windows_self_signed'] is r['windows'])
    check(r['windows'] or m['sha256'] == r['sha256'])
    return 'VERIFIED'


def scan():
    check(os.getuid() == 0 and sha(BASE / 'public/release.pub') == PIN)
    os.umask(0o077)
    os.environ.clear()
    os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin'
    info = RULES.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    check(stat.S_ISDIR(DROP.lstat().st_mode))
    failed = False
    for path in sorted(RULES.glob('*.json')):
        try:
            info = path.lstat()
            check(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
            print(path.name, process(json.loads(path.read_bytes())))
        except Exception as e:
            print(path.name, 'REJECTED', type(e).__name__, file=sys.stderr)
            failed = True
    return int(failed)


def install():
    """Install the importer only. No keys, users, SSH policies or signer changes."""
    check(os.getuid() == 0 and sha(BASE / 'public/release.pub') == PIN)
    check(Path(SIGN).is_file())
    test()
    RULES.mkdir(mode=0o700, exist_ok=True)
    DROP.mkdir(mode=0o700, exist_ok=True)
    for folder in (RULES, DROP):
        check(stat.S_ISDIR(folder.lstat().st_mode))
    check(RULES.stat().st_uid == 0 and not RULES.stat().st_mode & 0o022)
    service = b"""[Unit]
Description=Import digest-approved KMJ builds
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/bin/kmj-product-import scan
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
NoNewPrivileges=yes
ProtectHome=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/kmj-product-sign/approved
InaccessiblePaths=/etc/kmj-product-sign
CapabilityBoundingSet=CAP_DAC_READ_SEARCH
UMask=0077
"""
    timer = b"""[Unit]
Description=Check approved KMJ build uploads
[Timer]
OnActiveSec=10s
OnUnitInactiveSec=60s
AccuracySec=5s
[Install]
WantedBy=timers.target
"""
    unit = Path('/etc/systemd/system/kmj-product-import')
    files = {Path('/usr/local/bin/kmj-product-import'): Path(__file__).read_bytes(),
             unit.with_suffix('.service'): service, unit.with_suffix('.timer'): timer}
    for path, content in files.items():
        check(not path.is_symlink() and (not path.exists() or
              (path.stat().st_uid == 0 and not path.stat().st_mode & 0o022 and path.read_bytes() == content)))
    for path, content in files.items():
        if not path.exists():
            with path.open('xb') as f:
                f.write(content)
            path.chmod(0o644)
    for args in [('daemon-reload',), ('start', 'kmj-product-import.service'),
                 ('enable', '--now', 'kmj-product-import.timer'),
                 ('is-active', 'kmj-product-sign.timer', 'kmj-product-import.timer')]:
        subprocess.run(['/usr/bin/systemctl', *args], check=True)


def test():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        data = b'fixture'
        h = hashlib.sha256(data).hexdigest()
        src = root / h
        src.write_bytes(data)
        r = dict(product='kmj-omnidesk', version='1.0.1', name='setup.exe',
                 size=len(data), sha256=h, windows=True)
        check(stage(r, root, root).read_bytes() == data)
        (root / r['name']).unlink()
        for change in [dict(version='../'), dict(name='../a'), dict(size=1), dict(windows=1)]:
            try:
                stage(r | change, root, root)
            except ValueError:
                continue
            raise AssertionError(change)
        src.write_bytes(b'altered')
        try:
            stage(r, root, root)
        except ValueError:
            pass
        else:
            raise AssertionError('Accepted tampering')
        print('HANDOFF_TEST=PASS')


if __name__ == '__main__':
    if sys.argv[1:] == ['scan']:
        sys.exit(scan())
    elif sys.argv[1:] == ['install']:
        install()
    elif sys.argv[1:] == ['test']:
        test()
    elif len(sys.argv) == 7 and sys.argv[1] == 'github':
        github(*sys.argv[2:])
    elif len(sys.argv) == 6 and sys.argv[1] == 'send':
        send(*sys.argv[2:])
    else:
        sys.exit(__doc__)
