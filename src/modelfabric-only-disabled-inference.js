// Production fail-closed adapters for retired local/legacy AI tools.
// ModelFabric uses its dedicated authenticated native route; these adapters
// never construct sockets, make HTTP calls or execute inference.
function disabled() {
  throw new Error("MODELFABRIC_ONLY_INFERENCE_REQUIRED");
}

export function createDisabledLocalModel() {
  return {
    async status() {
      return {
        available: false,
        models: [],
        activeRequest: false,
        cloudFallback: false,
        readyForOnDemandUse: false,
        paidInference: null,
        reason: "MODELFABRIC_ONLY_INFERENCE_REQUIRED",
      };
    },
    async generate() {
      disabled();
    },
  };
}

export function createDisabledLegacyRouter() {
  return {
    async status() {
      return {
        available: false,
        reason: "MODELFABRIC_ONLY_INFERENCE_REQUIRED",
      };
    },
    async catalog() {
      // A required live overlay never invents historical model availability.
      return [];
    },
    async generateRouted() {
      disabled();
    },
  };
}
