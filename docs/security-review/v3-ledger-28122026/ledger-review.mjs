// Offline review evidence only. No filesystem, network, signing, ledger
// mutation, policy modification, installer, release or service authority.
import { createHash, KeyObject, verify } from "node:crypto";
import { gunzipSync } from "node:zlib";
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const MAX=300_000_000;
const hash=b=>createHash("sha256").update(b).digest("hex");
const need=(ok,code)=>{if(!ok)throw Error(code);};
const keys=(v,expected)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("\n")===[...expected].sort().join("\n");
const seq=v=>Number.isSafeInteger(v)&&v>=1&&v<=99999;
const idKeys=["sequence","revision","manifestSha256","archiveSha256"];
const validId=v=>!!v&&seq(v.sequence)&&SHA.test(v.revision??"")&&HASH.test(v.manifestSha256??"")&&HASH.test(v.archiveSha256??"");
const identity=v=>({sequence:v.sequence,revision:v.revision,manifestSha256:v.manifestSha256,archiveSha256:v.archiveSha256});
const same=(a,b)=>validId(a)&&validId(b)&&idKeys.every(k=>a[k]===b[k]);
const canon=v=>Buffer.from(JSON.stringify(v,null,2)+"\n");
function ledger(raw,expected){
  need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=64_000_000&&hash(raw)===expected.ledgerSha256,"LEDGER_DIGEST_MISMATCH");
  let v;
  try{v=JSON.parse(raw.toString("utf8"));}catch{throw Error("LEDGER_JSON_INVALID");}
  need(keys(v,["schemaVersion","channel","baseline","entries"])&&v.schemaVersion===1&&v.channel==="v3"&&keys(v.baseline,idKeys)&&validId(v.baseline)&&Array.isArray(v.entries)&&v.entries.length===expected.entryCount&&v.entries.length>0&&v.entries.length<=99_999,"LEDGER_SCHEMA_INVALID");
  const normalized={schemaVersion:1,channel:"v3",baseline:identity(v.baseline),entries:v.entries.map(e=>{
    need(keys(e,["state",...idKeys])&&validId(e),"LEDGER_ENTRY_INVALID");
    return {state:e.state,...identity(e)};
  })};
  need(raw.equals(canon(normalized)),"LEDGER_NONCANONICAL");
  need(same(normalized.baseline,expected.baseline),"LEDGER_BASELINE_MISMATCH");
  const seen=new Set([normalized.baseline.revision]);
  for(let i=0;i<normalized.entries.length;i++){
    const e=normalized.entries[i];
    need(e.state==="published"&&e.sequence===normalized.baseline.sequence+i+1&&!seen.has(e.revision),"LEDGER_ENTRY_INVALID");
    seen.add(e.revision);
  }
  need(same(normalized.entries.at(-1),expected.elite),"LEDGER_LAST_PUBLISHED_MISMATCH");
  return normalized;
}
function signedPair(b,key,expected,withArchive=false){
  need(b&&Buffer.isBuffer(b.manifest)&&b.manifest.length>1&&b.manifest.length<=4096&&typeof b.signature==="string"&&/^[A-Za-z0-9_-]{86}\n$/.test(b.signature),"SIGNED_MANIFEST_INVALID");
  const sig=Buffer.from(b.signature.trim(),"base64url");
  need(sig.length===64&&sig.toString("base64url")+"\n"===b.signature&&verify(null,b.manifest,key,sig),"SIGNED_MANIFEST_INVALID");
  let m;
  try{m=JSON.parse(b.manifest.toString("utf8"));}catch{throw Error("SIGNED_MANIFEST_INVALID");}
  need(keys(m,["schema","product","channel","sequence","version","revision","archive","sha256","bytes","nodeMajor","publishedAt","keyId"])&&b.manifest.equals(canon(m))&&m.schema===1&&m.product==="KMJ CodeBridge"&&m.channel==="stable"&&m.keyId==="kmj-release-2026"&&m.nodeMajor===24&&seq(m.sequence)&&SHA.test(m.revision??"")&&HASH.test(m.sha256??"")&&typeof m.version==="string"&&/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(m.version)&&typeof m.publishedAt==="string"&&Number.isFinite(Date.parse(m.publishedAt))&&Number.isSafeInteger(m.bytes)&&m.bytes>=1024&&m.bytes<=MAX&&m.archive==="https://kmjtechno.com/codebridge/releases/stable/"+m.revision+"/kmj-codebridge-"+m.version+"-"+m.revision.slice(0,12)+".tar.gz","SIGNED_MANIFEST_INVALID");
  const actual={sequence:m.sequence,revision:m.revision,manifestSha256:hash(b.manifest),archiveSha256:m.sha256};
  need(same(actual,expected),"SIGNED_IDENTITY_MISMATCH");
  if(withArchive)need(Buffer.isBuffer(b.archive)&&b.archive.length===m.bytes&&hash(b.archive)===m.sha256,"ARCHIVE_MISMATCH");
  return m;
}
const samePair=(a,b)=>a&&b&&Buffer.isBuffer(a.manifest)&&a.manifest.equals(b.manifest)&&a.signature===b.signature;
// Test seam uses a caller-provided expectation; this is never production
// permission or a signer-admission interface. Fixed incident wrapper below.
export function reviewEvidence(evidence,expected){
  need(evidence&&expected&&SHA.test(expected.source??"")&&evidence.source===expected.source,"SOURCE_MISMATCH");
  need(validId(expected.baseline)&&validId(expected.elite)&&validId(expected.git)&&expected.elite.sequence===expected.git.sequence&&expected.elite.revision===expected.git.revision&&expected.elite.manifestSha256!==expected.git.manifestSha256&&expected.elite.archiveSha256!==expected.git.archiveSha256,"EXPECTED_CONFLICT_INVALID");
  const journal=ledger(evidence.ledgerRaw,expected);
  const key=evidence.publicKey;
  need(key instanceof KeyObject&&key.type==="public"&&key.asymmetricKeyType==="ed25519"&&hash(key.export({type:"spki",format:"der"}))===expected.ownerSpki,"KEY_PIN_MISMATCH");
  signedPair(evidence.baselineGit,key,expected.baseline);
  signedPair(evidence.gitFork,key,expected.git,true);
  signedPair(evidence.eliteFork,key,expected.elite,true);
  need(samePair(evidence.publicLatest,evidence.eliteFork)&&samePair(evidence.publicImmutable,evidence.eliteFork),"PUBLIC_PAIR_MISMATCH");
  need(Buffer.isBuffer(evidence.publicArchive)&&evidence.publicArchive.equals(evidence.eliteFork.archive),"PUBLIC_ARCHIVE_MISMATCH");
  need(Number.isSafeInteger(expected.rawTarBytes)&&expected.rawTarBytes>0&&expected.rawTarBytes<=MAX&&HASH.test(expected.rawTarSha256??""),"RAW_ARCHIVE_MISMATCH");
  // The pinned output bound precludes archive expansion beyond the reviewed raw
  // tar. This reads no paths and never extracts archive entries.
  let a,b;
  try{a=gunzipSync(evidence.gitFork.archive,{maxOutputLength:expected.rawTarBytes});b=gunzipSync(evidence.eliteFork.archive,{maxOutputLength:expected.rawTarBytes});}catch{throw Error("RAW_ARCHIVE_MISMATCH");}
  need(a.length===expected.rawTarBytes&&b.length===expected.rawTarBytes&&hash(a)===expected.rawTarSha256&&a.equals(b),"RAW_ARCHIVE_MISMATCH");
  return Object.freeze({state:"REVIEW_EVIDENCE_CONSISTENT",authority:"NONE",baselineSequence:journal.baseline.sequence,publishedSequence:journal.entries.at(-1).sequence,entryCount:journal.entries.length,sameUncompressedArchive:true,ledgerModified:false,signingAttempted:false,publicationAttempted:false,deploymentAttempted:false});
}

const incident=Object.freeze({
  source:"0ce467482d1bbf1cfbba1fd77142bc67179f7fa1",
  ledgerSha256:"1b291b55fbed9ff177cc84e3ddfdb030d293a87472effa0758a6cb3a9350f603",
  ownerSpki:"2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8",
  baseline:Object.freeze({sequence:62,revision:"7db7944587cba8a6d70e7d6457d294128f654bdf",manifestSha256:"682cde9a43c4a2ef1b94cbab489f32c4684e8134d4afc76b8bac0b5a42d9c9da",archiveSha256:"ad93dc0ccc064d9b835d7f01caae1525d1b3bf9dc02f4d6c93c7e935d403ec1b"}),
  elite:Object.freeze({sequence:174,revision:"d698f7b5e408e732e79fd02fc445c3a5fd00ddfe",manifestSha256:"7328cfd541951a8d918bf7aa2ffdae0e7c03021eff8075bd0b24e523a20061a0",archiveSha256:"01d6e127b7af0e68334e9948ed94eb9355a9b5382714f3a9cce2798e79d2ae04"}),
  git:Object.freeze({sequence:174,revision:"d698f7b5e408e732e79fd02fc445c3a5fd00ddfe",manifestSha256:"556a6f6f2c192f486ff0bc7b18961394149d09f38f77bdbca6a7c45e1b80590b",archiveSha256:"e52896637112fe243cf92e5ab793fab4a09e11de9fac66191d25ac53cc50c93f"}),
  entryCount:112,rawTarBytes:16926720,
  rawTarSha256:"f11f22e398aaa697fcf5db4f019f487df5428bd30c46d597b37b58946834f6d5"
});
export function reviewSequence174(evidence){return reviewEvidence(evidence,incident);}
