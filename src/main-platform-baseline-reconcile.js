export const EXPECTED_READBACK_SCHEMA =
  "kmj.elite.release-receipt-readback.v1";

export const DEFAULT_READBACK_DIR = "/opt/kmj-main-platform-receipt-readback";

export const REQUIRED_RECEIPT_KEYS = Object.freeze([
  "staging-origin",
  "public-qa",
  "backup-witness",
  "disposable-restore",
  "rollback-rehearsal",
  "migration-storage",
]);

export const RECONCILE_ACTIONS = Object.freeze({
  REPIN_PREDECESSOR_BASELINE: "REPIN_PREDECESSOR_BASELINE",
  PROVISION_READBACK_DIR: "PROVISION_READBACK_DIR",
  REFRESH_PUBLIC_RECEIPTS: "REFRESH_PUBLIC_RECEIPTS",
  REFRESH_RECOVERY_RECEIPTS: "REFRESH_RECOVERY_RECEIPTS",
  VERIFY_ADMISSION_READY: "VERIFY_ADMISSION_READY",
});

const TRUSTED_RECEIPT_STATES = new Set(["VALID", "VERIFIED", "FRESH"]);

function trimOrNull(val) {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

export function analyzeMainPlatformReadback(snapshot, options = {}) {
  if (!snapshot || typeof snapshot !== "object") {
    throw new TypeError("Readback snapshot must be a non-null object.");
  }
  if (snapshot.schema !== EXPECTED_READBACK_SCHEMA) {
    throw new Error(
      `Unsupported readback schema: ${String(snapshot.schema ?? "missing")}`,
    );
  }

  const liveRelease = trimOrNull(snapshot.liveRelease);
  const expectedCurrentRelease = trimOrNull(snapshot.expectedCurrentRelease);
  const approvedSha = trimOrNull(snapshot.approvedSha);
  const approvalStatus = trimOrNull(snapshot.approvalStatus) ?? "UNKNOWN";

  const baselineDrift = Boolean(
    liveRelease &&
      expectedCurrentRelease &&
      liveRelease !== expectedCurrentRelease,
  );

  const alreadyLiveWithDrift =
    approvalStatus === "APPROVED_RELEASE_ALREADY_LIVE" && baselineDrift;

  const receiptMap =
    snapshot.receipts && typeof snapshot.receipts === "object"
      ? snapshot.receipts
      : {};

  const missingReceipts = [];
  for (const key of REQUIRED_RECEIPT_KEYS) {
    const entry = receiptMap[key];
    const rawStatus = trimOrNull(entry?.status);
    const status = rawStatus ? rawStatus.toUpperCase() : "MISSING_OR_UNTRUSTED";
    if (!TRUSTED_RECEIPT_STATES.has(status)) {
      missingReceipts.push(key);
    }
  }

  const lastError = trimOrNull(options.lastRefreshError) ?? "";
  const readbackDirMissing =
    options.readbackDirMissing === true ||
    (lastError.includes("FileNotFoundError") &&
      lastError.includes(DEFAULT_READBACK_DIR));

  const publicRefreshFailed =
    options.publicRefreshActiveState === "failed" ||
    options.receiptRefreshVerified === false;

  const actions = [];

  if (baselineDrift) {
    actions.push({
      action: RECONCILE_ACTIONS.REPIN_PREDECESSOR_BASELINE,
      summary:
        `Re-pin expectedCurrentRelease from ${expectedCurrentRelease} ` +
        `to live release ${liveRelease}.`,
      requiresOwnerApproval: true,
    });
  }

  if (readbackDirMissing) {
    actions.push({
      action: RECONCILE_ACTIONS.PROVISION_READBACK_DIR,
      summary:
        `Provision root-owned 0750 directory ${DEFAULT_READBACK_DIR} ` +
        "on KMJ-elite.",
      requiresOwnerApproval: true,
    });
  }

  const needsPublicRefresh =
    publicRefreshFailed ||
    missingReceipts.includes("staging-origin") ||
    missingReceipts.includes("public-qa");

  if (needsPublicRefresh) {
    actions.push({
      action: RECONCILE_ACTIONS.REFRESH_PUBLIC_RECEIPTS,
      summary:
        "Run attested public receipt refresh unit for staging-origin and " +
        "public-qa receipts.",
      requiresOwnerApproval: true,
    });
  }

  const recoveryKeys = [
    "backup-witness",
    "disposable-restore",
    "rollback-rehearsal",
    "migration-storage",
  ];
  const needsRecoveryRefresh = recoveryKeys.some((k) =>
    missingReceipts.includes(k),
  );

  if (needsRecoveryRefresh) {
    actions.push({
      action: RECONCILE_ACTIONS.REFRESH_RECOVERY_RECEIPTS,
      summary:
        "Run attested recovery receipt refresh unit to verify backup, " +
        "restore, rollback, and migration receipts.",
      requiresOwnerApproval: true,
    });
  }

  const readyForActivation =
    snapshot.activationAuthorized === true &&
    !baselineDrift &&
    !readbackDirMissing &&
    !publicRefreshFailed &&
    missingReceipts.length === 0;

  if (!readyForActivation) {
    actions.push({
      action: RECONCILE_ACTIONS.VERIFY_ADMISSION_READY,
      summary:
        "Re-read kmj.elite.release-receipt-readback.v1 and verify all 6 " +
        "receipts are FRESH before activation.",
      requiresOwnerApproval: false,
    });
  }

  return Object.freeze({
    schema: "kmj.codebridge.main-platform-reconcile-plan.v1",
    readyForActivation,
    securityBypass: false,
    approvalStatus,
    approvedSha,
    liveRelease,
    expectedCurrentRelease,
    baselineDrift,
    alreadyLiveWithDrift,
    readbackDirMissing,
    publicRefreshFailed,
    missingReceipts: Object.freeze(missingReceipts),
    actions: Object.freeze(actions),
  });
}
