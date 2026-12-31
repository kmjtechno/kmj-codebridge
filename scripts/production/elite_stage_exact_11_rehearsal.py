#!/usr/bin/env python3
"""Source-only direct 77→88 rehearsal in the existing disposable PG18 sandbox.

This is an additional runner, not a replacement for the reviewed 77→83→88
diagnostic. The trusted launcher must attest the immutable source copies and
stamp a private disposable clone with a fresh nonce. It must mount this file,
runner-original.py and elite_stage_diagnostic_isolated_runner.py together.
No staging/production DB or owner approval is accessed.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PREVIOUS_SHA = "190b39900034a92b2a0137bba5a7d1fb455bc463"
CANDIDATE_SHA = "412ac8d998c94789cf27a719e7b7cbdffbfb92cc"
ORIGINAL_PIN = "839aecb416d917b8d6576634920a159129638481f1ef96b81cb1353ce4821dc9"
SCOPED_PIN = "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7"
BASELINE_COUNT = 77
CANDIDATE_COUNT = 88
NEW_COUNT = 11
MAX_REGISTRY_BYTES = 65536
MAX_LOG_BYTES = 1048576
MIGRATION = re.compile(r"^[0-9]{4}_[0-9]{2}_[0-9]{2}_[0-9]{6}_[a-zA-Z0-9_]+$")


class ProofFailure(Exception):
    pass


def status(key, value):
    print(f"{key}={value}", flush=True)


def require(condition, category):
    if not condition:
        raise ProofFailure(category)


def pinned_module(path, expected):
    require(path.is_file() and not path.is_symlink(), "RUNNER_FILE")
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected, "RUNNER_PIN")
    ns = {"__name__": "pinned_module", "__file__": str(path)}
    exec(compile(raw, str(path), "exec"), ns)
    return ns


# Use Laravel's actual registry, including package-provider migration paths.
# Check the framework's connection, not only the separate psql connection.
REGISTRY_PHP = r"""
require 'vendor/autoload.php';
$app = require 'bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$conn = $app['db']->connection();
$row = $conn->selectOne("select current_database() as db, current_user as role,
    current_setting('server_version_num') as version,
    coalesce(shobj_description(oid,'pg_database'),'') as nonce
    from pg_database where datname=current_database()");
$migrator = $app->make('migrator');
$files = $migrator->getMigrationFiles(array_merge(
    $migrator->paths(), [$app->databasePath().'/migrations']));
echo json_encode(['identity' => (array) $row, 'migrations' => array_keys($files)],
    JSON_THROW_ON_ERROR);
"""


def registry(scope, tree, env, db, nonce):
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        result = subprocess.run(
            ["php", "-d", "variables_order=EGPCS", "-r", REGISTRY_PHP],
            cwd=tree, env=scope["scoped_env"](tree, env), stdout=out,
            stderr=err, timeout=120, check=False,
        )
        require(result.returncode == 0, "REGISTRY_BOOT")
        require(out.tell() <= MAX_REGISTRY_BYTES, "REGISTRY_OUTPUT_SIZE")
        out.seek(0)
        info = json.loads(out.read(MAX_REGISTRY_BYTES))
    identity = info["identity"]
    require(identity["db"] == db["DB_DATABASE"] and
            identity["role"] == db["DB_USERNAME"] and
            int(identity["version"]) // 10000 == 18 and
            identity["nonce"] == "kmj-disposable-rehearsal:" + nonce,
            "LARAVEL_DB_ATTESTATION")
    names = info["migrations"]
    require(isinstance(names, list) and len(names) == len(set(names))
            and all(isinstance(n, str) and MIGRATION.fullmatch(n) for n in names),
            "REGISTRY_NAMES")
    return set(names)


def ledger(original, db):
    rows = original["psql_rows"](
        db, "select id::text,migration,batch::text from migrations order by id"
    )
    require(all(len(r) == 3 and r[0].isdigit() and int(r[0]) > 0
                and MIGRATION.fullmatch(r[1]) and r[2].isdigit()
                and int(r[2]) > 0 for r in rows), "INVALID_LEDGER")
    require(len({r[0] for r in rows}) == len(rows)
            and len({r[1] for r in rows}) == len(rows), "DUPLICATE_LEDGER")
    return tuple(rows)


def schema(original, db):
    # Retain original column/index/constraint fingerprint; extend it to public
    # relations, column order/type modifiers, sequence definitions and triggers.
    # Sequence current values and customer row contents are NOT certified.
    queries = {
        "relation": """select c.relname,c.relkind::text,
            coalesce(array_to_string(c.reloptions,','),'')
            from pg_class c join pg_namespace n on n.oid=c.relnamespace
            where n.nspname='public' and c.relkind in ('r','p','v','m','S','f')""",
        "attribute": """select table_name,column_name,ordinal_position::text,
            udt_schema,udt_name,coalesce(character_maximum_length::text,''),
            coalesce(numeric_precision::text,''),coalesce(numeric_scale::text,''),
            coalesce(datetime_precision::text,''),is_identity,is_generated
            from information_schema.columns where table_schema='public'""",
        "sequence": """select sequencename,data_type::text,start_value::text,
            min_value::text,max_value::text,increment_by::text,cycle::text,
            cache_size::text from pg_sequences where schemaname='public'""",
        "view": """select c.relname,encode(convert_to(pg_get_viewdef(c.oid,true),'UTF8'),'hex')
            from pg_class c join pg_namespace n on n.oid=c.relnamespace
            where n.nspname='public' and c.relkind in ('v','m')""",
        "trigger": """select c.relname,t.tgname,
            encode(convert_to(pg_get_triggerdef(t.oid,true),'UTF8'),'hex')
            from pg_trigger t join pg_class c on c.oid=t.tgrelid
            join pg_namespace n on n.oid=c.relnamespace
            where n.nspname='public' and not t.tgisinternal""",
    }
    rows = set(original["schema_snapshot"](db))
    for kind, sql in queries.items():
        rows.update((kind, *row) for row in original["psql_rows"](db, sql))
    return frozenset(rows)


def original_rows_preserved(before, after):
    old = {r[1]: r for r in before}
    now = {r[1]: r for r in after}
    return all(now.get(name) == row for name, row in old.items())


def exact_forward_ledger(before, after, pending):
    old_names = {r[1] for r in before}
    added = [r for r in after if r[1] not in old_names]
    next_batch = max(int(r[2]) for r in before) + 1
    return (len(after) == CANDIDATE_COUNT and original_rows_preserved(before, after)
            and len(added) == NEW_COUNT and {r[1] for r in added} == pending
            and all(int(r[2]) == next_batch for r in added)
            and all(int(r[0]) > max(int(b[0]) for b in before) for r in added))


def reapply_schema_class(baseline, forward, reapplied, retired):
    """Prove identical logical catalog; only retired physical slots may differ.

    Every baseline tuple stays exact, all other catalog rows stay exact, and
    changed attribute rows must describe newly added columns on old relations.
    Their physical positions can only advance; relative visible order may not.
    """
    if forward == reapplied:
        return "IDENTICAL"
    if not baseline <= forward or not baseline <= reapplied:
        return "MISMATCH"
    removed, added = forward - reapplied, reapplied - forward
    if not removed or len(removed) != len(added):
        return "MISMATCH"
    old_tables = {r[1] for r in baseline if r[0] == "attribute"}
    old_columns = {(r[1], r[2]) for r in baseline if r[0] == "attribute"}

    def attributes(rows):
        result = {}
        positions = set()
        for r in rows:
            if r[0] != "attribute":
                continue
            key = (r[1], r[2])
            if (key in result or not r[3].isdigit() or int(r[3]) <= 0
                    or (r[1], int(r[3])) in positions):
                return None
            result[key] = r
            positions.add((r[1], int(r[3])))
        return result

    before, after = attributes(forward), attributes(reapplied)
    if before is None or after is None or before.keys() != after.keys():
        return "MISMATCH"
    if any(r[0] != "attribute" for r in removed | added):
        return "MISMATCH"
    for key, r in before.items():
        s = after[key]
        if r != s and (key in old_columns or key[0] not in old_tables
                       or r[:3] + r[4:] != s[:3] + s[4:]
                       or int(s[3]) <= int(r[3])
                       or (r[1], r[3]) not in retired):
            return "MISMATCH"

    def order(attrs):
        return sorted(attrs, key=lambda k: (k[0], int(attrs[k][3])))

    if order(before) != order(after):
        return "MISMATCH"
    return "PHYSICAL_SLOT_ADVANCE_ONLY"


def trim_log(log):
    if log.is_file() and log.stat().st_size > MAX_LOG_BYTES:
        with log.open("rb") as stream:
            stream.seek(-MAX_LOG_BYTES, os.SEEK_END)
            data = stream.read(MAX_LOG_BYTES)
        with log.open("wb") as stream:
            stream.write(data)


def main():
    require(os.geteuid() != 0 and len(sys.argv) == 1, "UNPRIVILEGED_FIXED_RUNNER_ONLY")
    require(os.environ.get("KMJ_REHEARSAL_PREVIOUS_SHA") == PREVIOUS_SHA
            and os.environ.get("KMJ_REHEARSAL_CANDIDATE_SHA") == CANDIDATE_SHA,
            "LAUNCHER_SOURCE_PINS")
    root = Path(__file__).resolve().parent
    original = pinned_module(root / "runner-original.py", ORIGINAL_PIN)
    scope = pinned_module(root / "elite_stage_diagnostic_isolated_runner.py", SCOPED_PIN)
    scope["install_wrappers"](original)
    db = original["validate_database"](dict(os.environ))
    nonce = os.environ.get("KMJ_REHEARSAL_DB_NONCE", "")
    previous = original["validate_tree"](os.environ.get("KMJ_REHEARSAL_PREVIOUS_APP", ""), "PREVIOUS")
    candidate = original["validate_tree"](os.environ.get("KMJ_REHEARSAL_CANDIDATE_APP", ""), "CANDIDATE")
    require(previous != candidate and previous.name == "previous"
            and candidate.name == "candidate", "SOURCE_TREE_LABELS")
    require(original["psql_rows"](db, "select current_database(),current_user") ==
            [(db["DB_DATABASE"], db["DB_USERNAME"])], "DB_IDENTITY")
    pg = original["psql_rows"](db, "show server_version_num")
    require(len(pg) == 1 and int(pg[0][0]) // 10000 == 18, "POSTGRES_VERSION")
    original["attest_disposable"](db, nonce)
    m0 = ledger(original, db)
    require(len(m0) == BASELINE_COUNT, "BASELINE_LEDGER_COUNT")
    s0 = schema(original, db)
    status("EXACT11_DB", "DISPOSABLE_PG18_ATTESTED")
    status("EXACT11_BASELINE_COUNT", len(m0))

    with tempfile.TemporaryDirectory(prefix="kmj-exact11.") as directory:
        scratch = Path(directory)
        os.chmod(scratch, 0o700)
        log = scratch / "artisan.log"
        env = original["clean_env"](db, scratch, 0)
        names = registry(scope, candidate, env, db, nonce)
        baseline_names = {r[1] for r in m0}
        pending = names - baseline_names
        require(len(names) == CANDIDATE_COUNT and baseline_names <= names
                and len(pending) == NEW_COUNT, "EXACT_REGISTRY_DELTA")
        require(ledger(original, db) == m0 and schema(original, db) == s0,
                "REGISTRY_BOOT_CHANGED_BASELINE")
        status("EXACT11_CANDIDATE_REGISTRY_COUNT", len(names))
        status("EXACT11_PENDING_COUNT", len(pending))

        def run_artisan(*args):
            original["attest_disposable"](db, nonce)
            ok = original["artisan"](candidate, env, *args, "--force", log=log)
            trim_log(log)
            return ok

        require(run_artisan("migrate"), "DIRECT_MIGRATE")
        m1, s1 = ledger(original, db), schema(original, db)
        require(exact_forward_ledger(m0, m1, pending), "DIRECT_LEDGER_DELTA")
        require(s0 <= s1 and s0 != s1, "DIRECT_SCHEMA_NOT_ADDITIVE")
        status("EXACT11_DIRECT_MIGRATE", "PASS")
        status("EXACT11_FORWARD_COUNT", len(m1))
        status("EXACT11_ADDITIVE_SCHEMA", "PASS")
        workspace = (candidate / "routes" / "codebridge-workspace.php").is_file()
        require(workspace or os.environ.get("KMJ_REHEARSAL_REQUIRE_WORKSPACE_ROUTES") != "1",
                "MISSING_WORKSPACE_ROUTE")
        require(original["run_checks"]("EXACT11_CANDIDATE", candidate, env, scratch,
                                      workspace=workspace), "CANDIDATE_HTTP")
        require(original["run_checks"]("EXACT11_PREVIOUS_ON_88", previous, env, scratch,
                                      workspace=False), "PREVIOUS_HTTP")
        require(ledger(original, db) == m1 and schema(original, db) == s1,
                "HTTP_CHANGED_FORWARD_SCHEMA_OR_LEDGER")

        # Roll back only after proving this one batch consists of the exact
        # eleven migration names derived from the candidate.
        require(run_artisan("migrate:rollback", "--step=11"), "EXACT11_ROLLBACK_COMMAND")
        require(ledger(original, db) == m0 and schema(original, db) == s0,
                "BASELINE_NOT_RESTORED")
        status("EXACT11_ROLLBACK_LEDGER_AND_SCHEMA", "PASS")
        status("EXACT11_ROLLBACK_COUNT", BASELINE_COUNT)
        require(run_artisan("migrate"), "EXACT11_REAPPLY_COMMAND")
        m2, s2 = ledger(original, db), schema(original, db)
        # New migration row IDs can advance PostgreSQL sequences on reapply;
        # original ledger rows must still match byte-for-byte as SQL tuples,
        # while the complete logical (name,batch) ledger must match forward.
        require(exact_forward_ledger(m0, m2, pending),
                "REAPPLY_LEDGER_DELTA")
        require({(r[1], r[2]) for r in m2} == {(r[1], r[2]) for r in m1},
                "REAPPLY_LOGICAL_LEDGER")
        retired = set()
        if s2 != s1:
            retired = set(original["psql_rows"](db, """select c.relname,a.attnum::text
                from pg_attribute a join pg_class c on c.oid=a.attrelid
                join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='public' and a.attnum>0 and a.attisdropped"""))
        schema_class = reapply_schema_class(s0, s1, s2, retired)
        require(schema_class != "MISMATCH", "REAPPLY_SCHEMA_MISMATCH")
        status("EXACT11_REAPPLY_SCHEMA_CLASS", schema_class)
        require(original["run_checks"]("EXACT11_REAPPLIED", candidate, env, scratch,
                                      workspace=workspace), "REAPPLIED_HTTP")
        require(ledger(original, db) == m2 and schema(original, db) == s2,
                "HTTP_CHANGED_REAPPLIED_SCHEMA_OR_LEDGER")
        status("EXACT11_REAPPLY_LEDGER_AND_SCHEMA", "PASS")
        status("EXACT11_REAPPLY_COUNT", CANDIDATE_COUNT)
    status("SCHEMA_FINGERPRINT_SCOPE", "PUBLIC_CATALOG_NO_ROW_OR_SEQUENCE_VALUE_PROOF")
    status("APP_AUTHENTICATED_QA", "NOT_VERIFIED")
    status("RESTORE_FROM_BACKUP", "NOT_VERIFIED_BY_THIS_SCRIPT")
    status("STAGING_PRODUCTION_WRITES", "NONE")
    status("ROLLBACK_VERIFIED_FLAG", "NOT_SET_BY_THIS_SCRIPT")
    status("EXACT11_DISPOSABLE_REHEARSAL", "PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ProofFailure as exc:
        status("EXACT11_DISPOSABLE_REHEARSAL", "FAIL:" + str(exc))
        sys.exit(1)
    except Exception:
        # No arbitrary exception text, credentials, raw PHP or DB logs.
        status("EXACT11_DISPOSABLE_REHEARSAL", "BLOCKED:UNCLASSIFIED")
        sys.exit(2)
