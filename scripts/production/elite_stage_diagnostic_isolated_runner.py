#!/usr/bin/env python3
"""Source-only fixed staging diagnostic wrapper; runs inside the existing PG18 sandbox.

Never invoke on the host. The original reviewed runner is retained byte-for-byte.
This wrapper provides per-release Laravel scratch manifests and bounded missing-class
diagnostics; it does not grant a release approval or prove all baseline migrations.
"""
from __future__ import annotations

import hashlib
import os
import re
import sys
from pathlib import Path

ORIGINAL_SHA256 = "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9"
CACHE_KEYS = {
    "APP_PACKAGES_CACHE": "packages.php",
    "APP_SERVICES_CACHE": "services.php",
    "APP_CONFIG_CACHE": "config.php",
    "APP_ROUTES_CACHE": "routes.php",
    "APP_EVENTS_CACHE": "events.php",
}
STORAGE_DIRS = (
    "app/public", "framework/cache/data", "framework/sessions",
    "framework/views", "logs",
)
CLASS_ERROR = re.compile(
    r'(?:Target class\s*\[([A-Za-z_][A-Za-z0-9_\\]{0,159})\]\s*does not exist'
    r'|Class\s+["\x27]([A-Za-z_][A-Za-z0-9_\\]{0,159})["\x27]\s+not found)',
    re.IGNORECASE,
)


def scoped_env(tree, env):
    """Keep DB, nonce and app key unchanged; never share PHP cache between trees."""
    label = Path(tree).name
    if label not in ("previous", "candidate"):
        raise ValueError("INVALID_TREE_LABEL")
    scratch = Path(env["LARAVEL_STORAGE_PATH"]).parent
    if not scratch.is_absolute() or scratch.name.startswith("scope-"):
        raise ValueError("INVALID_SCRATCH")
    scope = scratch / ("scope-" + label)
    scope.mkdir(mode=0o700, exist_ok=True)
    if scope.is_symlink() or not scope.is_dir():
        raise ValueError("INVALID_SCOPE")
    storage = scope / "storage"
    for sub in STORAGE_DIRS:
        (storage / sub).mkdir(parents=True, exist_ok=True)
    result = dict(env)
    for key, filename in CACHE_KEYS.items():
        result[key] = str(scope / filename)
    result["LARAVEL_STORAGE_PATH"] = str(storage)
    result["VIEW_COMPILED_PATH"] = str(storage / "framework/views")
    return result


def missing_class(text):
    hits = {m.group(1) or m.group(2) for m in CLASS_ERROR.finditer(text)}
    return next(iter(hits)) if len(hits) == 1 else None


def install_wrappers(ns):
    artisan, checks = ns["artisan"], ns["run_checks"]

    def wrapped_artisan(tree, env, *args, log):
        offset = log.stat().st_size if log.is_file() else 0
        result = artisan(tree, scoped_env(tree, env), *args, log=log)
        if not result and log.is_file():
            with log.open("rb") as stream:
                stream.seek(max(offset, log.stat().st_size - 1048576))
                kind = missing_class(stream.read(1048576).decode("utf-8", "replace"))
            if kind:
                print("FAILURE_CATEGORY=MISSING_CLASS", flush=True)
                print("MISSING_CLASS=" + kind, flush=True)
            else:
                print("FAILURE_CATEGORY=UNCLASSIFIED", flush=True)
        return result

    def wrapped_checks(label, tree, env, scratch, *, workspace):
        return checks(label, tree, scoped_env(tree, env), scratch, workspace=workspace)

    ns["artisan"] = wrapped_artisan
    ns["run_checks"] = wrapped_checks
    # Never expose raw private database/application logs.
    ns["tail"] = lambda *args, **kwargs: None


def main():
    if os.geteuid() == 0 or len(sys.argv) != 1:
        raise ValueError("UNPRIVILEGED_FIXED_RUNNER_ONLY")
    source = Path(__file__).resolve().with_name("runner-original.py")
    raw = source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != ORIGINAL_SHA256:
        raise ValueError("ORIGINAL_RUNNER_PIN")
    ns = {"__name__": "pinned_original", "__file__": str(source)}
    exec(compile(raw, str(source), "exec"), ns)
    install_wrappers(ns)
    print("RELEASE_SCOPED_LARAVEL_CACHE=ENABLED", flush=True)
    return ns["main"]()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        print("STAGING_DIAGNOSTIC=BLOCKED", flush=True)
        sys.exit(2)
