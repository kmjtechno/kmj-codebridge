// Local, bounded public-page QA. Do not return page text, input values, URLs,
// selectors containing user data, raw AX nodes, or screenshot bytes.
export const SEMANTIC_MAX_SCAN = 1500;
export const SEMANTIC_MAX_FINDINGS = 12;
const tags = new Set(["a", "button", "input", "select", "textarea", "other"]);
const roles = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "combobox",
  "textbox",
  "searchbox",
  "switch",
  "tab",
  "menuitem",
]);
const codes = new Set([
  "CLIPPED_CONTROL_CONTENT",
  "SMALL_CONTROL_TARGET",
  "CONTROL_CENTER_OBSCURED",
]);

// A fixed browser-side expression, not caller-supplied JavaScript. Sample
// native visible controls in document order. These are diagnostic heuristics,
// not a complete accessibility, pixel fidelity or design-baseline test.
export const SEMANTIC_LAYOUT_EXPRESSION = String.raw`(()=>{
  const limit=1500, findings=[], counts={
    CLIPPED_CONTROL_CONTENT:0, SMALL_CONTROL_TARGET:0, CONTROL_CENTER_OBSCURED:0
  };
  const walker=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_ELEMENT);
  let element=walker.currentNode, scanned=0, controls=0;
  const report=(code,index,tag,amount)=>{
    counts[code]++;
    if(findings.length<12)findings.push({code,index,tag,amount});
  };
  while(element&&scanned<limit){
    const index=++scanned;
    const tag=element.localName;
    if(["a","button","input","select","textarea"].includes(tag)&&
       !(tag==="a"&&!element.hasAttribute("href"))&&
       !(tag==="input"&&element.type==="hidden")){
      const style=getComputedStyle(element);
      const r=element.getBoundingClientRect();
      if(r.width>0&&r.height>0&&style.visibility==="visible"&&
         style.display!=="none"&&style.pointerEvents!=="none"){
        controls++;
        const excess=Math.max(0,element.scrollWidth-element.clientWidth);
        // Text inputs normally scroll their editable value. Do not inspect it.
        if((tag==="a"||tag==="button")&&
           (style.overflowX==="hidden"||style.overflowX==="clip")&&excess>2)
          report("CLIPPED_CONTROL_CONTENT",index,tag,Math.min(100000,Math.ceil(excess)));
        if(r.width<24&&r.height<24)
          report("SMALL_CONTROL_TARGET",index,tag,Math.ceil(Math.min(r.width,r.height)));
        const x=r.left+r.width/2,y=r.top+r.height/2;
        if(x>=0&&y>=0&&x<innerWidth&&y<innerHeight){
          const hit=document.elementFromPoint(x,y);
          if(hit&&!element.contains(hit)&&!hit.contains(element))
            report("CONTROL_CENTER_OBSCURED",index,tag,0);
        }
      }
    }
    element=walker.nextNode();
  }
  return {scanned,controls,truncated:!!element,counts,findings};
})()`;

function boundedInteger(value, max = SEMANTIC_MAX_SCAN) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

export function compactLayoutEvidence(layout) {
  if (
    !layout ||
    !boundedInteger(layout.scanned) ||
    !boundedInteger(layout.controls, layout.scanned) ||
    typeof layout.truncated !== "boolean" ||
    !Array.isArray(layout.findings) ||
    layout.findings.length > SEMANTIC_MAX_FINDINGS
  )
    throw Error("BROWSER_SEMANTIC_LAYOUT_INVALID");
  const counts = {};
  for (const code of codes) {
    if (!boundedInteger(layout.counts?.[code], layout.controls))
      throw Error("BROWSER_SEMANTIC_LAYOUT_INVALID");
    counts[code] = layout.counts[code];
  }
  const findings = layout.findings.map((item) => {
    if (
      !codes.has(item?.code) ||
      !tags.has(item.tag) ||
      !boundedInteger(item.index, layout.scanned) ||
      item.index === 0 ||
      !boundedInteger(item.amount, 100000)
    )
      throw Error("BROWSER_SEMANTIC_LAYOUT_INVALID");
    return {
      code: item.code,
      index: item.index,
      tag: item.tag,
      amount: item.amount,
    };
  });
  return {
    scanned: layout.scanned,
    controls: layout.controls,
    truncated: layout.truncated,
    counts,
    findings,
  };
}

export function compactAccessibilityEvidence(nodes) {
  if (!Array.isArray(nodes)) throw Error("BROWSER_SEMANTIC_AX_INVALID");
  const roleCounts = {};
  let unnamed = 0;
  for (const node of nodes.slice(0, SEMANTIC_MAX_SCAN)) {
    if (node?.ignored !== false || !roles.has(node.role?.value)) continue;
    const role = node.role.value;
    roleCounts[role] = (roleCounts[role] ?? 0) + 1;
    if (typeof node.name?.value !== "string" || !node.name.value.trim())
      unnamed++;
  }
  return {
    scanned: Math.min(nodes.length, SEMANTIC_MAX_SCAN),
    depthLimited: true,
    truncated: nodes.length > SEMANTIC_MAX_SCAN,
    roleCounts,
    unnamed,
  };
}

// The compared snapshots must be from the same exact authorized route and
// viewport. No persistence or actionable element IDs are returned.
export function layoutCountDelta(previous, current) {
  const before = compactLayoutEvidence(previous);
  const after = compactLayoutEvidence(current);
  const changes = [];
  for (const code of codes) {
    const delta = after.counts[code] - before.counts[code];
    if (delta !== 0) changes.push({ code, delta });
  }
  return {
    changes,
    comparable: !before.truncated && !after.truncated,
  };
}

const paths = new Set(["/", "/products", "/login"]);
const views = new Set(["desktop", "tablet", "mobile"]);
const healthFailures = new Set([
  "UNEXPECTED_NAVIGATION",
  "HTTP_NOT_200",
  "BLANK_PAGE",
  "BROKEN_IMAGES",
  "PENDING_IMAGES_TIMEOUT",
  "JS_EXCEPTIONS",
  "HORIZONTAL_OVERFLOW",
]);

function compactAxSummary(ax) {
  if (
    !ax ||
    !boundedInteger(ax.scanned) ||
    ax.depthLimited !== true ||
    typeof ax.truncated !== "boolean" ||
    !ax.roleCounts ||
    typeof ax.roleCounts !== "object" ||
    Array.isArray(ax.roleCounts)
  )
    throw Error("BROWSER_SEMANTIC_RECEIPT_INVALID");
  let total = 0;
  const roleCounts = {};
  for (const [role, count] of Object.entries(ax.roleCounts)) {
    if (!roles.has(role) || !boundedInteger(count, ax.scanned))
      throw Error("BROWSER_SEMANTIC_RECEIPT_INVALID");
    roleCounts[role] = count;
    total += count;
  }
  if (total > ax.scanned || !boundedInteger(ax.unnamed, total))
    throw Error("BROWSER_SEMANTIC_RECEIPT_INVALID");
  return {
    scanned: ax.scanned,
    depthLimited: true,
    truncated: ax.truncated,
    roleCounts,
    unnamed: ax.unnamed,
  };
}

// This is validated private-job evidence, not a signature or a visual proof.
// Only known route names and numeric diagnostics can leave the device.
export function compactSemanticReceipt(data) {
  if (
    data?.schema !== "kmj-browser-semantic-v1" ||
    data.target !== "kmj_public" ||
    data.origin !== "https://kmjtechno.com" ||
    data.mode !== "anonymous_read_only_semantic" ||
    !["PASS", "FAIL"].includes(data.verdict) ||
    !Array.isArray(data.samples) ||
    data.samples.length > 9 ||
    typeof data.checkedAt !== "string" ||
    !Number.isFinite(Date.parse(data.checkedAt)) ||
    new Date(data.checkedAt).toISOString() !== data.checkedAt
  )
    throw Error("BROWSER_SEMANTIC_RECEIPT_INVALID");
  const seen = new Set();
  const samples = data.samples.map((sample) => {
    const key = sample?.viewport + ":" + sample?.path;
    if (
      !views.has(sample?.viewport) ||
      !paths.has(sample?.path) ||
      seen.has(key) ||
      !Array.isArray(sample.failures) ||
      sample.failures.length > healthFailures.size ||
      sample.failures.some((code) => !healthFailures.has(code)) ||
      !(sample.httpStatus === null || boundedInteger(sample.httpStatus, 599)) ||
      !boundedInteger(sample.overflowPx, 1000000) ||
      !boundedInteger(sample.brokenImages, 1000000) ||
      !boundedInteger(sample.exceptions, 1000000)
    )
      throw Error("BROWSER_SEMANTIC_RECEIPT_INVALID");
    seen.add(key);
    const layout = compactLayoutEvidence(sample.layout);
    const accessibility = compactAxSummary(sample.accessibility);
    return {
      viewport: sample.viewport,
      path: sample.path,
      httpStatus: sample.httpStatus,
      overflowPx: sample.overflowPx,
      brokenImages: sample.brokenImages,
      exceptions: sample.exceptions,
      failures: [...sample.failures],
      layout: {
        ...layout,
        findings: layout.findings.slice(0, 3),
        findingsOmitted: Math.max(0, layout.findings.length - 3),
      },
      accessibility,
      reviewSuggested:
        layout.truncated ||
        accessibility.truncated ||
        accessibility.unnamed > 0 ||
        Object.values(layout.counts).some((n) => n > 0),
    };
  });
  if (
    data.verdict === "PASS" &&
    (seen.size !== 9 ||
      data.reason !== undefined ||
      samples.some(
        (sample) => sample.httpStatus !== 200 || sample.failures.length,
      ))
  )
    throw Error("BROWSER_SEMANTIC_RECEIPT_INVALID");
  return {
    verdict: data.verdict === "PASS" ? "SEMANTIC_HEALTH_PASS" : "FAIL",
    sampledAt: data.checkedAt,
    screenshotCount: 0,
    visualFidelityVerified: false,
    designBaselineVerified: false,
    completeCoverageVerified: false,
    samples,
  };
}
