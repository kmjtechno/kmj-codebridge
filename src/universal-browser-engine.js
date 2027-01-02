import { BrowserGrantRegistry } from "./browser-grants.js";
import { UniversalBrowserMissionControl } from "./browser-mission-control.js";
import { UniversalBrowserRuntimeAdapter } from "./browser-runtime-adapter.js";
import {
  UniversalBrowserNavigationExecutor,
} from "./browser-navigation-executor.js";
import {
  UniversalBrowserDomInteractionExecutor,
} from "./browser-dom-interaction-executor.js";
import { handleBrowserCatalogTool } from "./browser-catalog-tool.js";

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

export class UniversalBrowserEngine {
  constructor({
    grantRegistry = null,
    navTransport = null,
    domTransport = null,
    now = () => Date.now(),
    idFactory = null,
  } = {}) {
    if (grantRegistry && !(grantRegistry instanceof BrowserGrantRegistry)) {
      fail("BROWSER_GRANT_REGISTRY_REQUIRED");
    }
    this.grants = grantRegistry ?? new BrowserGrantRegistry({ now });
    this.missionControl = new UniversalBrowserMissionControl({
      grantRegistry: this.grants,
      now,
      ...(idFactory ? { idFactory } : {}),
    });
    this.runtimeAdapter = new UniversalBrowserRuntimeAdapter({
      grantRegistry: this.grants,
      now,
    });
    this.navigation = navTransport
      ? new UniversalBrowserNavigationExecutor({
          grantRegistry: this.grants,
          transport: navTransport,
          now,
        })
      : null;
    this.dom = domTransport
      ? new UniversalBrowserDomInteractionExecutor({
          grantRegistry: this.grants,
          transport: domTransport,
          now,
        })
      : null;
  }

  getCatalogSnapshot({
    config,
    projectId,
    category,
    status,
    includeOperations = true,
  }) {
    return handleBrowserCatalogTool({
      config,
      projectId,
      browserGrants: this.grants,
      missionControl: this.missionControl,
      category,
      status,
      includeOperations,
    });
  }

  verifyAllReceiptChains() {
    const mcValid = Boolean(this.missionControl.verifyReceiptChain()?.valid);
    const navValid = this.navigation
      ? this.navigation.verifyReceiptChain()
      : true;
    const domValid = this.dom ? this.dom.verifyReceiptChain() : true;
    return {
      valid: mcValid && navValid && domValid,
      missionControl: mcValid,
      navigation: navValid,
      dom: domValid,
    };
  }
}
