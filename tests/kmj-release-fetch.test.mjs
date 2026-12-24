import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("approved releases use fixed origins, verified bytes and non-overwriting rules", () => {
  const result = spawnSync(
    process.platform === "win32" ? "python" : "python3",
    [
      "-I",
      "-B",
      "-c",
      String.raw`
import hashlib, io, tempfile, sys
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request
sys.path.insert(0,str(Path.cwd()))
import kmj_release_fetch as f
import kmj_builder as b
import kmj_product_import as i
def rejects(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("unsafe request accepted")

assert f.PRODUCTS==b.PRODUCTS
h=hashlib.sha256(b"abc").hexdigest()
with tempfile.TemporaryDirectory() as tmp:
    f.RULES=Path(tmp)/'rules'
    f.QUEUE=Path(tmp)/'queue'
    f.DROP=Path(tmp)/'drop'
    for folder in [f.RULES,f.QUEUE,f.DROP]:
        folder.mkdir()
    def fixture(r):
        (f.DROP/r['sha256']).write_bytes(b'abc')
    with patch.object(f,'protected'), patch.object(f,'receive',side_effect=fixture) as receive:
        for product in sorted(b.PRODUCTS):
            r=dict(product=product,version='1.0.1',name=product+'.zip',size=3,sha256=h,windows=False)
            assert f.validate(r)==i.validate(r)==b.identity(r)
            args=[product,'1.0.1',r['name'],'3',h]
            f.approve(args)
            f.approve(args)
            rejects(lambda: f.approve(args[:-1]+['a'*64]))
        assert len(list(f.RULES.glob('github-*.json')))==len(b.PRODUCTS)
        assert f.scan()==0 and f.scan()==0
        assert receive.call_count==1
        (f.DROP/h).write_bytes(b'def')
        assert f.scan()==1
    for change in [dict(product='other'),dict(version='../'),dict(name='../a.zip'),dict(size=True),dict(sha256='x')]:
        rejects(lambda: f.address(r|change))
    f.copy_exact(io.BytesIO(b'abc'),io.BytesIO(),r)
    for data in (b'', b'ab', b'abcd', b'xyz'):
        rejects(lambda: f.copy_exact(io.BytesIO(data),io.BytesIO(),r))
    for url in ['http://objects.githubusercontent.com/a','https://objects.githubusercontent.com@evil.example/test','https://evil.example/a']:
        rejects(lambda: f.AssetRedirect().redirect_request(Request(f.address(r)),None,302,'Found',{},url))
print('RELEASE_FETCH_PASS')
`,
    ],
    {
      encoding: "utf8",
      cwd: fileURLToPath(new URL("../scripts/production/", import.meta.url)),
      timeout: 30000,
    },
  );
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.match(result.stdout, /RELEASE_FETCH_PASS/);
});
