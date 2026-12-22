import { z } from "zod";
import { validApprovedScriptPath } from "./windows-powershell-profile.js";
import { COMMAND_PRESET_IDS, expandCommandPresets } from "./command-presets.js";
import { modelRegistrySchema } from "./model-registry-schema.js";
import { releaseIntentIngressSchema } from "./universal-release-ingress.js";
import {
  nativeDevicePilotConfigApproved,
  nativeDevicePilotEnrollmentMatches,
} from "./native-modelfabric-device-pilot-worker.js";
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const permission = z.enum(["read", "write", "execute"]);
const httpsUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !/["\\\s]/.test(value)
    );
  }, "Requires a canonical HTTPS URL");
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
// Operator-supplied, publicly reachable icon URL for the standard MCP
// `Implementation.icons` field (spec 2025-11-25 / SEP-973). Optional and
// never defaulted or guessed: the gateway advertises no icon at all unless
// a real public HTTPS URL is configured here. See docs/CLIENTS.md
// "Connector and plugin icon behavior" for why this exists and what it
// does and does not fix.
const iconUrl = httpsUrl
  .refine(
    (value) => !LOOPBACK_HOSTS.has(new URL(value).hostname),
    "iconUrl must be a public HTTPS URL, not a loopback/local address",
  )
  .optional();
export const gatewaySchema = z
  .object({
    oauth: z
      .object({
        issuer: httpsUrl,
        resource: httpsUrl.refine(
          (value) => new URL(value).pathname === "/mcp",
        ),
        jwks: z
          .object({
            keys: z
              .array(
                z
                  .object({ kty: z.enum(["RSA", "EC", "OKP"]) })
                  .passthrough()
                  .refine(
                    (key) =>
                      !["d", "p", "q", "dp", "dq", "qi", "oth", "k"].some(
                        (name) => name in key,
                      ),
                    "Public keys only",
                  ),
              )
              .min(1)
              .max(20),
          })
          .optional(),
        jwksUri: httpsUrl.optional(),
        // Which scopes the sign-in challenge asks for when a caller has no
        // valid token. "requested-tool" (default) asks only for the scope of
        // the tool being called and relies on the client to step up later.
        // "all" asks for every CodeBridge scope at first sign-in, for clients
        // that never act on a later step-up challenge and would otherwise be
        // stuck read-only. The authorization server and the account's own
        // permissions still decide what is granted.
        signInScopes: z.enum(["requested-tool", "all"]).optional(),
      })
      .superRefine((oauth, ctx) => {
        if (Boolean(oauth.jwks) === Boolean(oauth.jwksUri)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Configure exactly one of jwks or jwksUri",
          });
        }
        if (
          oauth.jwksUri &&
          new URL(oauth.jwksUri).origin !== new URL(oauth.issuer).origin
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Remote JWKS must share the OAuth issuer origin",
          });
        }
      })
      .optional(),
    agentIntrospection: z
      .object({
        endpoint: httpsUrl,
        cacheSeconds: z.number().int().min(5).max(300).default(60),
      })
      .optional(),
    // Explicit, single-tenant, default-off receipt pilot.
    hostedMeteringPilot: z
      .object({
        endpoint: httpsUrl,
        tenant: id,
        tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
      })
      .strict()
      .optional(),
    // Explicit owner enrollment; absent by default. Records requests only.
    releaseIntentIngress: releaseIntentIngressSchema.optional(),
    // Dedicated same-host dashboard reader; never an MCP or agent token.
    dashboardPresence: z
      .object({
        tokenHash: digest,
      })
      .strict()
      .optional(),
    userIntrospection: z
      .object({
        endpoint: httpsUrl,
        cacheSeconds: z.number().int().min(5).max(300).default(30),
      })
      .optional(),
    github: z
      .object({
        apiBase: httpsUrl.default("https://api.github.com/"),
        tokenEnv: z
          .string()
          .regex(/^[A-Z][A-Z0-9_]{2,63}$/)
          .optional(),
        publicReadOnly: z.boolean().optional(),
        repositories: z
          .array(z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/))
          .min(1)
          .max(100),
        cacheSeconds: z.number().int().min(5).max(300).default(30),
        circleci: z
          .object({
            tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
            repositories: z
              .array(z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/))
              .min(1)
              .max(25),
            outputHosts: z
              .array(z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/))
              .min(1)
              .max(15),
          })
          .strict()
          .optional(),
      })
      .superRefine((github, ctx) => {
        if (!github.publicReadOnly && !github.tokenEnv) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              "GitHub tokenEnv is required unless publicReadOnly is enabled",
          });
        }
        if (
          github.publicReadOnly &&
          new URL(github.apiBase).href !== "https://api.github.com/"
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Public read-only GitHub mode must use api.github.com",
          });
        }
      })
      .optional(),
    host: z.string().default("127.0.0.1"),
    port: z.number().int().min(0).max(65535).default(8787),
    deviceTimeoutMs: z.number().int().min(100).max(120000).default(15000),
    pollWaitMs: z.number().int().min(25).max(120000).default(45000),
    allowedHosts: z.array(z.string()).default([]),
    allowedOrigins: z.array(z.string().url()).default([]),
    openaiAppsChallenge: z
      .string()
      .regex(/^[A-Za-z0-9._~-]{1,512}$/)
      .optional(),
    iconUrl,
    users: z
      .array(
        z.object({
          id,
          tenant: id,
          tokenHash: digest.optional(),
          subject: z.string().min(1).max(256).optional(),
          devices: z.record(z.array(id)).default({}),
          permissions: z.array(permission),
        }),
      )
      .default([]),
    agents: z
      .array(z.object({ id, tenant: id, tokenHash: digest }))
      .default([]),
  })
  .superRefine((config, ctx) => {
    if (!config.oauth && config.users.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one user is required without OAuth",
      });
    }
    if (
      !config.oauth &&
      !config.agentIntrospection &&
      config.agents.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "At least one agent or agent introspection endpoint is required",
      });
    }
    if (
      config.dashboardPresence &&
      [...config.users, ...config.agents].some(
        (entry) => entry.tokenHash === config.dashboardPresence.tokenHash,
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Dashboard presence credential must be independent",
      });
    }
    if (
      config.releaseIntentIngress &&
      (!config.oauth ||
        (!config.userIntrospection && config.users.length !== 0) ||
        !config.github ||
        new URL(config.github.apiBase).href !== "https://api.github.com/")
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Release intent ingress requires OAuth, introspection and GitHub",
      });
    }
    const names = new Set();
    const subjects = new Set();
    for (const user of config.users) {
      if (
        names.has(user.id) ||
        (config.oauth
          ? !user.subject || subjects.has(user.subject)
          : !user.tokenHash)
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Invalid or duplicate user identity",
        });
      names.add(user.id);
      subjects.add(user.subject);
    }
  })
  .transform((config) => {
    if (
      !config.userIntrospection &&
      config.oauth &&
      config.users.length === 0
    ) {
      config.userIntrospection = {
        endpoint: new URL(
          "/api/codebridge/v1/user-access/introspect",
          config.oauth.issuer,
        ).href,
        cacheSeconds: 30,
      };
    }
    if (!config.agentIntrospection && config.oauth) {
      config.agentIntrospection = {
        endpoint: new URL(
          "/api/codebridge/v1/device-credentials/introspect",
          config.oauth.issuer,
        ).href,
        cacheSeconds: 60,
      };
    }
    return config;
  });
export const agentSchema = z.object({
  gateway: z.string().url(),
  // Existing owner-enrolled inline tokens remain backward compatible.
  // New dedicated service identities can use a separate private file.
  token: z.string().min(32).optional(),
  gatewayTokenFile: z.string().min(3).max(4096).optional(),
  hostedReceiptKeyFile: z.string().min(3).max(4096).optional(),
  id,
  tenant: id,
  stateDir: z.string(),
  // Optional short absolute directory for isolated worktree lanes (Windows
  // MAX_PATH). Owner-set only; defaults to stateDir/isolated-worktrees.
  laneBaseDir: z.string().min(3).max(120).optional(),
  // Owner-enrolled ELITE dev agent only. Does not increase execution slots.
  eliteDevExtraWorktrees: z.boolean().optional(),
  // Dedicated ELITE Main Platform QA; no increase in execution slots.
  eliteMainPlatformExtraWorktrees: z.boolean().optional(),
  // Explicit device-owner opt-in. Admission only; not a hard OS resource cap.
  localResourceMode: z.enum(["eco", "balanced", "dedicated"]).optional(),
  // Explicit owner/operator approval. Disabled by default and SHA-pinned.
  browserAgentic: z
    .object({
      enabled: z.boolean().default(false),
      entrySha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict()
    .refine((v) => !v.enabled || Boolean(v.entrySha256), {
      message: "Pinned Browsentic entry checksum required for opt-in",
    })
    .optional(),
  // Owner-declared model registry for the read-only model_inventory tool.
  modelRegistry: modelRegistrySchema.optional(),
  // Both Linux paths are exact constants, not caller-supplied IPC addresses.
  // Elite CloudOS must use an entirely separate root-owned read-only profile.
  supervisorSocket: z
    .enum([
      "/run/kmj-codebridge/supervisor.sock",
      "/run/kmj-codebridge-cloudos/supervisor.sock",
      "/run/kmj-codebridge-dev/supervisor.sock",
      "/run/kmj-codebridge-mail/supervisor.sock",
      "/run/kmj-codebridge-kristi/supervisor.sock",
    ])
    .optional(),
  // Windows-native supervisor: fixed-prefix named pipe plus the path of the
  // ACL-restricted secret file. Both or neither; never combined with the
  // Linux socket.
  supervisorPipe: z
    .string()
    .regex(/^\\\\\.\\pipe\\kmj-codebridge-supervisor-[a-z0-9-]{1,40}$/)
    .optional(),
  supervisorTokenFile: z.string().min(3).max(260).optional(),
  pollMs: z.number().min(10).max(5000).default(250),
  // Bounded operator-provided durable-archive retention (docs/JOB-ARCHIVAL.md,
  // issue #186). Purely a count cap, never age-based: an idempotency
  // tombstone must never silently expire and risk a requestKey replaying a
  // previously executed write. Default matches DurableJobArchive's own
  // default so an agent that omits this field keeps today's behavior.
  jobArchiveMaxEntries: z.number().int().min(1).max(1000000).default(100000),
  projects: z
    .array(
      z
        .object({
          id,
          root: z.string(),
          writable: z.boolean().default(false),
          gates: z
            .record(
              z.object({
                command: z.string().min(1),
                args: z.array(z.string()).default([]),
                timeoutMs: z.number().int().min(10).max(300000).default(30000),
                // Default-deny: opt in only a reviewed, non-destructive test gate.
                // This is not the generic execute permission for project gates.
                autopilotCodingSafe: z.boolean().default(false),
                // Separate owner-attested, non-modifying QA gate for reuse of
                // an already occupied isolated worktree. Never inherited
                // from autopilotCodingSafe or ordinary execute permission.
                autopilotExistingLaneSafe: z.boolean().default(false),
              }),
            )
            .default({}),
          autopilotLocalWorker: z
            .object({
              enabled: z.boolean().default(false),
              model: z.string().regex(/^[A-Za-z0-9._:/-]{1,96}$/),
              maxTokens: z.number().int().min(32).max(512).default(256),
              timeoutSeconds: z.number().int().min(5).max(90).default(45),
            })
            .strict()
            .optional(),
          autopilotCodingWorker: z
            .object({
              enabled: z.boolean().default(false),
              // Explicit administrator consent is mandatory before local source
              // files can be sent to the already-running loopback model.
              localProcessingApproved: z.boolean().default(false),
              inferenceRoute: z
                .enum([
                  "local-only",
                  "verified-free-cloud-only",
                  "native-verified-free-cloud-only",
                ])
                .default("local-only"),
              // Separate owner consent for local proxy contact and transfer
              // of scoped repository source to remote cloud models.
              cloudProxyApproved: z.boolean().default(false),
              nativeModelFabricApproved: z.boolean().default(false),
              nativeTokenEnv: z
                .string()
                .regex(
                  /^CODEBRIDGE_KMJ_MODELFABRIC_TOKEN(?:_[A-Z0-9_]{1,40})?$/,
                )
                .optional(),
              nativeDevicePilot: z
                .object({
                  recipe: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
                  head: z.string().regex(/^[a-f0-9]{40}$/),
                  bodySha256: digest,
                  scopeDigest: digest,
                })
                .strict()
                .optional(),
              cloudSourceTransferApproved: z.boolean().default(false),
              model: z.string().regex(/^[A-Za-z0-9._:/-]{1,96}$/),
              maxTokens: z.number().int().min(64).max(4096).default(384),
              timeoutSeconds: z.number().int().min(5).max(90).default(45),
              recipes: z
                .record(
                  z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
                  z
                    .object({
                      verifyGate: id,
                      approvedSourceHead: z
                        .string()
                        .length(40)
                        .regex(/^[a-f0-9]{40}$/)
                        .optional(),
                      paths: z
                        .array(
                          z
                            .string()
                            .regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/)
                            .refine(
                              (value) =>
                                !value.startsWith("/") &&
                                !value.includes("\\") &&
                                !value
                                  .split("/")
                                  .some(
                                    (part) => part === "." || part === "..",
                                  ),
                              "Safe relative edit path required",
                            ),
                        )
                        .min(1)
                        .max(20),
                      contextPaths: z
                        .array(
                          z
                            .string()
                            .regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/)
                            .refine(
                              (value) =>
                                !value.startsWith("/") &&
                                !value.includes("\\") &&
                                !value
                                  .split("/")
                                  .some(
                                    (part) => part === "." || part === "..",
                                  ),
                              "Safe exact relative context file required",
                            ),
                        )
                        .min(1)
                        .max(12),
                    })
                    .strict(),
                )
                .refine(
                  (recipes) =>
                    Object.keys(recipes).length > 0 &&
                    Object.keys(recipes).length <= 8,
                ),
            })
            .strict()
            .superRefine((worker, ctx) => {
              if (
                worker.nativeDevicePilot !== undefined &&
                (worker.inferenceRoute !== "native-verified-free-cloud-only" ||
                  !nativeDevicePilotConfigApproved(worker))
              )
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["nativeDevicePilot"],
                  message:
                    "Device pilot requires exactly one pinned recipe, exact body and scope, and no generic token fallback",
                });
              if (
                worker.inferenceRoute !== "native-verified-free-cloud-only" &&
                worker.maxTokens > 512
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["maxTokens"],
                  message: "Non-native coding output limit is 512 tokens",
                });
              }
              if (worker.enabled) {
                if (
                  worker.inferenceRoute === "native-verified-free-cloud-only"
                ) {
                  if (
                    worker.localProcessingApproved ||
                    worker.cloudProxyApproved ||
                    !worker.nativeModelFabricApproved ||
                    !worker.cloudSourceTransferApproved ||
                    worker.model !== "modelfabric-auto" ||
                    (!worker.nativeTokenEnv &&
                      !nativeDevicePilotConfigApproved(worker))
                  ) {
                    ctx.addIssue({
                      code: z.ZodIssueCode.custom,
                      path: ["inferenceRoute"],
                      message:
                        "Native coding requires explicit native and source-transfer grants, one approved credential route, and no legacy/local fallback",
                    });
                  }
                } else if (
                  worker.inferenceRoute === "verified-free-cloud-only"
                ) {
                  if (
                    worker.localProcessingApproved === true ||
                    worker.nativeModelFabricApproved === true ||
                    worker.cloudProxyApproved !== true ||
                    worker.cloudSourceTransferApproved !== true ||
                    !/^auto:[A-Za-z0-9_-]{1,20}$/.test(worker.model)
                  ) {
                    ctx.addIssue({
                      code: z.ZodIssueCode.custom,
                      path: ["inferenceRoute"],
                      message:
                        "Cloud coding needs explicit proxy and source-transfer grants, an approved auto: chain, and no local model consent",
                    });
                  }
                } else if (
                  worker.localProcessingApproved !== true ||
                  worker.nativeModelFabricApproved === true ||
                  worker.cloudProxyApproved === true ||
                  worker.cloudSourceTransferApproved === true
                ) {
                  ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["localProcessingApproved"],
                    message:
                      "Local coding requires local consent with no cloud grants",
                  });
                }
              }
              for (const [name, recipe] of Object.entries(
                worker.recipes ?? {},
              )) {
                const contextPaths = Array.isArray(recipe?.contextPaths)
                  ? recipe.contextPaths
                  : [];
                const editPaths = Array.isArray(recipe?.paths)
                  ? recipe.paths
                  : [];
                if (new Set(contextPaths).size !== contextPaths.length) {
                  ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["recipes", name, "contextPaths"],
                    message: "Context file paths must be unique",
                  });
                }
                for (const file of contextPaths) {
                  const allowed = editPaths.some((entry) =>
                    entry.endsWith("/")
                      ? file.startsWith(entry)
                      : file === entry,
                  );
                  if (!allowed) {
                    ctx.addIssue({
                      code: z.ZodIssueCode.custom,
                      path: ["recipes", name, "contextPaths"],
                      message:
                        "Every context file must be within the edit allowlist",
                    });
                    break;
                  }
                }
              }
            })
            .optional(),
          // Internal owner observation is independent of checkout and repair.
          // Each target is an explicit repository/PR/head/base/workflow pin.
          ownerCiObserve: z
            .object({
              enabled: z.boolean().default(false),
              repository: z
                .string()
                .regex(/^kmjtechno\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/),
              tokenEnv: z
                .string()
                .regex(/^[A-Z][A-Z0-9_]{2,63}$/)
                .optional(),
              publicReadOnly: z.boolean().default(false),
              intervalSeconds: z.number().int().min(600).max(3600).default(900),
              targets: z
                .array(
                  z
                    .object({
                      number: z
                        .number()
                        .int()
                        .positive()
                        .max(Number.MAX_SAFE_INTEGER),
                      branch: z
                        .string()
                        .regex(/^[A-Za-z0-9_-][A-Za-z0-9._/-]{0,159}$/),
                      headSha: z.string().regex(/^[a-f0-9]{40}$/),
                      baseSha: z.string().regex(/^[a-f0-9]{40}$/),
                      workflow: z
                        .string()
                        .min(1)
                        .max(120)
                        .regex(/^[\x20-\x7e]+$/),
                    })
                    .strict(),
                )
                .min(1)
                .max(32),
            })
            .strict()
            .superRefine((watch, ctx) => {
              if (
                Boolean(watch.tokenEnv) === watch.publicReadOnly ||
                new Set(
                  watch.targets.map((t) =>
                    JSON.stringify([t.number, t.workflow]),
                  ),
                ).size !== watch.targets.length ||
                watch.targets.some(
                  (t) => t.branch.includes("..") || t.branch.includes("//"),
                )
              )
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message:
                    "Owner observation requires explicit unique pins and one read credential mode",
                });
            })
            .optional(),
          autopilotCiWatch: z
            .object({
              enabled: z.boolean().default(false),
              repository: z
                .string()
                .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
              branch: z
                .string()
                .regex(
                  /^(?:[A-Za-z0-9._-]{1,64}|integration\/mission-[A-Za-z0-9_-]{1,80})$/,
                ),
              pullRequest: z
                .object({
                  number: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
                  baseSha: z.string().regex(/^[a-f0-9]{40}$/),
                  missionId: z.string().uuid().optional(),
                  policyDigest: z
                    .string()
                    .regex(/^[a-f0-9]{64}$/)
                    .optional(),
                })
                .strict()
                .optional(),
              workflow: z.string().min(1).max(120),
              job: z.string().min(1).max(120),
              recipe: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
              tokenEnv: z
                .string()
                .regex(/^[A-Z][A-Z0-9_]{2,63}$/)
                .optional(),
              publicReadOnly: z.boolean().default(false),
              intervalSeconds: z.number().int().min(600).max(3600).default(900),
            })
            .strict()
            .superRefine((watch, ctx) => {
              if (
                Boolean(watch.pullRequest) !==
                watch.branch.startsWith("integration/mission-")
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message: "Mission branch requires a pinned pull request",
                });
              }
              if (
                watch.pullRequest &&
                (Boolean(watch.pullRequest.missionId) !==
                  Boolean(watch.pullRequest.policyDigest) ||
                  (watch.pullRequest.missionId &&
                    watch.repository !== "kmjtechno/kmj-codebridge"))
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message: "Durable mission CI needs exact mission and policy",
                });
              }
              if (Boolean(watch.tokenEnv) === watch.publicReadOnly) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message:
                    "Choose server token OR explicit public read-only mode",
                });
              }
            })
            .optional(),
          autopilotRepairWorker: z
            .object({
              enabled: z.boolean().default(false),
              recipes: z
                .record(
                  z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
                  z
                    .object({
                      fixGate: id,
                      verifyGate: id,
                      triggerGate: id.optional(),
                      paths: z
                        .array(
                          z
                            .string()
                            .regex(
                              /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/,
                            ),
                        )
                        .min(1)
                        .max(20),
                    })
                    .strict(),
                )
                .refine(
                  (recipes) =>
                    Object.keys(recipes).length > 0 &&
                    Object.keys(recipes).length <= 8,
                ),
            })
            .strict()
            .optional(),
          autopilotGateWorker: z
            .object({
              enabled: z.boolean().default(false),
              gates: z.array(id).min(1).max(16),
              // Explicit opt-in: run approved gate from a pinned clean detached
              // worktree even when Claude/main checkout has uncommitted work.
              isolatedWorktree: z.boolean().default(false),
              // Admin-owned allowlist only. Task keys contain lane IDs, never
              // arbitrary paths or refs. This does not increase lane capacity.
              existingLaneReuse: z
                .object({
                  laneIds: z.array(id).min(1).max(8),
                  gates: z.array(id).min(1).max(8),
                })
                .strict()
                .optional(),
            })
            .strict()
            .refine(
              (value) => !value.existingLaneReuse || value.isolatedWorktree,
              { message: "Existing lane reuse requires isolatedWorktree" },
            )
            .optional(),
          // Explicit opt-in consumer for Main Platform workspace tool requests.
          // Disabled by default; the server can never add tools, gates or paths.
          workspaceJobs: z
            .object({
              enabled: z.boolean().default(false),
              tools: z
                .array(
                  z.enum(["git_status", "inspect_project", "quality_gate"]),
                )
                .min(1)
                .max(3),
              gates: z.array(id).max(8).default([]),
              requireCleanCheckout: z.boolean().default(true),
            })
            .strict()
            .refine(
              (value) =>
                !value.tools.includes("quality_gate") || value.gates.length > 0,
              { message: "quality_gate requires at least one listed gate" },
            )
            .optional(),
          commandPresets: z
            .array(z.enum(COMMAND_PRESET_IDS))
            .max(COMMAND_PRESET_IDS.length)
            .default([]),
          commands: z
            .record(
              z.object({
                category: z.enum(["inspect", "build", "write", "network"]),
                description: z.string().max(160).default(""),
                // Optional owner-selected isolation for custom native IDE tasks.
                requireIsolatedLane: z.boolean().optional(),
                command: z
                  .string()
                  .min(1)
                  .max(260)
                  .refine((value) => !/[\x00-\x1f]/.test(value)),
                variants: z
                  .record(
                    z.object({
                      args: z
                        .array(
                          z
                            .string()
                            .max(512)
                            .refine((value) => !/[\x00-\x1f]/.test(value)),
                        )
                        .max(32)
                        .default([]),
                      timeoutMs: z
                        .number()
                        .int()
                        .min(10)
                        .max(300000)
                        .default(30000),
                      // Admin-pinned local Windows script, not a chat-provided
                      // shell string. Revalidated before the queued job starts.
                      powershellScript: z
                        .object({
                          path: z
                            .string()
                            .min(5)
                            .max(240)
                            .refine(validApprovedScriptPath),
                          sha256: digest,
                        })
                        .strict()
                        .optional(),
                      // Optional, admin-declared output files hashed after a
                      // SUCCEEDED job (SHA-256 receipt, see
                      // docs/ARTIFACT-RECEIPTS.md). Relative names only; the
                      // receipt module re-validates and refuses symlinks.
                      artifacts: z
                        .object({
                          include: z
                            .array(
                              z
                                .string()
                                .min(1)
                                .max(260)
                                .refine((value) => !/[\x00-\x1f]/.test(value)),
                            )
                            .min(1)
                            .max(64),
                        })
                        .strict()
                        .optional(),
                    }),
                  )
                  .refine((variants) => Object.keys(variants).length > 0),
              }),
            )
            .default({}),
        })
        .superRefine((project, ctx) => {
          if (project.workspaceJobs?.enabled) {
            for (const gate of project.workspaceJobs.gates) {
              if (!project.gates?.[gate])
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["workspaceJobs", "gates"],
                  message: "Workspace job gate is not a configured gate",
                });
            }
            if (
              project.workspaceJobs.tools.includes("quality_gate") &&
              !project.writable
            )
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["workspaceJobs", "tools"],
                message:
                  "quality_gate requires a writable (execute-permitted) project",
              });
          }
          for (const profile of Object.values(project.commands ?? {})) {
            const usesApprovedPowerShell = Object.values(
              profile.variants ?? {},
            ).some((variant) => variant.powershellScript !== undefined);
            if (
              usesApprovedPowerShell &&
              (profile.command !== "pwsh.exe" ||
                !["build", "write"].includes(profile.category))
            )
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message:
                  "PowerShell script profiles require an approved, bounded Windows build/write command",
              });
          }
          if (
            project.autopilotCiWatch?.enabled &&
            (!project.writable ||
              !project.autopilotRepairWorker?.enabled ||
              !Object.hasOwn(
                project.autopilotRepairWorker.recipes,
                project.autopilotCiWatch.recipe,
              ))
          )
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message:
                "CI watch needs a writable project and enabled repair recipe",
            });
          if (project.autopilotGateWorker?.existingLaneReuse) {
            for (const gateId of project.autopilotGateWorker.existingLaneReuse
              .gates) {
              if (
                !Object.hasOwn(project.gates, gateId) ||
                project.gates[gateId]?.autopilotExistingLaneSafe !== true ||
                !project.autopilotGateWorker.gates.includes(gateId)
              )
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["autopilotGateWorker", "existingLaneReuse", "gates"],
                  message:
                    "Existing-lane reuse requires a separately approved non-modifying gate in the worker allowlist",
                });
            }
          }
          if (project.autopilotCodingWorker?.enabled) {
            if (!project.writable) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["autopilotCodingWorker", "enabled"],
                message:
                  "Local-first coding requires a writable isolated project",
              });
            }
            for (const [name, recipe] of Object.entries(
              project.autopilotCodingWorker.recipes ?? {},
            )) {
              if (
                !recipe ||
                typeof recipe !== "object" ||
                typeof recipe.verifyGate !== "string" ||
                !Object.hasOwn(project.gates, recipe.verifyGate) ||
                project.gates[recipe.verifyGate]?.autopilotCodingSafe !== true
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: [
                    "autopilotCodingWorker",
                    "recipes",
                    name,
                    "verifyGate",
                  ],
                  message:
                    "Coding recipe requires a gate explicitly marked autopilotCodingSafe after non-destructive command review",
                });
              }
            }
          }
        })
        .transform((project) => ({
          ...project,
          commands: expandCommandPresets(
            project.commandPresets,
            project.commands,
          ),
        })),
    )
    .min(1),
  license: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("free") }),
    z.object({
      mode: z.literal("signed"),
      tokenFile: z.string(),
      renewal: z
        .object({
          endpoint: httpsUrl,
          credential: z.string().min(32).max(4096),
          intervalSeconds: z.number().int().min(60).max(86400).default(3600),
        })
        .optional(),
      keys: z.record(z.string()),
      // Opt-in: an authentic lapsed or revoked lease degrades to Free limits
      // (one project, one job) instead of locking the agent out.
      fallbackToFree: z.boolean().default(false),
    }),
  ]),
});
// Runtime-only refinement keeps agentSchema.shape available to existing
// Windows Supervisor field validators and other schema consumers.
export const enrolledAgentSchema = agentSchema.superRefine((agent, ctx) => {
  for (const [index, project] of agent.projects.entries()) {
    if (
      project.autopilotCodingWorker?.nativeDevicePilot !== undefined &&
      !nativeDevicePilotEnrollmentMatches(agent, project)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["projects", index, "autopilotCodingWorker", "nativeDevicePilot"],
        message:
          "Device pilot must bind the exact first-party enrolled identity",
      });
  }
  if (
    agent.eliteDevExtraWorktrees === true &&
    (agent.id !== "kmj-codebridge-elite" ||
      agent.projects.length !== 1 ||
      agent.projects[0].id !== "kmj-codebridge" ||
      agent.projects[0].writable !== true)
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["eliteDevExtraWorktrees"],
      message: "Extra worktrees require the dedicated ELITE development agent",
    });
  if (
    agent.eliteMainPlatformExtraWorktrees === true &&
    (agent.id !== "kmj-elite-main-platform" ||
      agent.projects.length !== 1 ||
      agent.projects[0].id !== "kmj-main-platform" ||
      agent.projects[0].writable !== true)
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["eliteMainPlatformExtraWorktrees"],
      message:
        "Extra worktrees require the dedicated ELITE Main Platform agent",
    });
  if (Boolean(agent.token) === Boolean(agent.gatewayTokenFile))
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Exactly one gateway credential source is required",
    });
});
export const identifier = id;
