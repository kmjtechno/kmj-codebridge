import test from "node:test";
import assert from "node:assert/strict";
import { createGitHubBridge } from "../src/github.js";

const repository = "kmjtechno/kmj-codebridge";
const input = { repository, number: 723 };
const config = {
  apiBase: "https://api.github.com/",
  publicReadOnly: true,
  repositories: [repository],
  cacheSeconds: 5,
};
const file = (index = 0, patch = "@@ -1 +1 @@\n-old\n+new") => ({
  filename: `docs/guide-${index}.md`,
  status: "modified",
  additions: 1,
  deletions: 1,
  changes: 2,
  patch,
});

test("PR file previews expose patch cutoff without claiming exact-source completeness", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls++;
    assert.equal(options.method, "GET");
    assert.equal(options.headers.authorization, undefined);
    assert.equal(
      String(url),
      `https://api.github.com/repos/${repository}/pulls/723/files?per_page=100`,
    );
    return Response.json([file(0, "+" + "x".repeat(16000))]);
  });
  const dispatch = createGitHubBridge(config);
  const result = await dispatch("github_pull_request_files", input);
  assert.equal(calls, 1);
  assert.equal(result.filesTruncated, false);
  assert.equal(result.patchesTruncated, true);
  assert.equal(result.truncated, true);
  assert.equal(result.evidenceComplete, false);
  assert.equal(result.files[0].patchAvailable, true);
  assert.equal(result.files[0].patchTruncated, true);
  assert.equal(Buffer.byteLength(result.files[0].patch), 12000);
});

test("first-page pagination and an exact full page remain visibly incomplete", async (t) => {
  let response;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return response;
  });
  for (const [count, link] of [
    [100, '<https://api.github.com/next-page>; rel="next"'],
    [100, null],
    [2, '<https://api.github.com/next-page>; rel="next"'],
  ]) {
    response = Response.json(
      Array.from({ length: count }, (_, i) => file(i)),
      {
        headers: link === null ? {} : { Link: link },
      },
    );
    const dispatch = createGitHubBridge(config);
    const result = await dispatch("github_pull_request_files", input);
    assert.equal(result.files.length, count);
    assert.equal(result.filesTruncated, true);
    assert.equal(result.truncated, true);
    assert.equal(result.evidenceComplete, false);
    assert.equal(result.patchesTruncated, false);
  }
  assert.equal(calls, 3, "never follow response-supplied pagination URLs");
});

test("pagination evidence survives cached and 304 responses", async (t) => {
  let clock = 100000;
  t.mock.method(Date, "now", () => clock);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    if (calls === 1)
      return Response.json([file()], {
        headers: {
          etag: '"review-page"',
          Link: '<https://api.github.com/next-page>; rel="next"',
        },
      });
    assert.equal(options.headers["if-none-match"], '"review-page"');
    return new Response(null, { status: 304 });
  });
  const dispatch = createGitHubBridge(config);
  const first = await dispatch("github_pull_request_files", input);
  const cached = await dispatch("github_pull_request_files", input);
  assert.equal(calls, 1);
  clock += 5001;
  const revalidated = await dispatch("github_pull_request_files", input);
  assert.equal(calls, 2);
  for (const result of [first, cached, revalidated]) {
    assert.equal(result.filesTruncated, true);
    assert.equal(result.truncated, true);
    assert.equal(result.evidenceComplete, false);
  }
});

test("missing, empty and redacted patches do not look like complete review evidence", async (t) => {
  const missing = file(0);
  delete missing.patch;
  const syntheticSecret = "review-fixture-value";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json([
      missing,
      file(1, ""),
      file(2, `+token=${syntheticSecret}`),
      file(3),
    ]),
  );
  const result = await createGitHubBridge(config)(
    "github_pull_request_files",
    input,
  );
  assert.equal(result.filesTruncated, false);
  assert.equal(result.patchesTruncated, false);
  assert.equal(result.patchesUnavailable, 2);
  assert.equal(result.patchesRedacted, 1);
  assert.equal(result.evidenceComplete, false);
  assert.equal(result.files[0].patchAvailable, false);
  assert.equal(result.files[1].patchAvailable, false);
  assert.equal(result.files[2].patchRedacted, true);
  assert.equal(result.files[3].patchAvailable, true);
  assert.equal(result.files[3].patchRedacted, false);
  assert.equal(result.files[3].patchTruncated, false);
  assert.ok(!JSON.stringify(result).includes(syntheticSecret));
});

test("redaction cannot hide the original patch byte cutoff", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json([file(0, "+token=" + "synthetic-value".repeat(1000))]),
  );
  const result = await createGitHubBridge(config)(
    "github_pull_request_files",
    input,
  );
  assert.ok(Buffer.byteLength(result.files[0].patch) < 12000);
  assert.equal(result.files[0].patchRedacted, true);
  assert.equal(result.files[0].patchTruncated, true);
  assert.equal(result.patchesTruncated, true);
  assert.equal(result.truncated, true);
  assert.equal(result.evidenceComplete, false);
});

test("patch byte cutoff never inserts a partial UTF-8 character", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json([file(0, "+" + "多".repeat(5000))]),
  );
  const result = await createGitHubBridge(config)(
    "github_pull_request_files",
    input,
  );
  assert.ok(Buffer.byteLength(result.files[0].patch) <= 12000);
  assert.equal(result.files[0].patch, "+" + "多".repeat(3999));
  assert.equal(result.files[0].patchTruncated, true);
  assert.equal(result.patchesTruncated, true);
});

test("malformed PR file data is denied rather than treated as an empty diff", async (t) => {
  let payload;
  t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  for (const value of [{ files: [] }, [null], [file(0, 42)]]) {
    payload = value;
    await assert.rejects(
      createGitHubBridge(config)("github_pull_request_files", input),
      /GITHUB_RESPONSE_INVALID/,
    );
  }
});
