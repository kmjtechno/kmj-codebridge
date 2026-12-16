import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  createWindowsSupervisorConfigSchema,
  createWindowsSupervisorHandler,
  startWindowsSupervisor,
  runBounded,
  verifyTokenFileAcl,
} from "./windows-supervisor.js";
import { createP520IdentityObserver } from "./windows-p520-identity-observer.js";
import { createWindowsAgentIdentityObserver } from "./windows-agent-identity-observer.js";

// Entry used by `node src/cli.js windows-supervisor <config.json>`. It refuses
// to run anywhere but Windows, refuses a token file whose ACL is broad, and
// never prints configuration or secret values.
export async function runWindowsSupervisorCli(configFile, deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") fail("SUPERVISOR_UNSUPPORTED");
  const schema = createWindowsSupervisorConfigSchema(path.win32);
  const configurationBytes = fs.readFileSync(configFile);
  const config = schema.parse(JSON.parse(configurationBytes.toString("utf8")));
  const configSha256 = createHash("sha256")
    .update(configurationBytes)
    .digest("hex");
  const acl = await verifyTokenFileAcl(config.tokenFile, deps.acl);
  if (!acl.ok) fail("SUPERVISOR_TOKEN_ACL_UNSAFE");
  const token = fs.readFileSync(config.tokenFile, "utf8").trim();
  const observeP520Identity = createP520IdentityObserver({
    config,
    runner: runBounded,
  });
  const observeWindowsIdentity = observeP520Identity
    ? null
    : createWindowsAgentIdentityObserver({
        config,
        configFile,
        configSha256,
        runner: runBounded,
      });
  const handler = createWindowsSupervisorHandler({
    config,
    observeP520Identity,
    observeWindowsIdentity,
    ...deps.handler,
  });
  return await (deps.start ?? startWindowsSupervisor)({
    pipePath: `\\\\.\\pipe\\${config.pipeName}`,
    token,
    handler,
  });
}
