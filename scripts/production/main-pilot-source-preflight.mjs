// Operator-run, non-root. No inference, credential lookup, config writes or deployment.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const approved = "da5ef80adf104ca6aec20f057c5829a042e9f45b";
const previous = "15249a37278c16c6d3823e2cdecfba1155327330";
const files = [
  [
    "staffcheck",
    "apps/platform/app/Services/Staff/PlatformStaffAuthority.php",
    "d519f6b56156b56f691844a177f4d2ef6406bbe1"
  ],
  [
    "ledgercheck",
    "apps/platform/app/Services/Commerce/OrderRefundLedger.php",
    "25867158e2b1ef39f112723702b01b7e59e7d36b"
  ]
];
let stage = "IDENTITY";
try {
  const config = JSON.parse(fs.readFileSync("/etc/kmj-codebridge-main-platform/agent.json","utf8"));
  const project = config.projects.find(p => p.id === "kmj-main-platform");
  const root = "/srv/kmj-codebridge-projects/kmj-main-platform";
  if (process.getuid() !== 997 || config.id !== "kmj-elite-main-platform" ||
      project.root !== root || !project.writable || fs.realpathSync(root) !== root) throw Error();
  const run = (bin, args) => execFileSync(bin,args,{cwd:root,timeout:100000,
    env:{HOME:"/nonexistent",GIT_NO_REPLACE_OBJECTS:"1",PATH:"/usr/bin:/bin",GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},
    stdio:["ignore","pipe","pipe"],encoding:"utf8"}).trim();
  const git = (...args) => run("/usr/bin/git",["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","credential.helper=","-c","http.extraHeader=","-c","protocol.ext.allow=never",...args]);
  function clean() {
    if (git("branch","--show-current") !== "main" || git("status","--porcelain","--untracked-files=normal")) throw Error();
    return git("rev-parse","HEAD");
  }
  stage = "CLEAN_MAIN";
  const head = clean();
  if (head !== approved && head !== previous) throw Error();
  const reason = e => {
    const msg=String(e.stderr || "");
    if (/permission denied|insufficient permission|read-only file system/i.test(msg)) return "WRITE_DENIED";
    if (/could not read Username|authentication failed|repository not found|403|401/i.test(msg)) return "REMOTE_ACCESS";
    if (/could not resolve/i.test(msg)) return "DNS";
    if (/certificate|TLS|SSL/i.test(msg)) return "TLS";
    if (/timed out/i.test(msg) || e.code==="ETIMEDOUT") return "TIMEOUT";
    if (/lock file|cannot lock|index.lock/i.test(msg)) return "LOCK";
    if (/no space left/i.test(msg)) return "SPACE";
    if (/not our ref|couldn't find remote ref/i.test(msg)) return "REF";
    return "GIT_ERROR";
  };
  const has = () => {
    try { return git("cat-file","-t",approved)==="commit"; } catch { return false; }
  };
  if (head === previous) {
    stage="GIT_ACCESS";
    for(const name of [".git",".git/objects",".git/refs/heads"]) {
      fs.accessSync(path.join(root,name),fs.constants.W_OK);
    }
    const opts=["fetch","--no-tags","--no-write-fetch-head","--no-auto-gc","--no-recurse-submodules"];
    const url="https://github.com/kmjtechno/kmj-main-platform.git";
    stage="FETCH";
    if(!has()) {
      const resolved=git("ls-remote","--get-url",url);
      if(resolved!==url) throw Error();
      for (const version of ["2","0"]) {
        try {
          git("-c","http.version=HTTP/1.1","-c","protocol.version="+version,
            "-c","fetch.fsckObjects=true",...opts,url,"refs/heads/main");
        } catch(e) { console.log("FETCH_V"+version+"="+reason(e)); }
        if(has()) break;
      }
    }
    if(!has()) {
      for(const local of ["/srv/kmj-main-platform","/opt/kmj-main-platform","/home/kmjstage/repos/kmj-main-platform","/home/kmjprod/repos/kmj-main-platform"]) {
        try {
          if(fs.realpathSync(local)!==local || !fs.statSync(local+"/.git").isDirectory()) continue;
          git("-c","fetch.fsckObjects=true",...opts,local,approved);
          if(has()) break;
        } catch {}
      }
    }
    if(!has()) throw Error();
    stage = "ANCESTRY";
    git("merge-base","--is-ancestor",previous,approved);
  }
  stage = "SCOPE";
  for (const [,file,blob] of files) {
    if (git("rev-parse",approved+":"+file) !== blob) throw Error();
  }
  if (head !== approved) {
    stage = "FAST_FORWARD";
    if (clean() !== previous) throw Error();
    git("merge","--ff-only","--no-overwrite-ignore",approved);
  }
  stage = "READBACK";
  if (clean() !== approved) throw Error();
  console.log("SOURCE=EXACT");
  stage = "RUNTIME_SCHEMA";
  const { enrolledAgentSchema } = await import(pathToFileURL(path.resolve("src/config.js")));
  if (project.autopilotCodingWorker) throw Error();
  const recipes = {};
  for (const [name,file,blob] of files) {
    stage = "PHP_LINT";
    if (git("hash-object","--no-filters","--",file) !== blob) throw Error();
    const gate = {command:"/usr/bin/php",args:["-n","-l",file],timeoutMs:15000,autopilotCodingSafe:true};
    run(gate.command,gate.args);
    stage = "GATE_CONFLICT";
    if (project.gates[name]) throw Error();
    project.gates[name] = gate;
    recipes[name] = {verifyGate:name,approvedSourceHead:approved,paths:[file],contextPaths:[file]};
  }
  project.autopilotCodingWorker = {enabled:true,localProcessingApproved:false,
    inferenceRoute:"native-verified-free-cloud-only",cloudProxyApproved:false,
    nativeModelFabricApproved:true,cloudSourceTransferApproved:true,
    nativeTokenEnv:"CODEBRIDGE_KMJ_MODELFABRIC_TOKEN_MAIN_PLATFORM",
    model:"modelfabric-auto",maxTokens:2048,timeoutSeconds:90,recipes};
  stage = "VALIDATION";
  if (!enrolledAgentSchema.safeParse(config).success) throw Error();
  console.log("BLOBS=2 LINT=PASS SCHEMA=PASS WORKER=NOT_INSTALLED");
} catch (e) {
  const code = ["EACCES","EPERM","ENOENT","EROFS","ETIMEDOUT","ENOSPC"].includes(e.code) ? e.code : "CHECK_FAILED";
  console.log("PILOT=BLOCKED STAGE="+stage+" CODE="+code);
  process.exitCode=1;
}
