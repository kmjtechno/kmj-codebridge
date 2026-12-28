export const DEFAULT_MODELFABRIC_MODELS_URL =
  "https://kmjtechno.com/api/modelfabric/v1/models";

const ALLOWED_ORIGIN_PREFIX = "https://kmjtechno.com/api/modelfabric/";

export const ADMISSION_REASON_CODES = Object.freeze({
  FREE_ADMISSION_VERIFIED: "FREE_ADMISSION_VERIFIED",
  TOKEN_NOT_CONFIGURED: "TOKEN_NOT_CONFIGURED",
  INVALID_ENDPOINT_ORIGIN: "INVALID_ENDPOINT_ORIGIN",
  HTTP_UNAUTHORIZED: "HTTP_UNAUTHORIZED",
  HTTP_FORBIDDEN: "HTTP_FORBIDDEN",
  HTTP_NOT_FOUND: "HTTP_NOT_FOUND",
  HTTP_UPSTREAM_ERROR: "HTTP_UPSTREAM_ERROR",
  NETWORK_TIMEOUT: "NETWORK_TIMEOUT",
  NETWORK_ERROR: "NETWORK_ERROR",
  INVALID_CATALOG_JSON: "INVALID_CATALOG_JSON",
  NO_VERIFIED_FREE_MODELS: "NO_VERIFIED_FREE_MODELS",
});

function isStrictFreeModel(entry) {
  if (!entry || typeof entry !== "object") {
    return false;
  }
  const id = typeof entry.id === "string" ? entry.id.trim() : "";
  if (!id) {
    return false;
  }
  if (entry.paid === true || entry.available === false) {
    return false;
  }
  if (entry.tier === "free" || entry.free === true || entry.cost === 0) {
    return true;
  }
  return false;
}

function envelopeVerifiedFreeAutoIds(parsed, rawModels) {
  const meta =
    parsed && typeof parsed.modelfabric === "object" && parsed.modelfabric
      ? parsed.modelfabric
      : null;
  if (!meta) {
    return [];
  }
  if (meta.status !== "ROUTE_AVAILABLE") {
    return [];
  }
  if (
    !Number.isInteger(meta.routes) ||
    !Number.isInteger(meta.free_routes) ||
    meta.routes < 1 ||
    meta.free_routes < 1 ||
    meta.free_routes !== meta.routes
  ) {
    return [];
  }
  const hasNativeAuto = rawModels.some(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      entry.id === "modelfabric-auto" &&
      entry.owned_by === "kmj-modelfabric" &&
      entry.paid !== true &&
      entry.available !== false,
  );
  return hasNativeAuto ? ["modelfabric-auto"] : [];
}

export function buildZeroCostFallbackChain(models) {
  if (!Array.isArray(models)) {
    return [];
  }
  const seen = new Set();
  const eligible = [];
  for (const entry of models) {
    if (!isStrictFreeModel(entry)) {
      continue;
    }
    const id = entry.id.trim();
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const priority =
      typeof entry.priority === "number" && Number.isFinite(entry.priority)
        ? entry.priority
        : 100;
    eligible.push({ id, priority });
  }
  eligible.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.id.localeCompare(b.id);
  });
  return eligible.map((item) => item.id);
}

function makeResult(reasonCode, extra = {}) {
  return Object.freeze({
    schema: "kmj.codebridge.modelfabric-admission-diag.v1",
    admitted: reasonCode === ADMISSION_REASON_CODES.FREE_ADMISSION_VERIFIED,
    reasonCode,
    httpStatus: extra.httpStatus ?? null,
    freeModelIds: Object.freeze(extra.freeModelIds ?? []),
    nextAction: extra.nextAction ?? "",
    secretFree: true,
  });
}

export function classifyModelFabricAdmission(input = {}) {
  const endpointUrl =
    typeof input.endpointUrl === "string"
      ? input.endpointUrl.trim()
      : DEFAULT_MODELFABRIC_MODELS_URL;

  if (!endpointUrl.startsWith(ALLOWED_ORIGIN_PREFIX)) {
    return makeResult(ADMISSION_REASON_CODES.INVALID_ENDPOINT_ORIGIN, {
      nextAction:
        "Pin ModelFabric endpoint to https://kmjtechno.com/api/modelfabric/.",
    });
  }

  if (input.tokenPresent === false) {
    return makeResult(ADMISSION_REASON_CODES.TOKEN_NOT_CONFIGURED, {
      nextAction:
        "Provision scoped 54-char ModelFabric token in root-owned env file.",
    });
  }

  if (input.timedOut === true) {
    return makeResult(ADMISSION_REASON_CODES.NETWORK_TIMEOUT, {
      nextAction:
        "Verify outbound HTTPS reachability from host to kmjtechno.com.",
    });
  }

  const statusCode =
    typeof input.statusCode === "number" ? input.statusCode : null;

  if (statusCode === null) {
    return makeResult(ADMISSION_REASON_CODES.NETWORK_ERROR, {
      nextAction:
        "Check DNS, TLS, and firewall egress to kmjtechno.com/api/modelfabric.",
    });
  }

  if (statusCode === 401) {
    return makeResult(ADMISSION_REASON_CODES.HTTP_UNAUTHORIZED, {
      httpStatus: 401,
      nextAction: "Rotate or re-issue the scoped ModelFabric admission token.",
    });
  }

  if (statusCode === 403) {
    return makeResult(ADMISSION_REASON_CODES.HTTP_FORBIDDEN, {
      httpStatus: 403,
      nextAction:
        "Grant strict-free catalog read scope to this CodeBridge device token.",
    });
  }

  if (statusCode === 404) {
    return makeResult(ADMISSION_REASON_CODES.HTTP_NOT_FOUND, {
      httpStatus: 404,
      nextAction:
        "Verify /api/modelfabric/v1/models route is mounted on kmjtechno.com.",
    });
  }

  if (statusCode < 200 || statusCode >= 300) {
    return makeResult(ADMISSION_REASON_CODES.HTTP_UPSTREAM_ERROR, {
      httpStatus: statusCode,
      nextAction:
        "Inspect ModelFabric upstream health on KMJ-elite and retry GET check.",
    });
  }

  let parsed = null;
  try {
    parsed =
      typeof input.bodyText === "string" ? JSON.parse(input.bodyText) : null;
  } catch {
    parsed = null;
  }

  const rawModels = Array.isArray(parsed?.models)
    ? parsed.models
    : Array.isArray(parsed?.data)
      ? parsed.data
      : null;

  if (!rawModels) {
    return makeResult(ADMISSION_REASON_CODES.INVALID_CATALOG_JSON, {
      httpStatus: statusCode,
      nextAction:
        "Ensure ModelFabric GET /v1/models returns JSON with a models array.",
    });
  }

  const perEntryFreeIds = buildZeroCostFallbackChain(rawModels);
  const freeModelIds =
    perEntryFreeIds.length > 0
      ? perEntryFreeIds
      : envelopeVerifiedFreeAutoIds(parsed, rawModels);
  if (freeModelIds.length === 0) {
    return makeResult(ADMISSION_REASON_CODES.NO_VERIFIED_FREE_MODELS, {
      httpStatus: statusCode,
      nextAction:
        "Publish at least one available strict-free model in ModelFabric.",
    });
  }

  return makeResult(ADMISSION_REASON_CODES.FREE_ADMISSION_VERIFIED, {
    httpStatus: statusCode,
    freeModelIds,
    nextAction: "ModelFabric strict-free admission verified for coding worker.",
  });
}
