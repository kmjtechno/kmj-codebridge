"""Local release preparation for KMJ builders, Python 3.11+.

Run as the unprivileged builder, outside any untrusted checkout.
  python -I kmj_builder.py prepare kmj-omnidesk 1.0.1 FILE --windows
  python -I kmj_builder.py upload REQUEST_DIRECTORY
Repeat upload for a failed transfer. The queue resides under the builder's
home. The independently provisioned kmj-drop SSH alias must point to an
upload-only SFTP account with a pinned host key. No automatic enrollment.
Never copy proposed requests into approval directories without independent
digest review. This client cannot authorize, sign, deploy or publish.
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
import tempfile

PRODUCTS = frozenset('kmj-' + s for s in (
    'omnidesk calibration-studio calibration-pro cinecore motiondirector forge '
    'agent autonomous-cloud-ide cloudos mail-engine kristi mirage modelfabric '
    'main-platform codebridge').split())
ROOT = Path.home() / '.kmj-signing-outbox'
LIMIT = 2**31


def require(ok):
    if not ok:
        raise ValueError('Invalid or conflicting build; nothing sent')


def identity(r):
    require(set(r) == {'product', 'version', 'name', 'size', 'sha256', 'windows'})
    require(r['product'] in PRODUCTS)
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}', r['version']))
    name = r['name']
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._+() -]{0,169}', name))
    require(not name.endswith(('.', ' ')) and name.lower().endswith(
        ('.exe', '.msi', '.zip', '.tar.gz', '.tgz', '.msix', '.deb', '.rpm', '.dmg', '.appimage', '.apk', '.pkg')))
    require(type(r['size']) is int and 0 < r['size'] <= LIMIT)
    require(re.fullmatch('[a-f0-9]{64}', r['sha256']))
    require(type(r['windows']) is bool and (not r['windows'] or name.lower().endswith('.exe')))
    if r['product'] == 'kmj-omnidesk' and name.lower().endswith('.exe'):
        require(name == 'KMJ-OmniDesk-' + r['version'] + '-setup.exe')
    return hashlib.sha256(json.dumps([r['product'], r['version'], name]).encode()).hexdigest()


def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def regular(p):
    t = p.lstat()
    require(stat.S_ISREG(t.st_mode) and t.st_nlink == 1 and 0 < t.st_size <= LIMIT)
    return t.st_size


def inspect(folder):
    require(folder.parent == ROOT and not folder.is_symlink() and not ROOT.is_symlink())
    proposal = folder / 'proposal.json'
    require(regular(proposal) < 4096)
    r = json.loads(proposal.read_bytes())
    require(identity(r) == folder.name)
    src = folder / r['name']
    require(regular(src) == r['size'] and digest(src) == r['sha256'])
    return r


def prepare(product, version, src, windows=False):
    size = regular(src)
    r = dict(product=product, version=version, name=src.name, size=size,
             windows=windows, sha256=digest(src))
    dest = ROOT / identity(r)
    ROOT.mkdir(mode=0o700, exist_ok=True)
    require(not ROOT.is_symlink())
    if dest.exists():
        require(inspect(dest) == r)
        return dest
    with tempfile.TemporaryDirectory(dir=ROOT) as scratch:
        tmp = Path(scratch) / 'snapshot'
        tmp.mkdir(mode=0o700)
        copy = tmp / src.name
        shutil.copyfile(src, copy)
        require(regular(copy) == size and digest(copy) == r['sha256'])
        (tmp / 'proposal.json').write_text(json.dumps(r, sort_keys=True), encoding='utf-8')
        tmp.rename(dest)
    return dest


def upload(folder):
    r = inspect(folder)
    scp = (str(Path(os.environ['SystemRoot']) / 'System32/OpenSSH/scp.exe')
           if os.name == 'nt' else '/usr/bin/scp')
    subprocess.run([scp, '-B', '-oStrictHostKeyChecking=yes', '-oConnectTimeout=10',
                    '-oForwardAgent=no', str(folder / r['name']), 'kmj-drop:' + r['sha256']],
                   timeout=600, check=True, stdin=subprocess.DEVNULL)
    require(inspect(folder) == r)
    print('TRANSFERRED_PENDING_APPROVAL', folder.name)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    p = commands.add_parser('prepare')
    p.add_argument('product', choices=sorted(PRODUCTS))
    p.add_argument('version')
    p.add_argument('file', type=Path)
    p.add_argument('--windows', action='store_true', help='Internal self-signed EXE copy only')
    p.add_argument('--send', action='store_true')
    commands.add_parser('upload').add_argument('folder', type=Path)
    args = parser.parse_args()
    if args.action == 'prepare':
        job = prepare(args.product, args.version, args.file, args.windows)
        print('PREPARED', job, flush=True)
        if args.send:
            upload(job)
    else:
        upload(args.folder)
