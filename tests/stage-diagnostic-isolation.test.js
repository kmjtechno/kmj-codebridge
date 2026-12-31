import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "stage diagnostic isolates manifests, preserves DB and app identity, and bounds error output",
  {
    skip: process.platform === "win32",
  },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        String.raw`
import pathlib, runpy, tempfile
m = runpy.run_path("scripts/production/elite_stage_diagnostic_isolated_runner.py")
with tempfile.TemporaryDirectory() as tmp:
    d = pathlib.Path(tmp)
    env = {"LARAVEL_STORAGE_PATH": str(d/"storage"), "APP_KEY": "synthetic",
           "DB_DATABASE": "kmj_rehearsal_test", "DB_PASSWORD": "dummy"}
    previous = m["scoped_env"](d/"previous", env)
    candidate = m["scoped_env"](d/"candidate", env)
    for key in m["CACHE_KEYS"]:
        assert previous[key] != candidate[key]
        assert pathlib.Path(previous[key]).parent == d/"scope-previous"
        assert pathlib.Path(candidate[key]).parent == d/"scope-candidate"
    for key in ("APP_KEY", "DB_DATABASE", "DB_PASSWORD"):
        assert previous[key] == candidate[key] == env[key]
    for key in ("VIEW_COMPILED_PATH", "LARAVEL_STORAGE_PATH"):
        assert previous[key] != candidate[key]
        assert pathlib.Path(candidate[key]).is_dir()
    assert m["scoped_env"](d/"candidate", env) == candidate
    assert "APP_PACKAGES_CACHE" not in env
    try:
        m["scoped_env"](d/"unknown", env)
    except ValueError:
        pass
    else:
        raise AssertionError("arbitrary label accepted")
    assert m["missing_class"]('Class "Vendor\\\\Provider" not found') == "Vendor\\\\Provider"
    assert m["missing_class"]("Target class [Example] does not exist") == "Example"
    assert m["missing_class"]("Class [x y] not found") is None
    assert m["missing_class"]('Class "A" not found\\nClass "B" not found') is None
    seen = []
    def artisan(tree, env, *args, log):
        seen.append(env["APP_SERVICES_CACHE"])
        return True
    def checks(label, tree, env, scratch, *, workspace):
        seen.append(env["APP_SERVICES_CACHE"])
        return True
    ns = {"artisan": artisan, "run_checks": checks}
    m["install_wrappers"](ns)
    assert ns["artisan"](d/"previous", env, "migrate", log=d/"log")
    assert ns["run_checks"]("candidate", d/"candidate", env, d, workspace=False)
    assert seen == [previous["APP_SERVICES_CACHE"], candidate["APP_SERVICES_CACHE"]]
`,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);
