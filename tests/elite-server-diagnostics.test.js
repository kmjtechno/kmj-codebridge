import test from "node:test";
import assert from "node:assert/strict";
import {
  collectEliteServerDiagnostics,
  ELITE_CORE_DIAGNOSTIC_UNITS,
  parseGetfaclWwwDataReadable,
} from "../src/elite-server-diagnostics.js";

function makeMockFs({
  currentTarget = "/home/kmjprod/releases/platform-41e8f09cdb33",
  storageIsLink = true,
  storageTarget = "/home/kmjprod/shared/storage",
  envMode = 0o100600,
  envExists = true,
  testBinTarget = "/usr/bin/gnutest",
} = {}) {
  return {
    realpathSync(p) {
      if (p === "/home/kmjprod/current") return currentTarget;
      if (p.endsWith("/apps/platform/storage")) return storageTarget;
      if (p === "/usr/bin/test") return testBinTarget;
      throw new Error("ENOENT");
    },
    lstatSync(p) {
      if (p.endsWith("/apps/platform/storage")) {
        return { isSymbolicLink: () => storageIsLink };
      }
      if (p.endsWith("/apps/platform/.env")) {
        if (!envExists) throw new Error("ENOENT");
        return { isFile: () => true, mode: envMode };
      }
      throw new Error("ENOENT");
    },
  };
}

function makeMockRun({
  failedOutput = "",
  publicReadable = true,
  envReadable = false,
} = {}) {
  const calls = [];
  const run = (exe, args) => {
    calls.push({ exe, args });
    if (exe === "/usr/bin/systemctl" && args[0] === "list-units") {
      return failedOutput;
    }
    if (exe === "/usr/bin/systemctl" && args[0] === "show") {
      assert.ok(Object.values(ELITE_CORE_DIAGNOSTIC_UNITS).includes(args[1]));
      return [
        "LoadState=loaded",
        "ActiveState=active",
        "SubState=running",
        "Result=success",
        "ExecMainStatus=0",
      ].join("\n");
    }
    if (exe === "/usr/bin/getfacl") {
      assert.equal(args[0], "-p");
      assert.equal(args[1], "--");
      const target = args.at(-1);
      if (target.endsWith("/public/index.php")) {
        return [
          `# file: ${target}`,
          "# owner: kmjprod",
          "# group: kmjprod",
          "user::rw-",
          publicReadable ? "user:www-data:r--" : "user:www-data:---",
          "group::---",
          "mask::r--",
          "other::---",
        ].join("\n");
      }
      if (target.endsWith("/.env")) {
        return [
          `# file: ${target}`,
          "# owner: kmjprod",
          "# group: kmjprod",
          "user::rw-",
          "group::---",
          envReadable ? "other::r--" : "other::---",
        ].join("\n");
      }
    }
    throw new Error(`Unexpected command: ${exe} ${args.join(" ")}`);
  };
  return { run, calls };
}

test("healthy KMJ-elite server diagnostic snapshot is read-only, secret-free, and ready", () => {
  const { run } = makeMockRun();
  const report = collectEliteServerDiagnostics({ run, fsApi: makeMockFs() });
  assert.equal(report.schema, "KMJ_ELITE_SERVER_DIAGNOSTICS_V1");
  assert.equal(report.mode, "READ_ONLY");
  assert.equal(report.secretFree, true);
  assert.equal(report.productionReleaseApprovedByThisCheck, false);
  assert.equal(ELITE_CORE_DIAGNOSTIC_UNITS.kristi, "kmj-kristi-jarvis.service");
  assert.equal(report.failedUnits.inspected, true);
  assert.equal(report.failedUnits.failedUnitsCount, 0);
  assert.deepEqual(report.failedUnits.failedUnits, []);
  assert.equal(report.coreServices.nginx.activeState, "active");
  assert.equal(report.coreServices.freeLlmApi.activeState, "active");
  assert.equal(
    report.productionContinuity.currentRelease,
    "platform-41e8f09cdb33",
  );
  assert.equal(report.productionContinuity.storageIsSharedSymlink, true);
  assert.equal(report.productionContinuity.envPresent, true);
  assert.equal(report.productionContinuity.envModeSafe, true);
  assert.equal(report.productionContinuity.publicIndexReadableByWwwData, true);
  assert.equal(report.productionContinuity.envBlockedForWwwData, true);
  assert.equal(report.productionContinuity.posixTestUsesGnu, true);
  assert.equal(report.productionContinuity.ready, true);
  assert.deepEqual(report.productionContinuity.blockers, []);
  assert.doesNotMatch(
    JSON.stringify(report),
    /\/etc\/|\/root\/|privateKey|PASSWORD|token/i,
  );
});

test("detects failed units, unsafe .env exposure, and missing shared storage symlink", () => {
  const { run } = makeMockRun({
    failedOutput:
      "kmj-freellmapi.service loaded failed failed KMJ FreeLLMAPI\n" +
      "../evil/path loaded failed failed ignored\n",
    publicReadable: false,
    envReadable: true,
  });
  const report = collectEliteServerDiagnostics({
    run,
    fsApi: makeMockFs({
      storageIsLink: false,
      envMode: 0o100644,
      testBinTarget: "/usr/bin/uutils",
    }),
  });
  assert.equal(report.failedUnits.failedUnitsCount, 1);
  assert.deepEqual(report.failedUnits.failedUnits, ["kmj-freellmapi.service"]);
  assert.equal(report.productionContinuity.ready, false);
  assert.equal(report.productionContinuity.posixTestUsesGnu, false);
  assert.deepEqual(report.productionContinuity.blockers, [
    "CONTINUITY_STORAGE_NOT_SHARED",
    "CONTINUITY_ENV_UNSAFE_MODE",
    "CONTINUITY_PUBLIC_INDEX_UNREADABLE",
    "CONTINUITY_ENV_EXPOSED_TO_WWW_DATA",
  ]);
});

test("parseGetfaclWwwDataReadable respects mask and effective permissions", () => {
  const maskedOut = [
    "# owner: kmjprod",
    "user::rw-",
    "user:www-data:r-- #effective:---",
    "mask::---",
    "other::---",
  ].join("\n");
  assert.equal(parseGetfaclWwwDataReadable(maskedOut), false);

  const maskBlocksWithoutComment = [
    "# owner: kmjprod",
    "user::rw-",
    "user:www-data:r--",
    "mask::---",
    "other::---",
  ].join("\n");
  assert.equal(parseGetfaclWwwDataReadable(maskBlocksWithoutComment), false);
  assert.equal(parseGetfaclWwwDataReadable(""), null);
});
