import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("product outbox binds requests to immutable files and rejects failed or altered retries", () => {
  const result = spawnSync(
    process.platform === "win32" ? "python" : "python3",
    [
      "-I",
      "-B",
      "-c",
      String.raw`
import importlib.util
import subprocess
import tempfile
from pathlib import Path
from unittest.mock import patch

def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

builder = load('kmj_builder')
receiver = load('kmj_product_import')
with tempfile.TemporaryDirectory() as scratch:
    root = Path(scratch)
    builder.ROOT = root / 'outbox'
    for product in sorted(builder.PRODUCTS):
        source = root / (product + '.zip')
        source.write_bytes(product.encode())
        job = builder.prepare(product, '1.2.3', source)
        request = builder.inspect(job)
        assert receiver.validate(request) == job.name
        with patch.object(subprocess, 'run', side_effect=subprocess.CalledProcessError(1, 'scp')):
            try:
                builder.upload(job)
            except subprocess.CalledProcessError:
                pass
            else:
                raise AssertionError('transfer error was ignored')
        assert builder.prepare(product, '1.2.3', source) == job
        with patch.object(subprocess, 'run') as send:
            builder.upload(job)
            assert send.call_args.args[0][-1] == 'kmj-drop:' + request['sha256']
            (job / source.name).write_bytes(b'x' * request['size'])
            try:
                builder.upload(job)
            except ValueError:
                pass
            else:
                raise AssertionError('altered retry accepted')
            send.assert_called_once()
print('OUTBOX_PASS')
`,
    ],
    {
      cwd: fileURLToPath(new URL("../scripts/production/", import.meta.url)),
      encoding: "utf8",
      timeout: 30000,
    },
  );
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.match(result.stdout, /OUTBOX_PASS/);
});
