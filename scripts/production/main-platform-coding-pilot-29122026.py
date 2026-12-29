"""Scoped Main Platform coding pilot. No publish or task submission."""
import getpass, re, warnings, json, os, stat, subprocess, sys, tempfile, time
from pathlib import Path

UNIT = "kmj-codebridge-kmj-main-platform.service"
D = Path("/etc/kmj-codebridge-main-platform")
S = Path("/var/lib/kmj-codebridge-kmj-main-platform")
C = D / "agent.json"
DEST = S / "owner-admin-entitlement.jws"
BACK = D / "agent.json.before-narrow-pilot-29122026.bak"
phase = "INIT"

def require(ok, label):
    if not ok:
        raise RuntimeError(label)

def system(*args):
    return subprocess.check_output(["/usr/bin/systemctl", *args, UNIT], timeout=45,
        stderr=subprocess.DEVNULL, env={"PATH":"/usr/bin:/bin"}).decode().strip()

def pid():
    return int(system("show", "-p", "MainPID", "--value"))

def file_ok(p, size):
    t = p.lstat()
    require(stat.S_ISREG(t.st_mode) and t.st_nlink == 1 and 0 < t.st_size <= size
            and not t.st_mode & 0o022, "FILE_POLICY")
    return t

def create(p, data, uid, gid):
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
        f.flush()
        os.fchown(f.fileno(), uid, gid)
        os.fsync(f.fileno())

def syncdir(p):
    fd = os.open(p, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def swap(data, expected):
    require(C.read_bytes() == expected, "CONFIG_DRIFT")
    with tempfile.TemporaryDirectory(dir=D) as folder:
        t = Path(folder) / "agent.json"
        subprocess.run(["/usr/bin/cp", "-a", "--", str(C), str(t)], check=True,
                       stderr=subprocess.DEVNULL)
        with t.open("wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        require(t.read_bytes() == data and C.read_bytes() == expected, "CONFIG_DRIFT")
        os.replace(t, C)

WORKER = json.loads(r'''{"enabled":true,"inferenceRoute":"native-verified-free-cloud-only","nativeModelFabricApproved":true,"cloudSourceTransferApproved":true,"cloudProxyApproved":false,"localProcessingApproved":false,"nativeTokenEnv":"CODEBRIDGE_KMJ_MODELFABRIC_TOKEN_MAIN_PLATFORM","model":"modelfabric-auto","maxTokens":2048,"timeoutSeconds":90,"recipes":{"staffcheck":{"verifyGate":"staffcheck","approvedSourceHead":"da5ef80adf104ca6aec20f057c5829a042e9f45b","paths":["apps/platform/app/Services/Staff/PlatformStaffAuthority.php"],"contextPaths":["apps/platform/app/Services/Staff/PlatformStaffAuthority.php"]},"ledgercheck":{"verifyGate":"ledgercheck","approvedSourceHead":"da5ef80adf104ca6aec20f057c5829a042e9f45b","paths":["apps/platform/app/Services/Commerce/OrderRefundLedger.php"],"contextPaths":["apps/platform/app/Services/Commerce/OrderRefundLedger.php"]}}}''')
BLOBS = ["d519f6b56156b56f691844a177f4d2ef6406bbe1","25867158e2b1ef39f112723702b01b7e59e7d36b"]
ROOT = Path("/srv/kmj-codebridge-projects/kmj-main-platform")
ENV = D / "main-pilot-29122026.env"
DROP = Path("/etc/systemd/system") / (UNIT+".d")
UNIT_FILE = DROP / "89-main-pilot-29122026.conf"
NODE = "/opt/kmj-codebridge-node/bin/node"
PROBE = r"""
import fs from 'node:fs';
import { enrolledAgentSchema } from './src/config.js';
import { createNativeModelFabricWorkerModel } from './src/native-modelfabric-worker-model.js';
const {a,t}=JSON.parse(fs.readFileSync(0,"utf8"));
const parsed=enrolledAgentSchema.safeParse(a);
if(!parsed.success || parsed.data.eliteMainPlatformExtraWorktrees!==true)process.exit(2);
const {configuredWorktreeLaneLimit}=await import('./src/worktree-lanes.js');
if(configuredWorktreeLaneLimit(parsed.data)!==8)process.exit(2);
if(!t)process.exit(0);
let http=0;
const model=createNativeModelFabricWorkerModel({token:t,authorized:()=>true,request:async(url,o)=>{
 if(url!=="https://kmjtechno.com/api/modelfabric/v1/models"||o.method!=="GET"||o.body!==undefined||o.redirect!=="error")throw Error();
 const res=await fetch(url,o);http=res.status;return res;
}});
const status=await model.status();
if(!status.available||model.readiness()!=="FREE_ADMISSION_CACHED"){
 console.log(http);process.exit(3);
}
"""
def child(cmd, cwd, data=b"", wait=20):
    return subprocess.run(["/usr/sbin/runuser","-u",user,"--","/usr/bin/env","-i","PATH=/usr/bin:/bin","HOME=/nonexistent","GIT_NO_REPLACE_OBJECTS=1","GIT_CONFIG_GLOBAL=/dev/null","GIT_CONFIG_NOSYSTEM=1",*cmd],cwd=cwd,input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=wait)
def check_source():
    def git(*args):
        r=child(["/usr/bin/git","-c","core.fsmonitor=false","-c","core.hooksPath=/dev/null",*args],ROOT)
        require(r.returncode==0,"GIT_CHECK")
        return r.stdout.strip()
    require(not git("status","--porcelain"),"DIRTY")
    for (name,recipe),blob in zip(WORKER["recipes"].items(),BLOBS):
        f=recipe["paths"][0]
        require(git("rev-parse","HEAD")==recipe["approvedSourceHead"].encode(),"HEAD_CHANGED")
        require((ROOT/f).resolve(strict=True)==ROOT/f and git("rev-parse","HEAD:"+f)==blob.encode() and git("hash-object","--no-filters","--",f)==blob.encode(),"SOURCE_DRIFT")
        require(child(["/usr/bin/php","-n","-l",f],ROOT).returncode==0,"PHP_LINT")
def reload_units():
    subprocess.run(["/usr/bin/systemctl","daemon-reload"],check=True,timeout=45,stderr=subprocess.DEVNULL)
def main():
    global user
    global phase
    phase = "PREFLIGHT"
    require(os.geteuid() == 0 and os.uname().nodename.split(".")[0].lower() == "kmj-elite", "HOST")
    for d in (D,S):
        require(d.resolve(strict=True) == d and d.is_dir() and not d.stat().st_mode & 0o022, "DIR_POLICY")
    require(D.stat().st_uid == 0 and stat.S_IMODE(D.stat().st_mode) == 0o750, "CONFIG_DIR")
    oldpid = pid()
    require(oldpid > 1 and system("is-active") == "active", "AGENT_DOWN")
    proc = Path("/proc") / str(oldpid)
    uid = proc.stat().st_uid
    require(uid == 997 and S.stat().st_uid == uid and S.stat().st_mode & 0o200, "IDENTITY")
    require(str(C).encode() in (proc / "cmdline").read_bytes().split(b"\0"), "UNIT_CONFIG")
    meta = file_ok(C, 1048576)
    require(meta.st_uid in (0,uid) and not meta.st_mode & 7, "CONFIG_OWNER")
    raw = C.read_bytes()
    a = json.loads(raw)
    l = a["license"]
    require(a["id"] == "kmj-elite-main-platform" and a["stateDir"] == str(S)
            and any(p["id"] == "kmj-main-platform" for p in a["projects"])
            and l["mode"] == "signed" and l["renewal"]["endpoint"] ==
            "https://kmjtechno.com/api/v1/codebridge/renew", "SCOPE")
    import pwd
    user=pwd.getpwuid(uid).pw_name
    require(system("show","-p","User","--value") in (user,str(uid)),"UNIT_USER")
    require(Path(l["tokenFile"])==DEST and ROOT.resolve(strict=True)==ROOT,"PATH")
    runtime=(proc/"cwd").resolve(strict=True)
    require(str(runtime).startswith("/opt/kmj-codebridge") and runtime.stat().st_uid==0 and not runtime.stat().st_mode&0o022,"RUNTIME")
    project=next(p for p in a["projects"] if p["id"]=="kmj-main-platform")
    require(project["root"]==str(ROOT) and project.get("writable") is True and "autopilotCodingWorker" not in project,"PROJECT")
    for name,recipe in WORKER["recipes"].items():
        require(name not in project["gates"],"GATE_CONFLICT")
        project["gates"][name]=dict(command="/usr/bin/php",args=["-n","-l",recipe["paths"][0]],timeoutMs=15000,autopilotCodingSafe=True)
    require(len(a["projects"])==1 and not a.get("eliteDevExtraWorktrees"),"LANE_SCOPE")
    a["eliteMainPlatformExtraWorktrees"]=True
    project["autopilotCodingWorker"]=WORKER
    updated=(json.dumps(a,ensure_ascii=False,indent=2)+"\n").encode()
    require(not any(os.path.lexists(p) for p in (BACK,ENV,UNIT_FILE)),"EXISTING_SETUP")
    require(DROP.resolve()==DROP and (not DROP.exists() or (DROP.stat().st_uid==0 and not DROP.stat().st_mode&0o022)),"UNIT_DIR")
    phase="SOURCE"
    check_source()
    phase="SCHEMA"
    def probe(t):
        return child([NODE,"--input-type=module","-e",PROBE],runtime,json.dumps(dict(a=a,t=t)).encode(),85)
    require(probe("").returncode==0,"SCHEMA_OR_RUNTIME")
    phase="TOKEN"
    dedicated=D / "main-platform-private-coding.token"
    if os.path.lexists(dedicated):
        st=file_ok(dedicated,128)
        require(st.st_uid==0 and not st.st_mode & 0o077,"TOKEN_FILE_POLICY")
        t=dedicated.read_text().strip()
    else:
        require(sys.stdin.isatty(),"LOCAL_TTY_REQUIRED")
        warnings.simplefilter("error",getpass.GetPassWarning)
        t=getpass.getpass("Main Platform private-source ModelFabric token (hidden, Enter cancels): ")
    require(re.fullmatch(r"kmjmf_[A-Za-z0-9]{48}",t),"TOKEN_FORMAT")
    phase="ADMISSION"
    result=probe(t)
    if result.returncode!=0:
        status=result.stdout.strip()
        print("ADMISSION=UNVERIFIED HTTP="+(status.decode() if re.fullmatch(rb"[0-9]{1,3}",status) else "UNKNOWN"))
        return 2
    print("FREE_ADMISSION=PASS SOURCE_TRANSFER=NONE")
    check_source()
    require(pid()==oldpid and C.read_bytes()==raw,"CONFIG_DRIFT")
    phase="INSTALL"
    DROP.mkdir(mode=0o755,exist_ok=True)
    saved=[]
    changed=False
    try:
        for p,data in [(BACK,raw),(ENV,(WORKER["nativeTokenEnv"]+"="+t+"\n").encode()),(UNIT_FILE,("[Service]\nEnvironmentFile="+str(ENV)+"\n").encode())]:
            create(p,data,0,0)
            saved.append(p)
        syncdir(D)
        syncdir(DROP)
        reload_units()
        require(pid()==oldpid,"AGENT_DRIFT")
        swap(updated,raw)
        changed=True
        syncdir(D)
        phase="RESTART"
        system("restart")
        time.sleep(6)
        newpid=pid()
        require(newpid>1 and newpid!=oldpid and system("is-active")=="active","HEALTH")
        time.sleep(3)
        require(pid()==newpid and C.read_bytes()==updated,"UNSTABLE")
    except BaseException:
        phase="ROLLBACK"
        if changed:
            swap(raw,updated)
            syncdir(D)
        for p in reversed(saved):
            if p!=BACK:p.unlink()
        reload_units()
        if changed:system("restart")
        require(system("is-active")=="active","RECOVERY_REQUIRED")
        if BACK in saved and C.read_bytes()==raw:BACK.unlink()
        print("PILOT=ROLLED_BACK")
        return 1
    print("PILOT=INSTALLED LANES=8 AGENT=ACTIVE VERIFY_WORKER_REQUIRED")
if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        reason = str(exc) if type(exc) is RuntimeError else type(exc).__name__
        print("PILOT=BLOCKED PHASE=" + phase + " REASON=" + reason)
        sys.exit(1)
