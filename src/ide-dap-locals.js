// Internal display boundary for separately authorized passive DAP inspection.
// The trusted host must independently verify that the selected adapter does
// not execute getters, evaluate expressions or otherwise mutate the debuggee
// during scopes/variables. The host allowlist is not sourced from the adapter.
const MAX_ID = 2147483647;
const MAX_NAMES = 16;
const MAX_SCOPES = 16;
const MAX_VARIABLES = 64;
const SENSITIVE =
  /password|passwd|secret|token|credential|api.?key|private.?key|cookie|session|authorization|bearer/i;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const SCALAR =
  /^(?:true|false|null|undefined|-?(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,8})?)$/;

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_ID;
}

export function approvedLocalNames(policy) {
  if (
    !record(policy) ||
    policy.passiveInspectionVerified !== true ||
    !Array.isArray(policy.names) ||
    policy.names.length < 1 ||
    policy.names.length > MAX_NAMES ||
    !policy.names.every(
      (name) =>
        typeof name === "string" &&
        IDENTIFIER.test(name) &&
        !SENSITIVE.test(name),
    ) ||
    new Set(policy.names).size !== policy.names.length
  )
    throw Error("DAP_LOCAL_POLICY_DENIED");
  return [...policy.names].sort();
}

export async function readApprovedDapLocals({ frameId, names, request }) {
  if (!positive(frameId) || typeof request !== "function")
    throw Error("DAP_LOCAL_REQUEST_INVALID");
  const allowed = approvedLocalNames({
    passiveInspectionVerified: true,
    names,
  });
  // The caller supplies a session-bound request function that rechecks
  // permission, source revision and stop generation before and after I/O.
  const scopeBody = await request("scopes", { frameId });
  if (
    !record(scopeBody) ||
    !Array.isArray(scopeBody.scopes) ||
    scopeBody.scopes.length > MAX_SCOPES
  )
    throw Error("DAP_LOCAL_SCOPE_INVALID");
  const localScopes = scopeBody.scopes.filter(
    (scope) => record(scope) && scope.presentationHint === "locals",
  );
  if (
    localScopes.length !== 1 ||
    localScopes[0].expensive !== false ||
    !positive(localScopes[0].variablesReference)
  )
    throw Error("DAP_LOCAL_SCOPE_DENIED");

  const result = await request("variables", {
    variablesReference: localScopes[0].variablesReference,
    start: 0,
    count: MAX_VARIABLES,
  });
  if (
    !record(result) ||
    !Array.isArray(result.variables) ||
    result.variables.length > MAX_VARIABLES
  )
    throw Error("DAP_LOCALS_INVALID");

  const admitted = new Map();
  for (const variable of result.variables) {
    if (!record(variable) || !allowed.includes(variable.name)) continue;
    if (admitted.has(variable.name)) throw Error("DAP_LOCAL_NAME_AMBIGUOUS");
    const preview =
      variable.variablesReference === 0 &&
      typeof variable.value === "string" &&
      SCALAR.test(variable.value)
        ? variable.value
        : null;
    // Literal bounded scalar preview only. Never pass through raw strings,
    // type names, memory references, evaluateName or expandable handles.
    admitted.set(variable.name, {
      name: variable.name,
      preview,
      status: preview === null ? "WITHHELD" : "SCALAR_PREVIEW",
    });
  }
  return {
    locals: allowed.map(
      (name) =>
        admitted.get(name) ?? { name, preview: null, status: "NOT_REPORTED" },
    ),
    valuesAreAdapterReported: true,
    rawStringsExposed: false,
  };
}
