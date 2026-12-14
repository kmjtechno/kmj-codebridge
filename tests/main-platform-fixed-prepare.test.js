import test from "node:test";
import { prepareDecision, runFixedPrepareStep } from "../src/main-platform-fixed-prepare.js";

function fixture() {
  const now=1_800_000_000_000, candidateSha="a".repeat(40), old="b".repeat(40), expectedLiveRelease="platform-"+"c".repeat(12);
  const request={candidateSha,expectedLiveRelease};
  const evidence={observedAt:now,mainSha:candidateSha,stagingApprovedSha:candidateSha,exactCi:"pass",independentReview:"pass",ownerPolicy:"pass",production:{currentRelease:expectedLiveRelease,nginxActive:true,phpFpmActive:true},staging:{currentSha:old,approvedSha:candidateSha,expectedCurrentSha:old,productionUnchanged:true,unitInstalled:true,ready:true,blockers:[],stagingPolicyContract:"approval-gated-digests-v2"}};
  const calls=[];
  const trusted={now:()=>now,authorize:async()=>true,readEvidence:async()=>structuredCopy(evidence),reserve:async(v)=>{calls.push(["reserve",v]);return true;},deployApprovedStaging:async(v)=>{calls.push(["deploy",v]);return {accepted:true};}};
  return {now,request,evidence,calls,trusted};
}
function structuredCopy(x){return JSON.parse(JSON.stringify(x));}
function eq(a,b){if(JSON.stringify(a)!==JSON.stringify(b))throw Error("assertion: "+JSON.stringify(a)+" != "+JSON.stringify(b));}

test("source drift blocks", async()=>{const f=fixture();f.evidence.stagingApprovedSha="d".repeat(40);eq(prepareDecision(f.request,f.evidence,f.now).reason,"PROTECTED_SOURCE_REF_MISMATCH");});
test("no protected approval or CI bypass", async()=>{const f=fixture();for(const k of ["exactCi","independentReview","ownerPolicy"]){const e=structuredCopy(f.evidence);e[k]="unknown";eq(prepareDecision(f.request,e,f.now).reason,"PROTECTED_SOURCE_ADMISSION_REQUIRED");}});
test("stale evidence blocked", async()=>{const f=fixture();eq(prepareDecision(f.request,f.evidence,f.now+60001).reason,"EVIDENCE_STALE_OR_UNKNOWN");});
test("live predecessor drift blocked", async()=>{const f=fixture();f.evidence.production.currentRelease="platform-"+"e".repeat(12);eq(prepareDecision(f.request,f.evidence,f.now).reason,"LIVE_PREDECESSOR_OR_HEALTH_MISMATCH");});
test("stage baseline drift blocked", async()=>{const f=fixture();f.evidence.staging.expectedCurrentSha="d".repeat(40);eq(prepareDecision(f.request,f.evidence,f.now).reason,"FIXED_STAGING_ADMISSION_REQUIRED");});
test("already staged is not admission", async()=>{const f=fixture();f.evidence.staging.currentSha=f.request.candidateSha;const a=await runFixedPrepareStep(f.request,f.trusted);eq(a.state,"STAGED_NOT_ADMITTED");eq(f.calls,[]);});
test("arbitrary input refused", async()=>{const f=fixture();eq(prepareDecision({...f.request,command:"anything"},f.evidence,f.now).reason,"INVALID_EXACT_REQUEST");});
test("unauthorized cannot read or dispatch", async()=>{const f=fixture();f.trusted.authorize=async()=>false;f.trusted.readEvidence=async()=>{throw Error("unexpected read");};eq((await runFixedPrepareStep(f.request,f.trusted)).reason,"OWNER_SCOPE_REQUIRED");eq(f.calls,[]);});
test("durable duplicate fence prevents dispatch", async()=>{const f=fixture();f.trusted.reserve=async()=>false;eq((await runFixedPrepareStep(f.request,f.trusted)).reason,"DURABLE_FENCE_UNAVAILABLE_OR_ALREADY_RESERVED");eq(f.calls,[]);});
test("drift after fence never dispatches", async()=>{const f=fixture();f.trusted.reserve=async()=>{f.evidence.mainSha="d".repeat(40);return true;};eq((await runFixedPrepareStep(f.request,f.trusted)).state,"FENCED_RECONCILE_REQUIRED");eq(f.calls,[]);});
test("accepted staging only, exact fixed args", async()=>{const f=fixture();const a=await runFixedPrepareStep(f.request,f.trusted);eq(a,{state:"STAGING_REQUEST_ACCEPTED",reason:"INDEPENDENT_STAGING_READBACK_REQUIRED",activation:"NOT_ATTEMPTED",approvalMutation:"NONE"});eq(f.calls[1],["deploy",{approvedSha:f.request.candidateSha,expectedCurrentSha:f.evidence.staging.currentSha,confirmation:"DEPLOY_APPROVED_STAGING_RELEASE"}]);});
test("unknown outcome retains reconciliation requirement", async()=>{const f=fixture();f.trusted.deployApprovedStaging=async()=>{throw Error("timeout");};eq((await runFixedPrepareStep(f.request,f.trusted)).state,"FENCED_RECONCILE_REQUIRED");eq(f.calls.length,1);});
test("false ack cannot claim deployed", async()=>{const f=fixture();f.trusted.deployApprovedStaging=async()=>({accepted:false});eq((await runFixedPrepareStep(f.request,f.trusted)).reason,"STAGING_ACK_UNVERIFIED");});
test("authorization revoked after fence blocks", async()=>{const f=fixture();f.trusted.reserve=async()=>{f.trusted.authorize=async()=>false;return true;};eq((await runFixedPrepareStep(f.request,f.trusted)).reason,"OWNER_SCOPE_CHANGED");eq(f.calls,[]);});
