import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  TARGETS,
  VIEWPORTS,
  allowedTarget,
  chromeCandidates,
  assess,
  createChromePrivateEnvironment,
  measureAfterTextReady,
  measureAfterImagesReady,
  IMAGE_SETTLE_EXPRESSION,
  OBSERVED_STYLE_EXPRESSION,
  compactStyleHashes,
} from "../scripts/browser-public-qa.mjs";

test("browser test destinations and viewports are fixed", () => {
  assert.deepEqual(Object.keys(TARGETS), ["kmj_public"]);
  assert.deepEqual(TARGETS.kmj_public.paths, ["/", "/products", "/login"]);
  assert.equal(TARGETS.kmj_public.origin, "https://kmjtechno.com");
  assert.deepEqual(
    VIEWPORTS.map((v) => [v.name, v.width]),
    [
      ["desktop", 1440],
      ["tablet", 768],
      ["mobile", 390],
    ],
  );
  for (const origin of [
    "http://localhost:8080",
    "https://attacker.invalid",
    "file:///etc/passwd",
    "http://169.254.169.254",
    "__proto__",
  ])
    assert.throws(() => allowedTarget(origin), /BROWSER_TARGET_NOT_ALLOWED/);
  assert.ok(chromeCandidates("win32").every((v) => v.endsWith(".exe")));
  assert.ok(chromeCandidates("linux").every((v) => path.posix.isAbsolute(v)));
});
test("browser QA fails for bad navigation, blank pages, JS or layout defects", () => {
  const good = {
    actualUrl: "https://kmjtechno.com/products",
    expectedUrl: "https://kmjtechno.com/products",
    httpStatus: 200,
    bodyLength: 210,
    overflowPx: 0,
    brokenImages: 0,
    exceptions: 0,
  };
  assert.deepEqual(assess(good), []);
  assert.deepEqual(
    assess({
      ...good,
      actualUrl: "https://other.invalid",
      httpStatus: 404,
      bodyLength: 0,
      overflowPx: 19,
      brokenImages: 2,
      exceptions: 1,
    }),
    [
      "UNEXPECTED_NAVIGATION",
      "HTTP_NOT_200",
      "BLANK_PAGE",
      "BROKEN_IMAGES",
      "JS_EXCEPTIONS",
      "HORIZONTAL_OVERFLOW",
    ],
  );
});
test("CodeBridge browser MCP tools use the existing nonblocking runner", () => {
  const src = fs.readFileSync("src/tools.js", "utf8");
  const browser = fs.readFileSync("scripts/browser-public-qa.mjs", "utf8");
  assert.match(src, /browser_qa_start:/);
  assert.match(src, /browser_qa_receipt:/);
  assert.match(src, /if \(p\.id !== "kmj-main-platform" \|\| !p\.writable\)/);
  assert.match(src, /gate: "browser-qa:kmj-public"/);
  assert.match(src, /return runner\.run\(\{/);
  assert.match(src, /fileURLToPath\(/);
  assert.match(
    src,
    /runner\.jobs\.get\(a\.job\) \?\? runner\.archive\.get\(a\.job\)/,
  );
  assert.match(src, /actual !== sample\.sha256/);
  assert.match(browser, /--remote-debugging-pipe/);
  assert.match(browser, /--user-data-dir=/);
  // Unsettled lazy images must never be reported as successfully loaded.
  assert.match(browser, /filter\(i=>!i\.complete\|\|!i\.naturalWidth\)/);
  assert.match(browser, /awaitPromise: true/);
  assert.match(browser, /image\.loading===\x27lazy\x27/);
  assert.match(
    browser,
    /if \(process\.platform !== "win32" && process\.getuid\?\.\(\) === 0\)/,
  );
  assert.doesNotMatch(browser, /--no-sandbox|--remote-debugging-port/);
  assert.doesNotMatch(src, /execFileSync\("chrome"/);
  assert.doesNotMatch(
    browser,
    /process\.env\.(?:PASSWORD|TOKEN|COOKIE|SECRET)/,
  );
});

test("Chrome receives isolated writable HOME and XDG dirs under hardened agents", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-browser-env-test-"));
  try {
    const inheritedHome = process.env.HOME;
    const env = createChromePrivateEnvironment(root, {
      HOME: "/restricted/service/home",
      XDG_CONFIG_HOME: "/restricted/config",
      XDG_CACHE_HOME: "/restricted/cache",
      PATH: "/usr/bin:/bin",
    });
    const directories =
      process.platform === "win32"
        ? [env.USERPROFILE, env.LOCALAPPDATA, env.APPDATA, env.TEMP, env.TMP]
        : [env.HOME, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.TMPDIR];
    const names =
      process.platform === "win32"
        ? ["home", "config", "config", "tmp", "tmp"]
        : ["home", "config", "cache", "tmp"];
    assert.deepEqual(
      directories,
      names.map((name) => path.join(root, name)),
    );
    assert.equal(env.PATH, "/usr/bin:/bin");
    for (const directory of new Set(directories)) {
      const stat = fs.statSync(directory);
      assert.ok(stat.isDirectory());
      if (process.platform !== "win32") assert.equal(stat.mode & 0o077, 0);
    }
    assert.equal(process.env.HOME, inheritedHome);
    const source = fs.readFileSync("scripts/browser-public-qa.mjs", "utf8");
    assert.match(source, /env: chromeEnv/);
    assert.match(source, /fs\.rmSync\(profileRoot/);
    assert.doesNotMatch(source, /--no-sandbox|--remote-debugging-port/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("browser readiness waits for hydrated text without suppressing genuine blank pages", async () => {
  let now = 0;
  let attempts = 0;
  const hydrated = await measureAfterTextReady(
    async () => ({ bodyLength: [0, 0, 15055][attempts++] }),
    {
      timeoutMs: 400,
      pollMs: 100,
      clock: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    },
  );
  assert.equal(hydrated.bodyLength, 15055);
  assert.equal(attempts, 3);
  assert.equal(now, 200);

  now = 0;
  attempts = 0;
  const trulyBlank = await measureAfterTextReady(
    async () => {
      attempts++;
      return { bodyLength: 0 };
    },
    {
      timeoutMs: 400,
      pollMs: 200,
      clock: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    },
  );
  assert.equal(trulyBlank.bodyLength, 0);
  assert.equal(attempts, 3);
  assert.equal(now, 400);
  assert.deepEqual(
    assess({
      actualUrl: "https://kmjtechno.com/products",
      expectedUrl: "https://kmjtechno.com/products",
      httpStatus: 200,
      bodyLength: trulyBlank.bodyLength,
      overflowPx: 0,
      brokenImages: 0,
      exceptions: 0,
    }),
    ["BLANK_PAGE"],
  );
});

test("browser compatibility profile uses captured commands without widening execution", () => {
  const src = fs.readFileSync("src/tools.js", "utf8");
  assert.match(src, /a\.command === "browser_public_qa"/);
  assert.match(src, /\["start", "semantic"\]\.includes\(a\.variant\)/);
  assert.match(src, /a\.laneId !== undefined/);
  assert.match(src, /a\.expectedHead !== undefined/);
  assert.match(src, /p\.id !== "kmj-main-platform" \|\| !p\.writable/);
  assert.match(src, /gate: "browser-qa:kmj-public"/);
  assert.match(src, /command: process\.execPath/);
  assert.match(src, /"kmj_public"/);
  assert.match(src, /timeoutMs: 120000/);
});

test("mobile lazy-image traversal reaches below fold and restores scroll state", async () => {
  const positions = [];
  const image = {
    loading: "lazy",
    complete: false,
    naturalWidth: 0,
    listeners: {},
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    },
  };
  const second = {
    loading: "lazy",
    complete: false,
    naturalWidth: 0,
    listeners: {},
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    },
  };
  const html = { scrollHeight: 3200, style: { scrollBehavior: "smooth" } };
  const document = {
    documentElement: html,
    body: { scrollHeight: 3200 },
    fonts: { ready: Promise.resolve() },
    images: [image],
  };
  const window = {
    scrollTo(_x, y) {
      positions.push(y);
      if (y >= 600) {
        image.complete = true;
        image.naturalWidth = 240;
        image.listeners.load?.();
      }
      if (y >= 1200 && !document.images.includes(second))
        document.images.push(second);
      if (y >= 1800) {
        second.complete = true;
        second.naturalWidth = 280;
        second.listeners.load?.();
      }
    },
  };
  const done = await vm.runInNewContext(IMAGE_SETTLE_EXPRESSION, {
    document,
    window,
    setTimeout: (callback) => {
      callback();
      return 0;
    },
  });
  assert.equal(done, true);
  assert.ok(positions.includes(600));
  assert.ok(positions.includes(1800));
  assert.equal(positions.at(-1), 0);
  assert.equal(html.style.scrollBehavior, "smooth");
  assert.equal(document.images.length, 2);
  assert.ok(document.images.every((i) => i.complete && i.naturalWidth > 0));
  assert.ok(document.images.every((i) => i.loading === "eager"));
});

test("lazy image traversal is capped and never turns unresolved images into PASS", async () => {
  const positions = [];
  const pending = {
    loading: "lazy",
    complete: false,
    naturalWidth: 0,
    addEventListener() {},
  };
  const html = { scrollHeight: 1000000000, style: { scrollBehavior: "auto" } };
  const document = {
    documentElement: html,
    body: { scrollHeight: 1000000000 },
    fonts: { ready: Promise.resolve() },
    images: [pending],
  };
  const window = {
    scrollTo(_x, y) {
      positions.push(y);
    },
  };
  assert.equal(
    await vm.runInNewContext(IMAGE_SETTLE_EXPRESSION, {
      document,
      window,
      setTimeout: (callback) => {
        callback();
        return 0;
      },
    }),
    true,
  );
  assert.ok(positions.length <= 42);
  assert.ok(positions.every((n) => n >= 0 && n <= 24000));
  assert.equal(positions.at(-1), 0);
  assert.equal(pending.complete, false);
  const sample = {
    actualUrl: "https://kmjtechno.com/",
    expectedUrl: "https://kmjtechno.com/",
    httpStatus: 200,
    bodyLength: 600,
    overflowPx: 0,
    exceptions: 0,
    brokenImages: 1,
    pendingImages: 1,
    failedImages: 0,
  };
  assert.deepEqual(assess(sample), ["PENDING_IMAGES_TIMEOUT"]);
  const source = fs.readFileSync("scripts/browser-public-qa.mjs", "utf8");
  assert.match(source, /expression: IMAGE_SETTLE_EXPRESSION/);
  assert.doesNotMatch(source, /--no-sandbox|--remote-debugging-port/);
});

test("mobile lazy images settle within bounded retry without suppressing actual failures", async () => {
  let now = 0;
  let checks = 0;
  const samples = [
    { pendingImages: 27, failedImages: 0, brokenImages: 27 },
    { pendingImages: 8, failedImages: 0, brokenImages: 8 },
    { pendingImages: 0, failedImages: 0, brokenImages: 0 },
  ];
  const settled = await measureAfterImagesReady(async () => samples[checks++], {
    timeoutMs: 3000,
    pollMs: 200,
    clock: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  });
  assert.deepEqual(settled, samples[2]);
  assert.equal(checks, 3);
  assert.equal(now, 400);

  // A missing or undecodable resource is never silently accepted.
  const failed = await measureAfterImagesReady(
    async () => {
      throw Error("must not retry hard failure");
    },
    { initial: { pendingImages: 0, failedImages: 1, brokenImages: 1 } },
  );
  assert.equal(failed.brokenImages, 1);
  assert.deepEqual(
    assess({
      actualUrl: "https://kmjtechno.com/",
      expectedUrl: "https://kmjtechno.com/",
      httpStatus: 200,
      bodyLength: 600,
      overflowPx: 0,
      brokenImages: failed.brokenImages,
      exceptions: 0,
    }),
    ["BROKEN_IMAGES"],
  );
});

test("QA distinguishes pending-only image timeouts from hard broken assets", () => {
  const good = {
    actualUrl: "https://kmjtechno.com/",
    expectedUrl: "https://kmjtechno.com/",
    httpStatus: 200,
    bodyLength: 600,
    overflowPx: 0,
    exceptions: 0,
  };
  assert.deepEqual(
    assess({ ...good, brokenImages: 17, pendingImages: 17, failedImages: 0 }),
    ["PENDING_IMAGES_TIMEOUT"],
  );
  assert.deepEqual(
    assess({ ...good, brokenImages: 1, pendingImages: 0, failedImages: 1 }),
    ["BROKEN_IMAGES"],
  );
  assert.deepEqual(
    assess({ ...good, brokenImages: 18, pendingImages: 17, failedImages: 1 }),
    ["BROKEN_IMAGES", "PENDING_IMAGES_TIMEOUT"],
  );
  // A legacy receipt with only a brokenImages count remains a failure.
  assert.deepEqual(assess({ ...good, brokenImages: 2 }), ["BROKEN_IMAGES"]);
});

test("known hard-failed images stop the pending-only retry immediately", async () => {
  let measurements = 0;
  const mixed = { pendingImages: 17, failedImages: 1, brokenImages: 18 };
  const result = await measureAfterImagesReady(
    async () => {
      measurements++;
      return mixed;
    },
    {
      initial: mixed,
      timeoutMs: 3000,
      sleep: async () => {
        throw Error("unexpected retry");
      },
    },
  );
  assert.equal(result, mixed);
  assert.equal(measurements, 0);
});

test("unsettled mobile images remain FAIL once retry budget expires", async () => {
  let now = 0;
  let checks = 0;
  const pending = await measureAfterImagesReady(
    async () => {
      checks++;
      return { pendingImages: 27, failedImages: 0, brokenImages: 27 };
    },
    {
      timeoutMs: 600,
      pollMs: 200,
      clock: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    },
  );
  assert.equal(pending.brokenImages, 27);
  assert.equal(checks, 4);
  assert.equal(now, 600);
});


test("fixed public style observations are hashed and never expose CSS values", () => {
  const style = {
    color: "rgb(1, 2, 3)",
    backgroundColor: "rgba(0, 0, 0, 0)",
    fontSize: "16px",
  };
  const observed = vm.runInNewContext(OBSERVED_STYLE_EXPRESSION, {
    document: { documentElement: {}, body: {} },
    getComputedStyle: () => style,
  });
  const hashes = compactStyleHashes(observed);
  assert.deepEqual(Object.keys(hashes).sort(), [
    "bodyBackground",
    "bodyColor",
    "bodyFontSize",
    "rootBackground",
    "rootColor",
    "rootFontSize",
  ]);
  assert.ok(
    Object.values(hashes).every((value) => /^[a-f0-9]{64}$/.test(value)),
  );
  assert.doesNotMatch(JSON.stringify(hashes), /rgb|16px|private/);
  assert.equal(compactStyleHashes({ ...observed, extra: "private" }), null);
  assert.equal(compactStyleHashes({ ...observed, bodyColor: "" }), null);
  assert.equal(
    compactStyleHashes({ ...observed, bodyColor: "private\\nvalue" }),
    null,
  );
});
