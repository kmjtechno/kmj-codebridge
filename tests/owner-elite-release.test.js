import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const SCRIPT = "scripts/production/owner_elite_release.py";
const script = fs.readFileSync(SCRIPT, "utf8");
const REV = "8c48ec92cc0720890efc8b8abf2b575395536e53";
const HASH = "9ceec2f1a4bbdfc15adfe181236ab958fb786db17eef47ec4f8c457323f8d115";

// Run a snippet inside the module (imported, not executed) with python -I.
function py(body) {
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("r", ${JSON.stringify(SCRIPT)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
def out(fn):
    try: print(json.dumps({"ok": fn()}, default=str))
    except m.Blocked as e: print(json.dumps({"blocked": e.args[0]}))
${body}`;
  const r = spawnSync("python3", ["-I", "-B", "-c", code], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("compiles, is dry-run by default and pins no per-release value", () => {
  const r = spawnSync("python3", [
    "-I",
    "-B",
    "-c",
    "import ast,sys;ast.parse(open(sys.argv[1]).read())",
    SCRIPT,
  ]);
  assert.equal(r.status, 0);
  assert.match(script, /ELITE_RELEASE=" \+ \("DONE" if args\["apply"\]/);
  // No 40-hex revision literal: everything comes from the signed manifest.
  assert.equal(script.match(/\b[0-9a-f]{40}\b/g), null);
  // The only 64-hex literals are the owner SPKI pin, the commit override and the feed roller.
  const literals = new Set(script.match(/\b[0-9a-f]{64}\b/g));
  assert.equal(literals.size, 3);
});

test("pinned owner SPKI and feed roller hash match the repository", () => {
  const verifier = fs.readFileSync(
    "scripts/verify-signed-owner-release.mjs",
    "utf8",
  );
  const pin = script.match(/SPKI_PIN = "([0-9a-f]{64})"/)[1];
  assert.ok(verifier.includes(pin));
  const roller = script.match(/ROLLER = "([^"]+)"/)[1];
  const rollerSha = script.match(/ROLLER_SHA256 = "([0-9a-f]{64})"/)[1];
  assert.equal(
    createHash("sha256")
      .update(fs.readFileSync("scripts/production/" + roller))
      .digest("hex"),
    rollerSha,
  );
  // The commit-override pin is shared with the existing per-release script.
  const commit = script.match(/COMMIT_CONF_SHA = "([0-9a-f]{64})"/)[1];
  assert.ok(
    fs
      .readFileSync(
        "scripts/production/owner_activate_signed32_gateway_20261119.py",
        "utf8",
      )
      .includes(commit),
  );
});

test("argument grammar is closed: manifest hash required, apply needs the confirmation", () => {
  const cases = [
    [[REV, "--manifest-sha256", HASH], true],
    [[REV, "--manifest-sha256", HASH, "--step", "publish"], true],
    [
      [REV, "--manifest-sha256", HASH, "--apply", "--confirm-no-active-jobs"],
      true,
    ],
    [
      [
        REV,
        "--manifest-sha256",
        HASH,
        "--step",
        "cutover",
        "--apply",
        "--confirm-no-active-jobs",
      ],
      true,
    ],
    [[REV], false],
    [[REV, "--apply"], false],
    [[REV, "--manifest-sha256", HASH, "--apply"], false],
    [[REV, "--manifest-sha256", "abc"], false],
    [[REV, "--manifest-sha256", HASH, "--step", "rm -rf"], false],
    [[REV, "--manifest-sha256", HASH, "--url", "http://x"], false],
    [["../../etc", "--manifest-sha256", HASH], false],
    [[REV.toUpperCase(), "--manifest-sha256", HASH], false],
  ];
  for (const [argv, valid] of cases) {
    const res = py(`out(lambda: m.parse_args(${JSON.stringify(argv)}))`);
    assert.equal("ok" in res, valid, JSON.stringify(argv));
  }
  assert.equal(
    py(
      `out(lambda: m.parse_args([${JSON.stringify(REV)}, "--manifest-sha256", ${JSON.stringify(HASH)}])["apply"])`,
    ).ok,
    false,
  );
});

test("every committed signed manifest parses; tampered identity is rejected", () => {
  for (const rev of fs.readdirSync("releases/stable")) {
    const raw = fs.readFileSync(`releases/stable/${rev}/release-manifest.json`);
    const data = JSON.parse(raw);
    const r = py(
      `out(lambda: m.parse_manifest(open(${JSON.stringify(`releases/stable/${rev}/release-manifest.json`)},"rb").read(), ${JSON.stringify(rev)}))`,
    );
    assert.equal(r.ok.sequence, data.sequence, rev);
    assert.equal(
      r.ok.archive,
      `kmj-codebridge-${data.version}-${rev.slice(0, 12)}.tar.gz`,
    );
    assert.equal(
      r.ok.github,
      `https://github.com/kmjtechno/kmj-codebridge/releases/download/codebridge-stable-seq${data.sequence}-${rev.slice(0, 8)}/${r.ok.archive}`,
    );
  }
  const base = JSON.parse(
    fs.readFileSync(`releases/stable/${REV}/release-manifest.json`, "utf8"),
  );
  const tampered = [
    { ...base, revision: "0".repeat(40) },
    { ...base, channel: "canary" },
    { ...base, keyId: "other" },
    { ...base, sequence: "32" },
    { ...base, sequence: 0 },
    { ...base, sha256: "xyz" },
    { ...base, bytes: 300000001 },
    { ...base, version: "0.3.2; rm" },
    { ...base, archive: base.archive.replace("kmjtechno.com", "evil.example") },
    { ...base, archive: base.archive.replace(".tar.gz", ".zip") },
  ];
  for (const item of tampered) {
    const raw = JSON.stringify(item);
    const r = py(
      `out(lambda: m.parse_manifest(${JSON.stringify(raw)}.encode(), ${JSON.stringify(REV)}))`,
    );
    assert.ok("blocked" in r, raw);
  }
  assert.ok(
    "blocked" in
      py(`out(lambda: m.parse_manifest(b"not json", ${JSON.stringify(REV)}))`),
  );
});

test("override naming reproduces the live seq31 to seq32 chain and always sorts later", () => {
  const names = [
    "zzzzz-kmj-source-commit.conf",
    "zzzzzzzzzzzzz-kmj-signed30.conf",
    "zzzzzzzzzzzzzz-kmj-signed31.conf",
  ];
  const r = py(`out(lambda: list(m.newest_conf(${JSON.stringify(names)})))`);
  assert.deepEqual(r.ok, [31, 14, "zzzzzzzzzzzzzz-kmj-signed31.conf"]);
  const next = py(`out(lambda: m.next_conf_name(14, 32))`).ok;
  assert.equal(next, "zzzzzzzzzzzzzzz-kmj-signed32.conf");
  assert.ok(next > names[2] && next > names[0]);
  // Numeric (not lexical) ordering of the sequence: 100 > 99.
  const big = py(
    `out(lambda: m.newest_conf(["zz-kmj-signed99.conf","zzz-kmj-signed100.conf"])[0])`,
  );
  assert.equal(big.ok, 100);
  assert.equal(
    py(`out(lambda: m.newest_conf(["other.conf"]))`).blocked,
    "NO_SIGNED_OVERRIDE_FOUND",
  );
  assert.equal(
    py(
      `out(lambda: m.newest_conf(["zz-kmj-signed5.conf","zzz-kmj-signed5.conf"]))`,
    ).blocked,
    "AMBIGUOUS_SIGNED_OVERRIDE",
  );
});

test("override bytes round-trip and equal the template the per-release script wrote", () => {
  const dirName = "/opt/kmj-codebridge-stable/releases/0.3.2-8c48ec92cc07";
  const cfg = "/etc/kmj-codebridge/gateway.json";
  const expected =
    "[Service]\n" +
    `WorkingDirectory=${dirName}\n` +
    `Environment=CODEBRIDGE_SOURCE_COMMIT=${REV}\n` +
    "ExecStart=\n" +
    `ExecStart=/opt/kmj-codebridge-node/bin/node ${dirName}/src/cli.js gateway ${cfg}\n`;
  const r = py(
    `out(lambda: m.override_content(${JSON.stringify(dirName)}, ${JSON.stringify(REV)}, m.NODE, ${JSON.stringify(cfg)}).decode())`,
  );
  assert.equal(r.ok, expected);
  const parsed = py(
    `out(lambda: [str(x).replace(chr(92), "/") for x in m.parse_override(${JSON.stringify(expected)})])`,
  );
  assert.deepEqual(parsed.ok, [dirName, REV, cfg]);
  const forged = [
    expected.replace("0.3.2-8c48ec92cc07", "0.3.2-000000000000"),
    expected + "ExecStartPre=/bin/sh\n",
    expected.replace("/etc/kmj-codebridge/gateway.json", "/tmp/../etc/x y"),
    expected.replace("/opt/kmj-codebridge-stable/releases", "/tmp"),
  ];
  for (const text of forged) {
    assert.ok(
      "blocked" in py(`out(lambda: m.parse_override(${JSON.stringify(text)}))`),
      text,
    );
  }
});

test("the new gateway catalog must be a superset of the live catalog", () => {
  assert.equal(
    py(`out(lambda: m.tools_superset(["a","b"],["a","b","c"]))`).ok,
    null,
  );
  assert.equal(
    py(`out(lambda: m.tools_superset(["a","b"],["a"]))`).blocked,
    "REQUIRED_TOOLS_MISSING",
  );
});

const LIVE_FIXTURE = `
import pathlib, hashlib, os, tempfile, types
# These fixtures model Linux systemd paths, including when Python runs on
# Windows. Preserve the native Path implementation for temporary file I/O,
# but serialize paths with the POSIX spelling required by the real parser.
def fixture_path_type(base):
    class FixturePath(base):
        def __str__(self):
            return super().__str__().replace(chr(92), "/")
    return FixturePath
pathlib = types.SimpleNamespace(**vars(pathlib))
pathlib.Path = fixture_path_type(type(pathlib.Path()))
m.pathlib = pathlib
for field in ("STATIC_ROOT", "ARTIFACT_V3_POLICY", "RELEASES", "STABLE_CURRENT",
              "UNIT_PATH", "DIR", "COMMIT_CONF", "LOCK"):
    setattr(m, field, pathlib.Path(getattr(m, field)))
def fixture_os(source):
    adapter = types.SimpleNamespace(**vars(source))
    adapter.path = types.SimpleNamespace(**vars(source.path))
    if not hasattr(adapter, "O_NOFOLLOW"):
        # The Windows host lacks this Linux flag. Only the fixture's private
        # lock may use the adapter, and O_CREAT|O_EXCL still refuses any
        # existing file or link. Never adapt production filesystem checks.
        adapter.O_NOFOLLOW = 1 << 29
        expected = adapter.O_WRONLY | adapter.O_CREAT | adapter.O_EXCL | adapter.O_NOFOLLOW
        def open_lock(file, flags, mode=0o777):
            assert file == m.LOCK and flags == expected and mode == 0o600
            return source.open(file, flags & ~adapter.O_NOFOLLOW, mode)
        adapter.open = open_lock
    return adapter
native_os = os
os = fixture_os(native_os)
m.os = os
revision = ${JSON.stringify(REV)}
directory = pathlib.Path("/opt/kmj-codebridge-stable/releases/0.3.2-" + revision[:12])
config = "/etc/kmj-codebridge-stage/gateway.json"
name = "zzzzzz-kmj-signed32.conf"
raw = m.override_content(directory, revision, m.NODE, config)
commit_bytes = b"test trusted commit override"
m.COMMIT_CONF_SHA = hashlib.sha256(commit_bytes).hexdigest()
m.require_root_parent = lambda _: None
m.os.listdir = lambda _: [name]
m.os.path.lexists = lambda _: False
m.regular_owner_file = lambda file, **kwargs: commit_bytes if file == m.COMMIT_CONF else raw
m.gateway_port = lambda _: 8787
values = {
    "LoadState": "loaded", "FragmentPath": str(m.UNIT_PATH),
    "ActiveState": "active", "NeedDaemonReload": "no", "User": "kmjcode",
    "Group": "kmjcode", "MainPID": "1234", "WorkingDirectory": str(directory),
    "ExecStart": f"{m.NODE} {directory}/src/cli.js gateway {config}",
    "Environment": "CODEBRIDGE_SOURCE_COMMIT=" + revision,
    "DropInPaths": str(m.COMMIT_CONF) + " " + str(m.DIR / name),
}
m.show = lambda prop: values[prop]
resolve = pathlib.Path.resolve
def process_path(self, *args, **kwargs):
    if str(self).startswith("/proc/") and str(self).endswith("/cwd"): return directory
    return resolve(self, *args, **kwargs)
pathlib.Path.resolve = process_path
probes = []
def probe(origin, port, baseline=None):
    probes.append(origin)
    return {"count": 100, "names": ["tool-" + str(n) for n in range(100)], "commit": revision}
m.origin_probe = probe
`;

test("live fixture preserves POSIX override bytes and process paths on Windows", () => {
  const r = py(
    LIVE_FIXTURE +
      `
windows_directory = pathlib.PureWindowsPath(directory)
bad = m.override_content(windows_directory, revision, m.NODE, config)
try:
    m.parse_override(bad.decode())
    before = "unexpectedly accepted"
except m.Blocked as error:
    before = str(error)
WindowsFixturePath = fixture_path_type(pathlib.PureWindowsPath)
normalized = WindowsFixturePath(windows_directory)
fixed = m.override_content(normalized, revision, m.NODE, config)
parsed = m.parse_override(fixed.decode())
process = WindowsFixturePath("/proc/1234/cwd")
with tempfile.TemporaryDirectory(prefix="cb-portable-path-") as folder:
    local = pathlib.Path(folder) / "proof.txt"
    local.write_bytes(b"native filesystem")
    readback = local.read_bytes().decode()
out(lambda: [before, fixed == raw, str(parsed[0]) == str(directory),
             str(process).startswith("/proc/") and str(process).endswith("/cwd"), readback])`,
  );
  assert.deepEqual(r.ok, [
    "SIGNED_OVERRIDE_EXEC_UNEXPECTED",
    true,
    true,
    true,
    "native filesystem",
  ]);
});

test("Windows fixture lock adapter preserves exclusive creation and rejects other paths or flags", () => {
  const r = py(
    LIVE_FIXTURE +
      `
without_nofollow = types.SimpleNamespace(**vars(native_os))
if hasattr(without_nofollow, "O_NOFOLLOW"): del without_nofollow.O_NOFOLLOW
adapter = fixture_os(without_nofollow)
with tempfile.TemporaryDirectory(prefix="cb-portable-lock-") as folder:
    m.LOCK = pathlib.Path(folder) / "cutover.lock"
    flags = adapter.O_WRONLY | adapter.O_CREAT | adapter.O_EXCL | adapter.O_NOFOLLOW
    fd = adapter.open(m.LOCK, flags, 0o600)
    adapter.close(fd)
    refused = []
    for file, requested in [(m.LOCK, flags), (m.LOCK.parent / "other", flags),
                            (m.LOCK, flags & ~adapter.O_EXCL)]:
        try:
            adapter.open(file, requested, 0o600)
            refused.append(False)
        except (FileExistsError, AssertionError):
            refused.append(True)
    out(lambda: [refused, m.LOCK.exists(), (m.LOCK.parent / "other").exists()])`,
  );
  assert.deepEqual(r.ok, [[true, true, true], true, false]);
});

test("live release proof binds effective unit, actual process and both local gateway origins", () => {
  const r = py(
    LIVE_FIXTURE + `out(lambda: [m.verified_live_release(), probes])`,
  );
  assert.equal(r.ok[0].sequence, 32);
  assert.equal(r.ok[0].revision, REV);
  assert.equal(r.ok[0].pid, 1234);
  assert.deepEqual(r.ok[1], ["DIRECT", "LOCAL_NGINX"]);
});

test("live proof blocks a retained cutover lock by default", () => {
  const r = py(
    LIVE_FIXTURE +
      `
m.os.path.lexists = lambda file: file == m.LOCK
out(lambda: m.verified_live_release())`,
  );
  assert.equal(r.blocked, "GATEWAY_OWNER_LOCK_PRESENT");
});

test("trusted recovery lock proof must attest before and after actual gateway health", () => {
  const r = py(
    LIVE_FIXTURE +
      `
m.os.path.lexists = lambda file: file == m.LOCK
attestations = []
def attest():
    attestations.append(list(probes))
    return True
live = m.verified_live_release(attest_recovery_lock=attest)
out(lambda: [live, attestations, m.os.path.lexists(m.LOCK)])`,
  );
  assert.equal(r.ok[0].revision, REV);
  assert.deepEqual(r.ok[1], [[], ["DIRECT", "LOCAL_NGINX"]]);
  assert.equal(
    r.ok[2],
    true,
    "live proof never clears or replaces the recovery lock",
  );
});

for (const [label, callback, reason] of [
  ["false", "lambda: False", "GATEWAY_OWNER_LOCK_PRESENT"],
  ["truthy non-boolean", "lambda: 1", "GATEWAY_OWNER_LOCK_PRESENT"],
  ["non-callable", "True", "GATEWAY_OWNER_LOCK_PRESENT"],
  [
    "exception",
    "lambda: (_ for _ in ()).throw(OSError('changed'))",
    "GATEWAY_OWNER_LOCK_PRESENT",
  ],
  [
    "lost after probes",
    "lambda: not probes",
    "GATEWAY_LIVE_CHANGED_DURING_PROOF",
  ],
  [
    "exception after probes",
    "lambda: True if not probes else (_ for _ in ()).throw(OSError('changed'))",
    "GATEWAY_LIVE_CHANGED_DURING_PROOF",
  ],
]) {
  test(`live proof refuses recovery attestation that is ${label}`, () => {
    const r = py(
      LIVE_FIXTURE +
        `
m.os.path.lexists = lambda file: file == m.LOCK
out(lambda: m.verified_live_release(attest_recovery_lock=${callback}))`,
    );
    assert.equal(r.blocked, reason);
  });
}

for (const [label, mutate, reason] of [
  [
    "stopped process",
    `values["ActiveState"] = "failed"`,
    "RETENTION_GATEWAY_NOT_READY",
  ],
  [
    "unloaded drop-in",
    `values["NeedDaemonReload"] = "yes"`,
    "RETENTION_GATEWAY_NOT_READY",
  ],
  [
    "wrong runtime",
    `values["WorkingDirectory"] = "/unverified"`,
    "RETENTION_RUNTIME_MISMATCH",
  ],
  [
    "wrong process cwd",
    `pathlib.Path.resolve = lambda self, *args, **kwargs: pathlib.Path("/unverified")`,
    "RETENTION_RUNTIME_MISMATCH",
  ],
  [
    "wrong source environment",
    `values["Environment"] = "CODEBRIDGE_SOURCE_COMMIT=" + "f"*40`,
    "RETENTION_RUNTIME_MISMATCH",
  ],
  [
    "missing signed drop-in",
    `values["DropInPaths"] = str(m.COMMIT_CONF)`,
    "SIGNED_DROPIN_NOT_LOADED",
  ],
]) {
  test(`live release proof refuses ${label}`, () => {
    assert.equal(
      py(LIVE_FIXTURE + mutate + `\nout(lambda: m.verified_live_release())`)
        .blocked,
      reason,
    );
  });
}

for (const origin of ["DIRECT", "LOCAL_NGINX"]) {
  test(`live release proof refuses stale commit evidence from ${origin}`, () => {
    const r = py(
      LIVE_FIXTURE +
        `
def stale(origin, port, baseline=None):
    result = probe(origin, port, baseline)
    if origin == ${JSON.stringify(origin)}: result["commit"] = "f"*40
    return result
m.origin_probe = stale
out(lambda: m.verified_live_release())`,
    );
    assert.equal(r.blocked, `${origin}_RUNTIME_COMMIT_UNVERIFIED`);
  });
}

test("a restart during live probes cannot produce a stable release receipt", () => {
  const r = py(
    LIVE_FIXTURE +
      `
def changed(origin, port, baseline=None):
    result = probe(origin, port, baseline)
    values["MainPID"] = "5678"
    return result
m.origin_probe = changed
out(lambda: m.verified_live_release())`,
  );
  assert.equal(r.blocked, "GATEWAY_LIVE_CHANGED_DURING_PROOF");
});

test("same-sequence cutover refuses an unhealthy process instead of claiming already live", () => {
  const r = py(
    LIVE_FIXTURE +
      `
pathlib.Path.is_file = lambda _: True
os.access = lambda *args: True
m.trust_key = lambda: "test public key"
m.signed_release = lambda *args: ({"sequence": 32, "runtime_dir": directory}, {})
values["ActiveState"] = "failed"
out(lambda: m.step_cutover({"rev": revision, "manifest_sha256": "f"*64, "apply": True}, pathlib.Path("/unused")))`,
  );
  assert.equal(r.blocked, "RETENTION_GATEWAY_NOT_READY");
});

test("cutover invokes its durable attempt fence under lock before the first write", () => {
  const r = py(
    LIVE_FIXTURE +
      `
pathlib.Path.is_file = lambda _: True
os.access = lambda *args: True
m.trust_key = lambda: "test public key"
target_revision = "b"*40
target = pathlib.Path("/opt/kmj-codebridge-stable/releases/0.3.2-" + target_revision[:12])
m.signed_release = lambda *args: ({"sequence": 33, "runtime_dir": target}, {})
m.wait_for_runtime = lambda *args: True
writes = []
m.write_new = lambda *args: writes.append("write")
with tempfile.TemporaryDirectory(prefix="cb-cutover-fence-") as folder:
    m.LOCK = pathlib.Path(folder) / "cutover.lock"
    fence = []
    def before():
        fence.append(m.LOCK.exists())
        raise m.Blocked("DURABLE_STATE_UNAVAILABLE")
    try:
        m.step_cutover({"rev": target_revision, "manifest_sha256": "f"*64, "apply": True}, pathlib.Path(folder), before_mutation=before)
    except m.Blocked as error:
        reason = str(error)
    out(lambda: [reason, fence, writes, m.LOCK.exists()])`,
  );
  assert.deepEqual(r.ok, ["CUTOVER_FAILED", [true], [], false]);
});

const ACQUIRE_FIXTURE =
  LIVE_FIXTURE +
  `
pathlib.Path.is_file = lambda _: True
os.access = lambda *args: True
m.trust_key = lambda: "test public key"
archive = b"archive bytes" * 100
manifest = json.loads(open(${JSON.stringify(`releases/stable/${REV}/release-manifest.json`)}).read())
manifest["bytes"] = len(archive)
manifest["sha256"] = hashlib.sha256(archive).hexdigest()
manifest_bytes = json.dumps(manifest).encode()
approved = hashlib.sha256(manifest_bytes).hexdigest()
release = m.parse_manifest(manifest_bytes, revision)
blobs = {"release-manifest.json": manifest_bytes, "release-manifest.sig": b"test signature", release["archive"]: archive}
verified = []
m.verify_signing = lambda raw, signature, key: verified.append([raw == manifest_bytes, signature == b"test signature", key == "test public key"])
def forbidden(*args): raise AssertionError("LEGACY_ACQUISITION_REACHED")
m.signed_release = forbidden
acquire = lambda *args: (release, blobs)
`;

test("trusted local acquisition revalidates signed bytes before the same-runtime shortcut", () => {
  const r = py(
    ACQUIRE_FIXTURE +
      `
m.step_cutover({"rev": revision, "manifest_sha256": approved, "apply": True}, pathlib.Path("/unused"), acquire_release=acquire)
out(lambda: [verified, probes])`,
  );
  assert.deepEqual(r.ok, [[[true, true, true]], ["DIRECT", "LOCAL_NGINX"]]);
});

test("retention uses verified local bytes and preserves both active and previous runtime without restart", () => {
  const r = py(
    ACQUIRE_FIXTURE +
      `
previous_revision = "b"*40
previous_name = "zzzzz-kmj-signed31.conf"
previous_directory = pathlib.Path("/opt/kmj-codebridge-stable/releases/0.3.2-" + previous_revision[:12])
previous_raw = m.override_content(previous_directory, previous_revision, m.NODE, config)
previous_manifest = {**manifest, "sequence": 31, "revision": previous_revision,
                     "archive": manifest["archive"].replace(revision, previous_revision).replace(revision[:12], previous_revision[:12])}
previous_bytes = json.dumps(previous_manifest).encode()
records = {name: raw, previous_name: previous_raw}
m.os.listdir = lambda _: list(records)
values["DropInPaths"] = " ".join([str(m.COMMIT_CONF), str(m.DIR / previous_name), str(m.DIR / name)])
def retained(file, **kwargs):
    if file == m.COMMIT_CONF: return commit_bytes
    if file.parent == m.DIR: return records[file.name]
    if file.name == "release-manifest.sig": return b"test signature"
    if file.name == "release-manifest.json": return manifest_bytes if file.parent.name == revision else previous_bytes
    raise AssertionError("UNEXPECTED_FILE_READ")
m.regular_owner_file = retained
m.cmd = lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("NO_RESTART_OR_RELOAD_EXPECTED"))
m.step_retention({"rev": revision, "manifest_sha256": approved, "apply": True}, "test public key", pathlib.Path("/unused"), acquire_release=acquire)
out(lambda: [len(verified), values["MainPID"], list(records)])`,
  );
  assert.deepEqual(r.ok, [
    3,
    "1234",
    ["zzzzzz-kmj-signed32.conf", "zzzzz-kmj-signed31.conf"],
  ]);
});

test("retention rechecks its mutation authority under the lock before creating an archive or moving overrides", (t) => {
  // Skip on Windows: user temp dirs with spaces break systemd's space-delimited DropInPaths.split().
  if (process.platform === "win32") {
    t.skip("Windows temp paths with spaces break DropInPaths.split()");
    return;
  }
  const r = py(
    ACQUIRE_FIXTURE +
      `
with tempfile.TemporaryDirectory(prefix="cb-retention-fence-") as folder:
    m.DIR = pathlib.Path(folder) / "dropins"
    m.DIR.mkdir()
    m.LOCK = pathlib.Path(folder) / "cutover.lock"
    records, manifests, reads = {}, {}, {}
    for sequence, commit in [(30, "c"*40), (31, "b"*40), (32, revision)]:
        entry = "z"*(sequence-26) + f"-kmj-signed{sequence}.conf"
        target = pathlib.Path("/opt/kmj-codebridge-stable/releases/0.3.2-" + commit[:12])
        records[entry] = m.override_content(target, commit, m.NODE, config)
        (m.DIR / entry).write_bytes(records[entry])
        manifests[commit] = json.dumps({**manifest, "sequence": sequence, "revision": commit,
            "archive": manifest["archive"].replace(revision, commit).replace(revision[:12], commit[:12])}).encode()
    m.os.listdir = lambda _: list(records)
    values["DropInPaths"] = " ".join([str(m.COMMIT_CONF), *[str(m.DIR / entry) for entry in records]])
    def retained(file, **kwargs):
        if file == m.COMMIT_CONF: return commit_bytes
        if file.parent == m.DIR:
            reads[file.name] = reads.get(file.name, 0) + 1
            return file.read_bytes()
        if file.name == "release-manifest.sig": return b"test signature"
        if file.name == "release-manifest.json": return manifests[file.parent.name]
        raise AssertionError("UNEXPECTED_FILE_READ")
    m.regular_owner_file = retained
    commands, attestations = [], []
    m.cmd = lambda *args, **kwargs: commands.append(args)
    def before():
        attestations.append([m.LOCK.exists(), dict(reads)])
        raise m.Blocked("POLICY_REVOKED")
    try:
        m.step_retention({"rev": revision, "manifest_sha256": approved, "apply": True}, "test public key", pathlib.Path(folder), acquire_release=acquire, before_mutation=before)
    except m.Blocked as error:
        reason = str(error)
    untouched = all((m.DIR / entry).read_bytes() == data for entry, data in records.items())
    entries = sorted(entry.name for entry in os.scandir(m.DIR))
    out(lambda: [reason, attestations, commands, untouched, entries, m.LOCK.exists()])`,
  );
  const names = [
    "zzzz-kmj-signed30.conf",
    "zzzzz-kmj-signed31.conf",
    "zzzzzz-kmj-signed32.conf",
  ];
  assert.deepEqual(r.ok, [
    "RETENTION_FAILED",
    [[true, Object.fromEntries(names.map((name) => [name, 2]))]],
    [],
    true,
    names,
    false,
  ]);
});

test("retention rejects a non-callable mutation fence before acquisition", () => {
  const r = py(
    ACQUIRE_FIXTURE +
      `
out(lambda: m.step_retention({"rev": revision, "manifest_sha256": approved, "apply": True}, "test public key", pathlib.Path("/unused"), before_mutation=True))`,
  );
  assert.equal(r.blocked, "MUTATION_FENCE_INVALID");
});

for (const [label, mutate, reason] of [
  ["manifest digest", `approved = "0"*64`, "OWNER_MANIFEST_HASH_MISMATCH"],
  [
    "signature",
    `m.verify_signing = lambda *args: m.need(False, "ELITE_ED25519_TRUST_FAILED")`,
    "ELITE_ED25519_TRUST_FAILED",
  ],
  [
    "archive bytes",
    `blobs[release["archive"]] = b"different"`,
    "SIGNED_RELEASE_BYTES_INVALID",
  ],
  [
    "supplied metadata",
    `acquire = lambda *args: ({**release, "sequence": 99}, blobs)`,
    "RELEASE_ACQUISITION_METADATA_MISMATCH",
  ],
]) {
  test(`trusted local acquisition cannot bypass ${label}`, () => {
    const r = py(
      ACQUIRE_FIXTURE +
        mutate +
        `
out(lambda: m.step_cutover({"rev": revision, "manifest_sha256": approved, "apply": True}, pathlib.Path("/unused"), acquire_release=acquire))`,
    );
    assert.equal(r.blocked, reason);
  });
  test(`retention acquisition cannot bypass ${label}`, () => {
    const r = py(
      ACQUIRE_FIXTURE +
        mutate +
        `
out(lambda: m.step_retention({"rev": revision, "manifest_sha256": approved, "apply": True}, "test public key", pathlib.Path("/unused"), acquire_release=acquire))`,
    );
    assert.equal(r.blocked, reason);
  });
}

test("legacy CLI defers every release step on lexical V3 enrollment before key, state or network access", () => {
  const r = py(`
import pathlib, tempfile, contextlib, io
m.os.geteuid = lambda: 0
m.socket.gethostname = lambda: "kmj-elite"
def forbidden(*args, **kwargs): raise AssertionError("LEGACY_RELEASE_REACHED")
m.trust_key = forbidden
m.step_publish = m.step_feed = m.step_cutover = m.step_retention = forbidden
results = []
with tempfile.TemporaryDirectory(prefix="cb-v3-cli-handoff-") as folder:
    m.ARTIFACT_V3_POLICY = pathlib.Path(folder) / "artifact-v3-policy.json"
    original_lexists = m.os.path.lexists
    for kind in ["invalid-marker", "dangling-link"]:
        if kind == "invalid-marker": m.ARTIFACT_V3_POLICY.write_text("{invalid")
        else:
            # Model a lexical link with no target without requiring the
            # Windows test runner to hold the symlink creation privilege.
            assert not m.ARTIFACT_V3_POLICY.exists()
            m.os.path.lexists = lambda file: file == m.ARTIFACT_V3_POLICY or original_lexists(file)
        for step in ["publish", "feed", "cutover", "retention", "all"]:
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                m.run([${JSON.stringify(REV)}, "--manifest-sha256", ${JSON.stringify(HASH)}, "--step", step, "--apply", "--confirm-no-active-jobs"])
            results.append(output.getvalue().strip())
        if kind == "invalid-marker": m.ARTIFACT_V3_POLICY.unlink()
    m.os.path.lexists = original_lexists
out(lambda: results)`);
  assert.deepEqual(
    r.ok,
    Array(10).fill("ELITE_RELEASE=DEFERRED_TO_ARTIFACT_V3"),
  );
});

test("a non-root run is refused before anything is read or written", () => {
  if (process.getuid && process.getuid() === 0) return;
  const r = spawnSync(
    "python3",
    [
      "-I",
      "-B",
      SCRIPT,
      REV,
      "--manifest-sha256",
      HASH,
      "--apply",
      "--confirm-no-active-jobs",
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 2);
  assert.match(r.stdout, /ELITE_RELEASE=BLOCKED/);
  assert.match(r.stdout, /REASON=WRONG_ROOT_OR_HOST/);
});

test("retention is explicit and preserves active and predecessor overrides", () => {
  const res = py(`
revs = ["a"*40, "b"*40, "c"*40, "d"*40]
names = ["zz-kmj-signed47.conf", "zzz-kmj-signed48.conf",
         "zzzz-kmj-signed49.conf", "zzzzz-kmj-signed50.conf"]
records = {n: m.override_content("/opt/kmj-codebridge-stable/releases/0.3.2-" + r[:12], r,
                                 m.NODE, "/etc/kmj-codebridge-stage/gateway.json")
           for n,r in zip(names,revs)}
out(lambda: m.retention_plan(records, names + ["other.conf"], 50, revs[-1]))
`);
  assert.deepEqual(res.ok, ["zz-kmj-signed47.conf", "zzz-kmj-signed48.conf"]);
  const args = py(
    `out(lambda: m.parse_args([${JSON.stringify(REV)}, "--manifest-sha256", ${JSON.stringify(HASH)}, "--step", "retention"]))`,
  );
  assert.equal(args.ok.step, "retention");
  assert.equal(args.ok.apply, false);
});

test("retention rejects missing predecessor, unloaded or ambiguous overrides", () => {
  const fixture = `
a = "a"*40
b = "b"*40
n1 = "zz-kmj-signed49.conf"
n2 = "zzz-kmj-signed50.conf"
records = {
 n1: m.override_content("/opt/kmj-codebridge-stable/releases/0.3.2-"+a[:12], a, m.NODE, "/etc/kmj-codebridge-stage/gateway.json"),
 n2: m.override_content("/opt/kmj-codebridge-stable/releases/0.3.2-"+b[:12], b, m.NODE, "/etc/kmj-codebridge-stage/gateway.json")
}
`;
  for (const expression of [
    "m.retention_plan({n2: records[n2]}, [n2], 50, b)",
    "m.retention_plan(records, [n2], 50, b)",
    "m.retention_plan(records, [n1,n2], 50, a)",
    "m.retention_plan({**records, 'zzzz-kmj-signed50.conf': records[n2]}, [n1,n2,'zzzz-kmj-signed50.conf'], 50, b)",
  ]) {
    assert.ok(py(fixture + `out(lambda: ${expression})`).blocked);
  }
});

test("retention is explicit and preserves active and predecessor overrides", () => {
  const res = py(`
revs = ["a"*40, "b"*40, "c"*40, "d"*40]
names = ["zz-kmj-signed47.conf", "zzz-kmj-signed48.conf",
         "zzzz-kmj-signed49.conf", "zzzzz-kmj-signed50.conf"]
records = {n: m.override_content("/opt/kmj-codebridge-stable/releases/0.3.2-" + r[:12], r,
                                 m.NODE, "/etc/kmj-codebridge-stage/gateway.json")
           for n,r in zip(names,revs)}
out(lambda: m.retention_plan(records, names + ["other.conf"], 50, revs[-1]))
`);
  assert.deepEqual(res.ok, ["zz-kmj-signed47.conf", "zzz-kmj-signed48.conf"]);
  const args = py(
    `out(lambda: m.parse_args([${JSON.stringify(REV)}, "--manifest-sha256", ${JSON.stringify(HASH)}, "--step", "retention"]))`,
  );
  assert.equal(args.ok.step, "retention");
  assert.equal(args.ok.apply, false);
});

test("retention rejects missing predecessor, unloaded or ambiguous overrides", () => {
  const fixture = `
a = "a"*40
b = "b"*40
n1 = "zz-kmj-signed49.conf"
n2 = "zzz-kmj-signed50.conf"
records = {
 n1: m.override_content("/opt/kmj-codebridge-stable/releases/0.3.2-"+a[:12], a, m.NODE, "/etc/kmj-codebridge-stage/gateway.json"),
 n2: m.override_content("/opt/kmj-codebridge-stable/releases/0.3.2-"+b[:12], b, m.NODE, "/etc/kmj-codebridge-stage/gateway.json")
}
`;
  for (const expression of [
    "m.retention_plan({n2: records[n2]}, [n2], 50, b)",
    "m.retention_plan(records, [n2], 50, b)",
    "m.retention_plan(records, [n1,n2], 50, a)",
    "m.retention_plan({**records, 'zzzz-kmj-signed50.conf': records[n2]}, [n1,n2,'zzzz-kmj-signed50.conf'], 50, b)",
  ]) {
    assert.ok(py(fixture + `out(lambda: ${expression})`).blocked);
  }
});
