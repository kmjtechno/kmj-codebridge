import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import {
  hostedConfig,
  hostedOmniDeskOptInWitness,
  startHostedGateway,
} from "../src/hosted.js";
import { deployedCommit } from "../src/gateway.js";
import { VERSION } from "../src/version.js";
import { generateKeyPairSync } from "node:crypto";
const { publicKey } = generateKeyPairSync("ed25519");
const config = {
  allowedHosts: ["bridge.example"],
  openaiAppsChallenge: "openai-test-challenge",
  oauth: {
    issuer: "https://identity.example",
    resource: "https://bridge.example/mcp",
    jwks: { keys: [publicKey.export({ format: "jwk" })] },
  },
  users: [
    {
      id: "u1",
      subject: "user1",
      tenant: "t1",
      devices: { d1: ["p1"] },
      permissions: ["read"],
    },
  ],
  agents: [{ id: "d1", tenant: "t1", tokenHash: "a".repeat(64) }],
};
test("hosted config can enable the GitHub bridge from private environment settings", () => {
  const parsed = hostedConfig(JSON.stringify(config), "10000", {
    CODEBRIDGE_GITHUB_API_BASE:
      "https://kmj-autonomous-dev-controller.onrender.com/codebridge/github/",
    CODEBRIDGE_GITHUB_PROXY_TOKEN: "x".repeat(48),
    CODEBRIDGE_GITHUB_REPOSITORIES:
      "kmjtechno/kmj-codebridge,kmjtechno/kmj-main-platform",
  });
  assert.deepEqual(parsed.github, {
    apiBase:
      "https://kmj-autonomous-dev-controller.onrender.com/codebridge/github/",
    tokenEnv: "CODEBRIDGE_GITHUB_PROXY_TOKEN",
    repositories: ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-main-platform"],
    cacheSeconds: 30,
  });
});

test("hosted CloudOS opt-in adds exactly one repo without widening existing private grants", () => {
  const secured = {
    ...config,
    github: {
      apiBase: "https://existing-github-proxy.example/",
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-cinecore"],
      cacheSeconds: 30,
    },
  };
  const baseline = hostedConfig(JSON.stringify(secured), "10000", {});
  assert.deepEqual(baseline.github.repositories, secured.github.repositories);

  const optedIn = hostedConfig(JSON.stringify(secured), "10000", {
    CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true",
  });
  assert.deepEqual(optedIn.github.repositories, [
    "kmjtechno/kmj-codebridge",
    "kmjtechno/kmj-cinecore",
    "kmjtechno/kmj-cloudos",
  ]);
  assert.equal(optedIn.github.tokenEnv, secured.github.tokenEnv);
  assert.equal(optedIn.github.apiBase, secured.github.apiBase);
  assert.deepEqual(optedIn.users, baseline.users);

  const alreadyGranted = {
    ...secured,
    github: {
      ...secured.github,
      repositories: [...secured.github.repositories, "kmjtechno/kmj-cloudos"],
    },
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(alreadyGranted), "10000", {
      CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true",
    }).github.repositories,
    alreadyGranted.github.repositories,
  );
  assert.deepEqual(
    hostedConfig(JSON.stringify(secured), "10000", {
      CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "false",
    }).github.repositories,
    secured.github.repositories,
  );
});

test("hosted CloudOS opt-in fails closed without a configured private GitHub credential", () => {
  const env = { CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true" };
  assert.throws(
    () => hostedConfig(JSON.stringify(config), "10000", env),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        ...env,
        CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
        CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "TRUE",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  const privateEnv = {
    CODEBRIDGE_GITHUB_API_BASE: "https://github-proxy.example/",
    CODEBRIDGE_GITHUB_PROXY_TOKEN: "x".repeat(48),
    CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
    CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true",
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(config), "10000", privateEnv).github
      .repositories,
    ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-cloudos"],
  );
});

test("hosted Calibration Studio opt-in is private, exact-scoped, and preserves existing grants", () => {
  const original = {
    ...config,
    github: {
      apiBase: "https://existing-github-proxy.example/",
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-cinecore"],
      cacheSeconds: 30,
    },
  };
  const baseline = hostedConfig(JSON.stringify(original), "10000", {});
  const scoped = hostedConfig(JSON.stringify(original), "10000", {
    CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "true",
  });
  assert.deepEqual(scoped.github.repositories, [
    "kmjtechno/kmj-codebridge",
    "kmjtechno/kmj-cinecore",
    "kmjtechno/KMJ-Calibration-Studio",
  ]);
  assert.equal(scoped.github.tokenEnv, baseline.github.tokenEnv);
  assert.equal(scoped.github.apiBase, baseline.github.apiBase);
  assert.deepEqual(scoped.users, baseline.users);
  assert.deepEqual(scoped.agents, baseline.agents);
  assert.deepEqual(
    hostedConfig(JSON.stringify(original), "10000", {
      CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "false",
    }).github.repositories,
    baseline.github.repositories,
  );
  assert.deepEqual(
    hostedConfig(
      JSON.stringify({
        ...original,
        github: {
          ...original.github,
          repositories: [
            ...original.github.repositories,
            "kmjtechno/KMJ-Calibration-Studio",
          ],
        },
      }),
      "10000",
      {
        CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "true",
      },
    ).github.repositories,
    [
      "kmjtechno/kmj-codebridge",
      "kmjtechno/kmj-cinecore",
      "kmjtechno/KMJ-Calibration-Studio",
    ],
  );
});

test("hosted Calibration Studio opt-in fails closed on anonymous or incomplete private credentials", () => {
  const optIn = { CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "true" };
  assert.throws(
    () => hostedConfig(JSON.stringify(config), "10000", optIn),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        ...optIn,
        CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
        CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "TRUE",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        ...optIn,
        CODEBRIDGE_GITHUB_API_BASE: "https://github-proxy.example/",
        CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  const privateEnv = {
    ...optIn,
    CODEBRIDGE_GITHUB_API_BASE: "https://github-proxy.example/",
    CODEBRIDGE_GITHUB_PROXY_TOKEN: "x".repeat(48),
    CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(config), "10000", privateEnv).github
      .repositories,
    ["kmjtechno/kmj-codebridge", "kmjtechno/KMJ-Calibration-Studio"],
  );
});

test("hosted CloudOS and Calibration Studio owner opt-ins preserve both exact scopes", () => {
  const secured = {
    ...config,
    github: {
      apiBase: "https://existing-github-proxy.example/",
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge"],
      cacheSeconds: 30,
    },
  };
  const scoped = hostedConfig(JSON.stringify(secured), "10000", {
    CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true",
    CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "true",
  });
  assert.deepEqual(scoped.github.repositories, [
    "kmjtechno/kmj-codebridge",
    "kmjtechno/kmj-cloudos",
    "kmjtechno/KMJ-Calibration-Studio",
  ]);
});

test("OmniDesk public-only opt-in preserves public mode and existing grants", () => {
  const baseline = {
    CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
    CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
  };
  const raw = JSON.stringify(config);
  const original = hostedConfig(raw, "10000", baseline);
  const actual = hostedConfig(raw, "10000", {
    ...baseline,
    CODEBRIDGE_ENABLE_OMNIDESK_PUBLIC_READ_ONLY_REPOSITORY: "true",
  });
  assert.deepEqual(actual, {
    ...original,
    github: {
      ...original.github,
      repositories: ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-omnidesk"],
    },
  });
  assert.equal(actual.github.publicReadOnly, true);
  assert.equal(actual.github.apiBase, "https://api.github.com/");
  assert.equal(actual.github.tokenEnv, undefined);
  assert.deepEqual(hostedConfig(raw, "10000", baseline), original);
});

test("OmniDesk public-only opt-in cannot activate or downgrade a private bridge", () => {
  const optIn = {
    CODEBRIDGE_ENABLE_OMNIDESK_PUBLIC_READ_ONLY_REPOSITORY: "true",
  };
  const raw = JSON.stringify(config);
  assert.throws(
    () => hostedConfig(raw, "10000", optIn),
    /HOSTED_CONFIG_INVALID/,
  );
  const secured = JSON.stringify({
    ...config,
    github: {
      tokenEnv: "KMJ_PRIVATE_TEST_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge"],
    },
  });
  assert.throws(
    () => hostedConfig(secured, "10000", optIn),
    /HOSTED_CONFIG_INVALID/,
  );
  const publicMode = {
    CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
    CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
  };
  assert.throws(
    () =>
      hostedConfig(raw, "10000", {
        ...publicMode,
        ...optIn,
        CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "true",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(raw, "10000", {
        ...publicMode,
        CODEBRIDGE_ENABLE_OMNIDESK_PUBLIC_READ_ONLY_REPOSITORY: "TRUE",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
});

test("OmniDesk shadow preflight classifies without changing the actual scope", () => {
  const env = { CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "false" };
  const before = { ...env };
  const secured = {
    ...config,
    github: {
      tokenEnv: "KMJ_PRIVATE_TEST_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge"],
    },
  };
  const raw = JSON.stringify(secured);
  assert.equal(
    hostedOmniDeskOptInWitness(raw, "10000", env),
    "SHADOW_VALIDATION_PASS",
  );
  assert.deepEqual(env, before);
  assert.deepEqual(hostedConfig(raw, "10000", env).github.repositories, [
    "kmjtechno/kmj-codebridge",
  ]);
});

test("OmniDesk shadow preflight safely classifies unavailable GitHub modes", () => {
  assert.equal(
    hostedOmniDeskOptInWitness("invalid", "10000", {}),
    "BASELINE_VALIDATION_FAILED",
  );
  assert.equal(
    hostedOmniDeskOptInWitness(JSON.stringify(config), "10000", {}),
    "GITHUB_BRIDGE_MISSING",
  );
  assert.equal(
    hostedOmniDeskOptInWitness(JSON.stringify(config), "10000", {
      CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
      CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
    }),
    "GITHUB_PUBLIC_READ_ONLY",
  );
});

test("OmniDesk shadow preflight preserves the exact repository capacity gate", () => {
  const repositories = Array.from(
    { length: 100 },
    (_, i) => `kmjtechno/test-${i}`,
  );
  const secured = {
    ...config,
    github: { tokenEnv: "KMJ_PRIVATE_TEST_TOKEN", repositories },
  };
  assert.equal(
    hostedOmniDeskOptInWitness(JSON.stringify(secured), "10000", {}),
    "GITHUB_REPOSITORY_LIMIT",
  );
  repositories[99] = "kmjtechno/kmj-omnidesk";
  assert.equal(
    hostedOmniDeskOptInWitness(JSON.stringify(secured), "10000", {}),
    "SHADOW_VALIDATION_PASS",
  );
});

test("hosted OmniDesk owner opt-in allows only the exact repository and preserves existing grants", () => {
  const secured = {
    ...config,
    github: {
      apiBase: "https://existing-github-proxy.example/",
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-main-platform"],
      cacheSeconds: 30,
    },
  };
  const baseline = hostedConfig(JSON.stringify(secured), "10000", {});
  assert.deepEqual(baseline.github.repositories, secured.github.repositories);
  const active = hostedConfig(JSON.stringify(secured), "10000", {
    CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "true",
  });
  assert.deepEqual(active.github.repositories, [
    "kmjtechno/kmj-codebridge",
    "kmjtechno/kmj-main-platform",
    "kmjtechno/kmj-omnidesk",
  ]);
  assert.equal(active.github.tokenEnv, baseline.github.tokenEnv);
  assert.equal(active.github.apiBase, baseline.github.apiBase);
  assert.deepEqual(active.users, baseline.users);
  assert.deepEqual(active.agents, baseline.agents);
  assert.deepEqual(
    hostedConfig(JSON.stringify(secured), "10000", {
      CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "false",
    }).github.repositories,
    baseline.github.repositories,
  );
  const alreadyGranted = {
    ...secured,
    github: {
      ...secured.github,
      repositories: [...secured.github.repositories, "kmjtechno/kmj-omnidesk"],
    },
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(alreadyGranted), "10000", {
      CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "true",
    }).github.repositories,
    alreadyGranted.github.repositories,
  );
});

test("hosted OmniDesk opt-in rejects anonymous and invalid settings without granting anything", () => {
  const optIn = { CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "true" };
  assert.throws(
    () => hostedConfig(JSON.stringify(config), "10000", optIn),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        ...optIn,
        CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
        CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "TRUE",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        ...optIn,
        CODEBRIDGE_GITHUB_API_BASE: "https://github-proxy.example/",
        CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  const privateEnv = {
    ...optIn,
    CODEBRIDGE_GITHUB_API_BASE: "https://github-proxy.example/",
    CODEBRIDGE_GITHUB_PROXY_TOKEN: "x".repeat(48),
    CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(config), "10000", privateEnv).github
      .repositories,
    ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-omnidesk"],
  );
});

test("hosted OmniDesk opt-in composes without replacing CloudOS or Calibration grants", () => {
  const secured = {
    ...config,
    github: {
      apiBase: "https://existing-github-proxy.example/",
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge"],
      cacheSeconds: 30,
    },
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(secured), "10000", {
      CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true",
      CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "true",
      CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "true",
    }).github.repositories,
    [
      "kmjtechno/kmj-codebridge",
      "kmjtechno/kmj-cloudos",
      "kmjtechno/KMJ-Calibration-Studio",
      "kmjtechno/kmj-omnidesk",
    ],
  );
});

test("hosted config supports explicit public read-only GitHub mode without a credential", () => {
  const parsed = hostedConfig(JSON.stringify(config), "10000", {
    CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
    CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
  });
  assert.deepEqual(parsed.github, {
    apiBase: "https://api.github.com/",
    publicReadOnly: true,
    repositories: ["kmjtechno/kmj-codebridge"],
    cacheSeconds: 30,
  });
});

test("hosted config can switch OAuth user grants to the issuer introspection endpoint", () => {
  const parsed = hostedConfig(JSON.stringify(config), "10000", {
    CODEBRIDGE_USER_INTROSPECTION_ENDPOINT:
      "https://identity.example/api/codebridge/v1/user-access/introspect",
  });
  assert.deepEqual(parsed.userIntrospection, {
    endpoint:
      "https://identity.example/api/codebridge/v1/user-access/introspect",
    cacheSeconds: 30,
  });
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        CODEBRIDGE_USER_INTROSPECTION_ENDPOINT:
          "https://other.example/api/codebridge/v1/user-access/introspect",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
});

test("hosted config auto-discovers same-origin user introspection even with static users", () => {
  const sameOrigin = {
    ...config,
    oauth: {
      ...config.oauth,
      issuer: "https://kmjtechno.com",
      resource: "https://kmjtechno.com/mcp",
    },
    allowedHosts: ["kmjtechno.com"],
  };
  const parsed = hostedConfig(JSON.stringify(sameOrigin), "10000", {});
  assert.deepEqual(parsed.userIntrospection, {
    endpoint: "https://kmjtechno.com/api/codebridge/v1/user-access/introspect",
    cacheSeconds: 30,
  });
});

test("hosted config rejects partial GitHub environment settings", () => {
  assert.throws(
    () =>
      hostedConfig(JSON.stringify(config), "10000", {
        CODEBRIDGE_GITHUB_API_BASE: "https://proxy.example/",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
});

test("hosted health proves the configured GitHub bridge can reach an allowed repository", async (t) => {
  const previous = {
    apiBase: process.env.CODEBRIDGE_GITHUB_API_BASE,
    token: process.env.CODEBRIDGE_GITHUB_PROXY_TOKEN,
    repositories: process.env.CODEBRIDGE_GITHUB_REPOSITORIES,
    fetch: globalThis.fetch,
  };
  process.env.CODEBRIDGE_GITHUB_API_BASE = "https://github-proxy.example/";
  process.env.CODEBRIDGE_GITHUB_PROXY_TOKEN = "x".repeat(48);
  process.env.CODEBRIDGE_GITHUB_REPOSITORIES = "kmjtechno/kmj-codebridge";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (
      !url.startsWith(
        "https://github-proxy.example/repos/kmjtechno/kmj-codebridge",
      )
    )
      throw new Error("unexpected GitHub probe URL");
    return new Response(
      JSON.stringify({
        full_name: "kmjtechno/kmj-codebridge",
        default_branch: "main",
        private: true,
        archived: false,
        visibility: "private",
        updated_at: "2026-10-03T00:00:00Z",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  t.after(() => {
    for (const [name, value] of [
      ["CODEBRIDGE_GITHUB_API_BASE", previous.apiBase],
      ["CODEBRIDGE_GITHUB_PROXY_TOKEN", previous.token],
      ["CODEBRIDGE_GITHUB_REPOSITORIES", previous.repositories],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    globalThis.fetch = previous.fetch;
  });

  const gateway = await startHostedGateway(JSON.stringify(config), "0");
  const url = gateway.url.replace("0.0.0.0", "127.0.0.1");
  try {
    const health = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), {
      status: "ok",
      version: VERSION,
      capabilities: { github: true, githubReady: false },
      githubReadiness: { state: "checking", checking: true },
    });
    // Liveness must not wait for the optional GitHub dependency. Once its
    // coalesced background probe finishes, readiness may become true.
    await new Promise((resolve) => setImmediate(resolve));
    const confirmed = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    assert.equal(confirmed.status, 200);
    const confirmedBody = JSON.parse(confirmed.body);
    assert.equal(confirmedBody.capabilities.githubReady, true);
    assert.equal(confirmedBody.githubReadiness.state, "ready");
    assert.equal(confirmedBody.githubReadiness.error, undefined);
  } finally {
    await gateway.close();
  }
});

test("hosted static OAuth users default omitted device grants to deny-all", () => {
  const { devices: _devices, ...userWithoutDevices } = config.users[0];
  const parsed = hostedConfig(
    JSON.stringify({ ...config, users: [userWithoutDevices] }),
    "10000",
    {},
  );
  assert.deepEqual(parsed.users[0].devices, {});
});

test("hosted mode requires OAuth and matching public hostname", () => {
  for (const value of [
    { ...config, oauth: undefined },
    { ...config, allowedHosts: ["wrong.example"] },
  ])
    assert.throws(() => hostedConfig(JSON.stringify(value), "10000"));
});
test("hosted mode rejects malformed config and unsafe ports without exposing credentials", () => {
  for (const port of ["-1", "1.5", "65536", "10000garbage", ""])
    assert.throws(() => hostedConfig(JSON.stringify(config), port));
  assert.throws(
    () => hostedConfig("secret-invalid-json", "10000"),
    /HOSTED_CONFIG_INVALID/,
  );
});
test("hosted config binds platform port and all interfaces", () => {
  const parsed = hostedConfig(JSON.stringify(config), "10000");
  assert.equal(parsed.port, 10000);
  assert.equal(parsed.host, "0.0.0.0");
  assert.deepEqual(parsed.allowedHosts, ["bridge.example"]);
});
test("hosted health exposes a validated RENDER_GIT_COMMIT so a stale deploy is never silently invisible (issue #274)", async (t) => {
  const previous = process.env.RENDER_GIT_COMMIT;
  t.after(() => {
    if (previous === undefined) delete process.env.RENDER_GIT_COMMIT;
    else process.env.RENDER_GIT_COMMIT = previous;
  });

  delete process.env.RENDER_GIT_COMMIT;
  const noCommit = await startHostedGateway(JSON.stringify(config), "0");
  try {
    const url = noCommit.url.replace("0.0.0.0", "127.0.0.1");
    const health = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    const body = JSON.parse(health.body);
    assert.equal(Object.hasOwn(body, "commit"), false);
  } finally {
    await noCommit.close();
  }

  // Render-provided, but malformed: never echoed into a public response.
  process.env.RENDER_GIT_COMMIT = "'; DROP TABLE users; --";
  const malformed = await startHostedGateway(JSON.stringify(config), "0");
  try {
    const url = malformed.url.replace("0.0.0.0", "127.0.0.1");
    const health = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    assert.equal(Object.hasOwn(JSON.parse(health.body), "commit"), false);
  } finally {
    await malformed.close();
  }

  process.env.RENDER_GIT_COMMIT = "a".repeat(40);
  const withCommit = await startHostedGateway(JSON.stringify(config), "0");
  try {
    const url = withCommit.url.replace("0.0.0.0", "127.0.0.1");
    const health = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    assert.equal(JSON.parse(health.body).commit, "a".repeat(40));
  } finally {
    await withCommit.close();
  }
});

test("non-Render deploys report CODEBRIDGE_SOURCE_COMMIT; Render's own commit wins", () => {
  const render = "a".repeat(40);
  const source = "b".repeat(40);
  assert.equal(deployedCommit({}), null);
  assert.equal(deployedCommit({ CODEBRIDGE_SOURCE_COMMIT: source }), source);
  assert.equal(
    deployedCommit({
      RENDER_GIT_COMMIT: render,
      CODEBRIDGE_SOURCE_COMMIT: source,
    }),
    render,
  );
  assert.equal(
    deployedCommit({ CODEBRIDGE_SOURCE_COMMIT: "main; rm -rf /" }),
    null,
  );
  assert.equal(deployedCommit({ CODEBRIDGE_SOURCE_COMMIT: "ABCDEF1" }), null);
});

test("public MCP initialize reports the validated deploy commit for /mcp-only origins", async (t) => {
  const previous = {
    render: process.env.RENDER_GIT_COMMIT,
    source: process.env.CODEBRIDGE_SOURCE_COMMIT,
  };
  t.after(() => {
    for (const [key, value] of [
      ["RENDER_GIT_COMMIT", previous.render],
      ["CODEBRIDGE_SOURCE_COMMIT", previous.source],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const initialize = async (gateway) => {
    const url = gateway.url.replace("0.0.0.0", "127.0.0.1");
    const response = await httpRequest(url + "/mcp", {
      method: "POST",
      headers: {
        host: "bridge.example",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "deploy-probe", version: "1.0.0" },
        },
      }),
    });
    assert.equal(response.status, 200);
    const data = response.body
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    const payload = JSON.parse(data ? data.slice(5) : response.body);
    return payload.result.serverInfo;
  };

  delete process.env.RENDER_GIT_COMMIT;
  delete process.env.CODEBRIDGE_SOURCE_COMMIT;
  const unmarked = await startHostedGateway(JSON.stringify(config), "0");
  try {
    const info = await initialize(unmarked);
    assert.equal(info.version, VERSION);
    assert.equal(Object.hasOwn(info, "commit"), false);
  } finally {
    await unmarked.close();
  }

  process.env.CODEBRIDGE_SOURCE_COMMIT = "c".repeat(40);
  const marked = await startHostedGateway(JSON.stringify(config), "0");
  try {
    assert.equal((await initialize(marked)).commit, "c".repeat(40));
    const url = marked.url.replace("0.0.0.0", "127.0.0.1");
    const health = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    assert.equal(JSON.parse(health.body).commit, "c".repeat(40));
  } finally {
    await marked.close();
  }
});

test("hosted gateway serves the OpenAI domain challenge and protects MCP", async () => {
  const gateway = await startHostedGateway(JSON.stringify(config), "0");
  const url = gateway.url.replace("0.0.0.0", "127.0.0.1");
  try {
    const health = await httpRequest(url + "/healthz", {
      headers: { host: "bridge.example" },
    });
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), {
      status: "ok",
      version: VERSION,
      capabilities: { github: false, githubReady: false },
      githubReadiness: { state: "disabled" },
    });
    const challenge = await httpRequest(
      url + "/.well-known/openai-apps-challenge",
      { headers: { host: "bridge.example" } },
    );
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body, "openai-test-challenge");
    assert.match(challenge.headers.get("content-type"), /^text\/plain/);
    assert.equal(challenge.headers.get("cache-control"), "no-store");

    const deniedDiscovery = await httpRequest(url + "/mcp", {
      method: "POST",
      headers: {
        host: "bridge.example",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "oauth-probe", version: "1.0.0" },
        },
      }),
    });
    assert.equal(deniedDiscovery.status, 200);

    const denied = await httpRequest(url + "/mcp", {
      method: "POST",
      headers: {
        host: "bridge.example",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_devices", arguments: {} },
      }),
    });
    assert.equal(denied.status, 401);
    assert.deepEqual(JSON.parse(denied.body), { error: "UNAUTHORIZED" });
    assert.match(denied.headers.get("www-authenticate"), /resource_metadata/);
    assert.match(denied.headers.get("www-authenticate"), /codebridge:read/);
    const badHost = await fetch(url + "/healthz");
    assert.equal(badHost.status, 403);
  } finally {
    await gateway.close();
  }
});

function httpRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const { body, ...requestOptions } = options;
    const request = http.request(url, requestOptions, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode,
          headers: { get: (key) => response.headers[key] },
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    request.on("error", reject);
    request.end(body);
  });
}

test("CineCore private opt-in adds only the exact repository and keeps existing grants", () => {
  const secured = {
    ...config,
    github: {
      apiBase: "https://existing-github-proxy.example/",
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-cloudos"],
      cacheSeconds: 30,
    },
  };
  const raw = JSON.stringify(secured);
  const before = hostedConfig(raw, "10000", {});
  const after = hostedConfig(raw, "10000", {
    CODEBRIDGE_ENABLE_CINECORE_REPOSITORY: "true",
  });
  assert.deepEqual(before.github.repositories, secured.github.repositories);
  assert.deepEqual(after.github.repositories, [
    ...secured.github.repositories,
    "kmjtechno/kmj-cinecore",
  ]);
  assert.equal(after.github.tokenEnv, before.github.tokenEnv);
  assert.equal(after.github.apiBase, before.github.apiBase);
  assert.deepEqual(after.users, before.users);
  assert.deepEqual(after.agents, before.agents);
  const alreadyGranted = {
    ...secured,
    github: {
      ...secured.github,
      repositories: [...secured.github.repositories, "kmjtechno/kmj-cinecore"],
    },
  };
  assert.deepEqual(
    hostedConfig(JSON.stringify(alreadyGranted), "10000", {
      CODEBRIDGE_ENABLE_CINECORE_REPOSITORY: "true",
    }).github.repositories,
    alreadyGranted.github.repositories,
  );
});

test("CineCore private opt-in fails closed for missing, public or invalid GitHub scope", () => {
  const raw = JSON.stringify(config);
  const optIn = { CODEBRIDGE_ENABLE_CINECORE_REPOSITORY: "true" };
  assert.throws(
    () => hostedConfig(raw, "10000", optIn),
    /HOSTED_CONFIG_INVALID/,
  );
  assert.throws(
    () =>
      hostedConfig(raw, "10000", {
        ...optIn,
        CODEBRIDGE_GITHUB_PUBLIC_READ_ONLY: "true",
        CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      }),
    /HOSTED_CONFIG_INVALID/,
  );
  for (const invalid of ["TRUE", "1", "", "True"]) {
    assert.throws(
      () =>
        hostedConfig(raw, "10000", {
          CODEBRIDGE_ENABLE_CINECORE_REPOSITORY: invalid,
        }),
      /HOSTED_CONFIG_INVALID/,
    );
  }
  assert.deepEqual(
    hostedConfig(raw, "10000", {
      CODEBRIDGE_GITHUB_API_BASE: "https://github-proxy.example/",
      CODEBRIDGE_GITHUB_PROXY_TOKEN: "x".repeat(48),
      CODEBRIDGE_GITHUB_REPOSITORIES: "kmjtechno/kmj-codebridge",
      ...optIn,
    }).github.repositories,
    ["kmjtechno/kmj-codebridge", "kmjtechno/kmj-cinecore"],
  );
});

test("CineCore opt-in composes safely with the existing project grants", () => {
  const secured = {
    ...config,
    github: {
      tokenEnv: "KMJ_GITHUB_PRIVATE_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge"],
    },
  };
  const after = hostedConfig(JSON.stringify(secured), "10000", {
    CODEBRIDGE_ENABLE_CLOUDOS_REPOSITORY: "true",
    CODEBRIDGE_ENABLE_CALIBRATION_STUDIO_REPOSITORY: "true",
    CODEBRIDGE_ENABLE_OMNIDESK_REPOSITORY: "true",
    CODEBRIDGE_ENABLE_CINECORE_REPOSITORY: "true",
  });
  assert.deepEqual(after.github.repositories, [
    "kmjtechno/kmj-codebridge",
    "kmjtechno/kmj-cloudos",
    "kmjtechno/KMJ-Calibration-Studio",
    "kmjtechno/kmj-cinecore",
    "kmjtechno/kmj-omnidesk",
  ]);
});
