"""Lossless retirement of a detached worktree under owner maintenance.

Never deletes, resets, cleans, copies credentials, or force-prunes Git.
An owner-controlled host adapter must independently fence all writers and
queued work for the duration; this module is not a remote tool or grant.
"""
import os
from pathlib import Path
import re
import stat
import subprocess

LANE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,47}\Z")
SHA = re.compile(r"[a-f0-9]{40}\Z")
MAX_ARCHIVED = 64
MIN_FREE = 5 * 1024 ** 3


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def directory(folder):
    folder = Path(folder)
    need(folder.is_absolute() and folder.resolve(strict=True) == folder,
         "LANE_ARCHIVE_PATH_UNSAFE")
    s = folder.lstat()
    need(stat.S_ISDIR(s.st_mode), "LANE_ARCHIVE_PATH_UNSAFE")
    return (s.st_dev, s.st_ino, s.st_uid)


def git(root, *argv):
    """Run only as the enrolled repository owner, never elevated."""
    need(os.geteuid() != 0, "LANE_ARCHIVE_NONROOT_REQUIRED")
    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0",
           "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_NO_LAZY_FETCH": "1"}
    p = subprocess.run(["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-C",
                        str(root), *argv], stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                       timeout=60, env=env, check=False)
    need(p.returncode == 0 and len(p.stdout) <= 16 * 1024 * 1024,
         "LANE_ARCHIVE_GIT_FAILED")
    return p.stdout


def registry(root):
    raw = git(root, "worktree", "list", "--porcelain", "-z")
    need(raw.endswith(b"\0\0"), "LANE_ARCHIVE_REGISTRY_INVALID")
    result = {}
    for record in raw[:-2].split(b"\0\0"):
        fields = record.split(b"\0")
        need(fields[0].startswith(b"worktree "), "LANE_ARCHIVE_REGISTRY_INVALID")
        location = Path(os.fsdecode(fields[0][9:]))
        need(location.is_absolute() and location not in result,
             "LANE_ARCHIVE_REGISTRY_INVALID")
        result[location] = fields[1:]
    return result


def verify(root, target, head, locked=False):
    fields = registry(root).get(target, [])
    need(b"HEAD " + head.encode() in fields and b"detached" in fields
         and not any(x.startswith(b"prunable") for x in fields)
         and any(x.startswith(b"locked") for x in fields) == locked,
         "LANE_ARCHIVE_REGISTRY_IDENTITY_CHANGED")
    need(git(target, "rev-parse", "--verify", "HEAD").strip() == head.encode()
         and git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")
         == git(target, "rev-parse", "--path-format=absolute", "--git-common-dir"),
         "LANE_ARCHIVE_HEAD_CHANGED")


def sync(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def retire(root, active, archive, lane, head, assert_quiescent, *, minimum_free=MIN_FREE):
    """Move the whole checkout, preserving even ignored and untracked data.

    Paths must already exist and belong to the same nonroot enrolled user.
    No automatic unlock or reverse move on uncertainty; the original Git
    registration and directory are retained at whichever location owns them.
    """
    need(os.geteuid() != 0 and callable(assert_quiescent),
         "LANE_ARCHIVE_NONROOT_REQUIRED")
    need(type(lane) is str and LANE.fullmatch(lane)
         and type(head) is str and SHA.fullmatch(head),
         "LANE_ARCHIVE_INPUT_INVALID")
    root, active, archive = map(Path, (root, active, archive))
    original_parents = [directory(p) for p in (root, active, archive)]
    need(all(record[2] == os.geteuid() for record in original_parents),
         "LANE_ARCHIVE_OWNER_INVALID")
    need(active != archive and not active.is_relative_to(archive)
         and not archive.is_relative_to(active)
         and not active.is_relative_to(root) and not archive.is_relative_to(root)
         and not root.is_relative_to(active) and not root.is_relative_to(archive),
         "LANE_ARCHIVE_ROOT_OVERLAP")
    need(original_parents[1][0] == original_parents[2][0]
         and not archive.stat().st_mode & 0o077,
         "LANE_ARCHIVE_FILESYSTEM_OR_MODE_INVALID")
    need(len(list(archive.iterdir())) < MAX_ARCHIVED,
         "LANE_ARCHIVE_LIMIT_REVIEW_REQUIRED")
    space = os.statvfs(archive)
    need(space.f_bavail * space.f_frsize >= minimum_free,
         "LANE_ARCHIVE_STORAGE_REVIEW_REQUIRED")
    src, dest = active / lane, archive / (lane + "-" + head)
    need(not os.path.lexists(dest), "LANE_ARCHIVE_DESTINATION_EXISTS")
    identity = directory(src)
    need(identity[0] == original_parents[2][0] and identity[2] == os.geteuid(),
         "LANE_ARCHIVE_SOURCE_UNTRUSTED")

    def check():
        assert_quiescent()
        need([directory(p) for p in (root, active, archive)] == original_parents,
             "LANE_ARCHIVE_PARENT_CHANGED")

    check()
    verify(root, src, head)
    status = git(src, "status", "--porcelain", "-z", "--untracked-files=normal",
                 "--ignored=matching")
    check()
    need(directory(src) == identity and not os.path.lexists(dest),
         "LANE_ARCHIVE_SOURCE_CHANGED")
    # Git moves the actual directory and repairs its linked-worktree metadata.
    # No --force: locked worktrees and unsupported layouts remain untouched.
    git(root, "worktree", "move", str(src), str(dest))
    sync(active)
    sync(archive)
    check()
    need(not os.path.lexists(src) and directory(dest) == identity,
         "LANE_ARCHIVE_MOVE_UNVERIFIED")
    verify(root, dest, head)
    need(git(dest, "status", "--porcelain", "-z", "--untracked-files=normal",
             "--ignored=matching") == status, "LANE_ARCHIVE_STATUS_CHANGED")
    check()
    git(root, "worktree", "lock", "--reason", "KMJ retained owner work", str(dest))
    verify(root, dest, head, locked=True)
    check()
    return {"state": "RETAINED_LOCKED_WORKTREE", "laneId": lane, "head": head,
            "activeSlotReleased": True, "dataDeleted": False,
            "additionalExecutionSlots": False}
