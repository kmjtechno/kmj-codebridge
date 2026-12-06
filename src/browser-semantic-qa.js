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
