"""Fetch only owner-approved public release assets for the existing offline importer.

Requires root installation on KMJ-elite and Python 3.11+. No GH, network or
key access is added to the signer. Existing rules stay local. To enable pull,
use an owner-created github-*.json approval in /etc/kmj-product-import with
the existing product/version/name/sha256/size/windows fields. Version excludes
the v prefix. Only publishable public filenames are allowed in these rules.
After verifying an independent receipt, the owner may enable a future public asset:
  python3 -I /usr/local/bin/kmj-release-fetch approve PRODUCT VERSION FILENAME SIZE SHA256
An optional trailing --windows requests a separate internal copy for EXEs.
Private builds may still arrive by restricted SFTP. No publication or updates.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
from urllib.parse import quote, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler

RULES = Path('/etc/kmj-product-import')
DROP = Path('/var/spool/kmj-product-drop')
QUEUE = Path('/var/lib/kmj-product-sign/approved')
EXE = Path('/usr/local/bin/kmj-release-fetch')
IMPORT = Path('/usr/local/bin/kmj-product-import')
IMPORT_PIN = '8ae11e5125ab7fa602a0a163d97f99076a2f419b6b90f19b9692639392348e14'
PRODUCTS = frozenset('kmj-' + slug for slug in (
    'omnidesk calibration-studio calibration-pro cinecore motiondirector forge '
    'agent autonomous-cloud-ide cloudos mail-engine kristi mirage modelfabric '
    'main-platform codebridge').split())
REPOS = {'kmj-omnidesk': 'kmj-omnidesk-releases',
         'kmj-calibration-studio': 'KMJ-Calibration-Studio'}
SERVICE = """[Unit]
Description=Stage exact approved KMJ assets for offline import
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/bin/kmj-release-fetch scan
UMask=0077
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ReadWritePaths=/var/spool/kmj-product-drop
ProtectHome=yes
InaccessiblePaths=/etc/kmj-product-sign
NoNewPrivileges=yes
TimeoutStartSec=20min
"""
TIMER = """[Unit]
Description=Check explicitly enabled KMJ release inputs
[Timer]
OnActiveSec=10s
OnUnitInactiveSec=10min
AccuracySec=30s
[Install]
WantedBy=timers.target
"""


def check(value):
    if not value:
        raise ValueError('Rejected release input')


def protected(path, directory=False):
    st = path.lstat()
    check((stat.S_ISDIR if directory else stat.S_ISREG)(st.st_mode))
    check(st.st_uid == 0 and not st.st_mode & 0o022)


def validate(r):
    check(set(r) == {'product', 'version', 'name', 'size', 'sha256', 'windows'})
    check(r['product'] in PRODUCTS)
    check(re.fullmatch(r'[0-9][a-zA-Z0-9._+-]{0,79}', r['version']))
    check(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._+() -]{0,169}', r['name']))
    check(r['name'].lower().endswith(('.exe', '.msi', '.zip', '.tar.gz', '.tgz',
          '.msix', '.deb', '.rpm', '.dmg', '.appimage', '.apk', '.pkg')))
    check(type(r['size']) is int and 0 < r['size'] <= 2**31)
    check(type(r['windows']) is bool and (not r['windows'] or r['name'].lower().endswith('.exe')))
    check(re.fullmatch('[a-f0-9]{64}', r['sha256']))
    fields = [r[k] for k in ('product', 'version', 'name')]
    return hashlib.sha256(json.dumps(fields).encode()).hexdigest()


def address(r):
    validate(r)
    repo = REPOS.get(r['product'], r['product'])
    return ('https://github.com/kmjtechno/' + repo + '/releases/download/v' +
            quote(r['version'], safe='') + '/' + quote(r['name'], safe=''))


class AssetRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urlsplit(newurl)
        check(dest.scheme == 'https' and dest.netloc in
              {'release-assets.githubusercontent.com', 'objects.githubusercontent.com'})
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def copy_exact(src, out, r):
    left = r['size']
    h = hashlib.sha256()
    while left:
        block = src.read(min(1048576, left))
        check(block)
        left -= len(block)
        h.update(block)
        out.write(block)
    check(not src.read(1) and h.hexdigest() == r['sha256'])


def download(r):
    check(os.getuid() != 0)
    opener = build_opener(AssetRedirect())
    with opener.open(address(r), timeout=30) as response:
        check(response.status == 200)
        copy_exact(response, sys.stdout.buffer, r)


def receive(r):
    # The network client runs with an ephemeral identity, outside the offline
    # service. Only bytes from its stdout are handled by the privileged parent.
    validate(r)
    cmd = ['/usr/bin/systemd-run', '--quiet', '--pipe', '--wait', '--collect',
           '-p', 'DynamicUser=yes', '-p', 'ProtectSystem=strict',
           '-p', 'PrivateDevices=yes', '-p', 'PrivateTmp=yes', '-p', 'ProtectHome=yes',
           '-p', 'NoNewPrivileges=yes', '-p', 'CapabilityBoundingSet=',
           '-p', 'RuntimeMaxSec=300', '-p', 'MemoryMax=192M',
           '-p', 'InaccessiblePaths=/etc/kmj-product-sign /var/lib/kmj-product-sign /var/spool/kmj-product-drop',
           '/usr/bin/python3', '-I', str(EXE), 'download', json.dumps(r)]
    with tempfile.TemporaryDirectory(dir=DROP) as tmp:
        f = Path(tmp) / 'payload'
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
            try:
                with f.open('xb') as out:
                    copy_exact(proc.stdout, out, r)
                    out.flush()
                    os.fsync(out.fileno())
                check(proc.wait(timeout=20) == 0)
            finally:
                if proc.poll() is None:
                    proc.kill()
        os.link(f, DROP / r['sha256'])


def scan():
    protected(RULES, True)
    protected(DROP, True)
    protected(QUEUE, True)
    failed = False
    for path in sorted(RULES.glob('github-*.json')):
        try:
            protected(path)
            check(path.stat().st_size < 4096)
            r = json.loads(path.read_bytes())
            key = validate(r)
            if (QUEUE / key).exists():
                stored = json.loads((QUEUE / key / 'request.json').read_bytes())
                check(stored == {k: v for k, v in r.items() if k != 'size'})
                continue
            dest = DROP / r['sha256']
            if dest.exists():
                protected(dest)
                check(dest.stat().st_size == r['size'])
                with dest.open('rb') as file:
                    check(hashlib.file_digest(file, 'sha256').hexdigest() == r['sha256'])
                continue
            check(shutil.disk_usage(DROP).free > r['size'] * 3 + 2**30)
            receive(r)
            print('STAGED_PENDING_IMPORT', key)
        except Exception as e:
            failed = True
            print('REJECTED', path.name, type(e).__name__, file=sys.stderr)
    return int(failed)


def approve(args):
    check(len(args) == 5 or (len(args) == 6 and args[-1] == '--windows'))
    product, version, name, size, digest = args[:5]
    r = dict(product=product, version=version, name=name, size=int(size), sha256=digest,
             windows=len(args) == 6)
    key = validate(r)
    protected(RULES, True)
    protected(QUEUE, True)
    queued = QUEUE / key
    if queued.exists():
        check(json.loads((queued / 'request.json').read_bytes()) ==
              {k: v for k, v in r.items() if k != 'size'})
        check((queued / name).stat().st_size == r['size'])
    dest = RULES / ('github-' + key + '.json')
    for path in RULES.glob('*.json'):
        protected(path)
        check(path.stat().st_size < 4096)
        old = json.loads(path.read_bytes())
        if all(old.get(k) == r[k] for k in ('product', 'version', 'name')):
            check(old == r)
    if not dest.exists():
        with tempfile.TemporaryDirectory(dir=RULES) as tmp:
            file = Path(tmp) / 'request'
            file.write_text(json.dumps(r, sort_keys=True))
            file.chmod(0o600)
            os.link(file, dest)
    print('APPROVED_FOR_IMPORT', key)


def install():
    for d in (RULES, DROP, QUEUE):
        protected(d, True)
    for service in ('kmj-product-import.timer', 'kmj-product-sign.timer'):
        subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', service], check=True)
    unit = Path('/etc/systemd/system/kmj-release-fetch')
    files = {EXE: Path(__file__).read_bytes(), unit.with_suffix('.service'): SERVICE.encode(),
             unit.with_suffix('.timer'): TIMER.encode()}
    for path, data in files.items():
        if path.exists() or path.is_symlink():
            protected(path)
            check(path.read_bytes() == data)
    for path, data in files.items():
        if not path.exists():
            with path.open('xb') as out:
                out.write(data)
            path.chmod(0o644)
    for args in [('daemon-reload',), ('start', 'kmj-release-fetch.service'),
                 ('enable', '--now', 'kmj-release-fetch.timer'),
                 ('is-active', 'kmj-release-fetch.timer')]:
        subprocess.run(['/usr/bin/systemctl', *args], check=True)


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == 'download':
        download(json.loads(sys.argv[2]))
    else:
        check(os.getuid() == 0 and socket.gethostname().split('.')[0].lower() == 'kmj-elite')
        os.umask(0o077)
        os.environ.clear()
        os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin'
        protected(IMPORT)
        check(hashlib.sha256(IMPORT.read_bytes()).hexdigest() == IMPORT_PIN)
        if sys.argv[1:] == ['install']:
            install()
        elif sys.argv[1:2] == ['approve']:
            approve(sys.argv[2:])
        elif sys.argv[1:] == ['scan']:
            sys.exit(scan())
        else:
            sys.exit(__doc__)
