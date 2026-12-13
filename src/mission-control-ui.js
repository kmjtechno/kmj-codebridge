export const KMJ_MISSION_CONTROL_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>KMJ CodeBridge — Mission Control</title>
<style>
:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:dark;--text:#f4f6fc;--muted:#a5aec6;--soft:#75829f;--edge:rgba(205,217,255,.12);--glass:rgba(16,23,43,.88);--accent:#a69aff;--cyan:#79e6e3;--amber:#f7c57e;--red:#ff9a9a}
*{box-sizing:border-box}
body{margin:0;min-width:280px;background:#070b15;color:var(--text)}
button{font:inherit}
.shell{isolation:isolate;overflow:hidden;position:relative;border:1px solid rgba(189,209,255,.16);border-radius:22px;padding:23px;background:radial-gradient(ellipse 90% 90% at 80% -5%,rgba(80,65,160,.29),transparent 65%),radial-gradient(ellipse 70% 60% at -10% 80%,rgba(34,133,153,.16),transparent 72%),linear-gradient(145deg,#0e1425,#090e1a);box-shadow:0 20px 60px rgba(0,0,0,.22)}
.shell::before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.18;background-image:linear-gradient(90deg,transparent 98%,#667799 100%),linear-gradient(0deg,transparent 98%,#667799 100%);background-size:32px 32px;mask-image:linear-gradient(110deg,transparent,black 60%,transparent)}
header,.brand,.micro,.headline,.cards,.foot,.statusrow{display:flex;align-items:center}
header{justify-content:space-between;gap:14px;position:relative}
.brand{gap:11px;min-width:0}
.brand img{width:42px;height:42px;object-fit:contain;flex:none;filter:drop-shadow(0 2px 12px rgba(215,45,51,.12))}
.brand strong{display:block;font-size:14px;letter-spacing:.025em;line-height:1.35}
.brand small{display:block;color:var(--muted);font-size:10px;letter-spacing:.12em;margin-top:3px}
.pill{display:inline-flex;align-items:center;gap:7px;padding:7px 10px;border:1px solid var(--edge);border-radius:999px;color:#ced7e9;background:rgba(255,255,255,.035);white-space:nowrap;font-size:10px;letter-spacing:.05em}
.dot{height:6px;width:6px;flex:none;background:#8792b5;border-radius:50%}
.pill.has-data .dot{background:var(--cyan);box-shadow:0 0 13px rgba(121,230,227,.55)}
.micro{gap:9px;margin:25px 0 8px;font-size:10px;font-weight:750;letter-spacing:.18em;text-transform:uppercase;color:var(--cyan)}
.micro:before{content:"";height:1px;width:20px;background:currentColor;opacity:.8}
.headline{align-items:flex-start;gap:12px;justify-content:space-between}
h1{margin:0;font-size:clamp(23px,4.6vw,36px);letter-spacing:-.055em;line-height:1.1;font-weight:780}
h1 span{background:linear-gradient(100deg,#cfc6ff 0%,#b9e6ff 95%);color:transparent;background-clip:text;-webkit-background-clip:text}
.subtitle{color:var(--muted);font-size:12px;line-height:1.65;margin:9px 0 0;max-width:510px}
.project{display:inline-block;overflow-wrap:anywhere;font-weight:650;color:#ecf2ff}
.motion-icon{width:54px;height:54px;flex:none;border:1px solid rgba(170,159,255,.24);border-radius:16px;display:grid;place-items:center;background:linear-gradient(135deg,rgba(138,126,244,.15),rgba(55,210,216,.06));box-shadow:inset 0 1px rgba(255,255,255,.08)}
.motion-icon svg{width:31px;height:31px;fill:none;stroke:#bfbaff;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
nav{margin:21px 0 17px;padding:4px;display:flex;gap:4px;width:max-content;max-width:100%;border-radius:11px;background:rgba(231,233,255,.045);border:1px solid var(--edge)}
nav button{cursor:pointer;color:#9ca8be;border:0;background:none;border-radius:8px;padding:8px 11px;font-size:11px;font-weight:650;transition:background .16s,color .16s}
nav button[aria-selected="true"]{color:#f5f5ff;background:#263150;box-shadow:inset 0 1px rgba(255,255,255,.07)}
nav button:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}
[hidden]{display:none!important}
.panel{position:relative;min-height:220px}
.cards{gap:10px;align-items:stretch;flex-wrap:wrap}
.metric{min-width:100px;flex:1 1 115px;padding:14px;border:1px solid var(--edge);border-radius:13px;background:var(--glass);position:relative;overflow:hidden}
.metric:before{content:"";height:2px;position:absolute;left:14px;right:14px;top:0;background:linear-gradient(90deg,transparent,rgba(157,148,255,.65),transparent)}
.metric label{display:block;color:var(--muted);font-size:10px;font-weight:600;margin-bottom:10px}
.metric b{display:block;font-size:26px;line-height:1;letter-spacing:-.04em;font-weight:730;font-variant-numeric:tabular-nums}
.metric em{display:block;font-style:normal;color:var(--soft);font-size:10px;margin-top:9px}
.metric.cyan:before{background:linear-gradient(90deg,transparent,rgba(121,230,227,.8),transparent)}
.metric.warn:before{background:linear-gradient(90deg,transparent,rgba(247,197,126,.8),transparent)}
.flow{display:grid;grid-template-columns:1fr 22px 1fr 22px 1fr;gap:8px;align-items:center;margin-top:12px}
.node{position:relative;min-width:0;min-height:72px;border:1px solid var(--edge);border-radius:12px;background:rgba(16,24,45,.7);padding:13px 12px;display:flex;flex-direction:column;justify-content:center}
.node strong{font-size:12px;font-weight:710}
.node span{font-size:10px;color:var(--soft);margin-top:6px;overflow-wrap:anywhere}
.connector{height:1px;background:linear-gradient(90deg,#655d8e,#72d0d2);position:relative}
.connector:after{content:"";position:absolute;right:0;top:-3px;width:6px;height:6px;border-top:1px solid #72d0d2;border-right:1px solid #72d0d2;transform:rotate(45deg)}
.node.active{border-color:rgba(121,230,227,.55);box-shadow:inset 0 0 25px rgba(121,230,227,.035)}
.node.active:before{content:"";position:absolute;top:12px;right:12px;height:6px;width:6px;border-radius:50%;background:var(--cyan);box-shadow:0 0 11px var(--cyan)}
.node.busy:before{animation:signal 1.8s ease-in-out infinite}
.note{color:var(--muted);font-size:11px;line-height:1.65;margin:11px 0 0}
.sectiontitle{color:#e9edfb;font-size:12px;font-weight:720;letter-spacing:.025em;margin:0 0 12px}
.list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}
.cell{padding:12px;border:1px solid var(--edge);border-radius:12px;background:rgba(16,24,45,.68)}
.cell small{display:block;color:var(--muted);font-size:10px;margin-bottom:8px}
.cell strong{font-variant-numeric:tabular-nums;font-size:19px;font-weight:720}
.detail{display:grid;grid-template-columns:minmax(0,100px) minmax(0,1fr);gap:9px 15px;padding:17px;background:rgba(16,24,45,.55);border:1px solid var(--edge);border-radius:13px;font-size:11px}
.detail dt{color:var(--muted);margin:0}
.detail dd{margin:0;color:#eef2ff;font-weight:590;overflow-wrap:anywhere}
.foot{gap:12px;justify-content:space-between;border-top:1px solid var(--edge);margin-top:20px;padding-top:12px;color:#8b97b0;font-size:10px}
.foot span{line-height:1.6}
.foot strong{color:#b9c6de;font-weight:650}
.statusrow{gap:8px;margin-top:10px;font-size:10px;color:#90a6b9}
.statusrow i{width:6px;height:6px;border-radius:50%;background:var(--cyan)}
.timeline{list-style:none;padding:0;margin:10px 0 0;display:grid;gap:8px}
.timeline li{display:grid;grid-template-columns:8px minmax(0,1fr) auto;align-items:center;column-gap:11px;padding:10px 12px;border-radius:10px;background:rgba(16,24,45,.64);border:1px solid var(--edge)}
.timeline li i{height:7px;width:7px;border-radius:50%;background:#8295b6}
.timeline li[data-state="running"] i{background:var(--cyan);box-shadow:0 0 12px rgba(121,230,227,.35)}
.timeline li[data-state="succeeded"] i{background:#91e1ad}
.timeline li[data-state="failed"] i,.timeline li[data-state="timed_out"] i{background:var(--red)}
.timeline li[data-state="queued"] i{background:var(--amber)}
.timeline li strong{font-size:11px;font-weight:650;overflow-wrap:anywhere}
.timeline li time{font-size:9px;color:var(--muted);font-variant-numeric:tabular-nums;overflow-wrap:anywhere;text-align:right}
.timeline .receipt-inspect{grid-column:2/-1;justify-self:start;margin-top:6px;border:1px solid var(--edge);border-radius:7px;padding:6px;color:inherit;background:transparent;cursor:pointer}
.timeline .receipt-inspect:disabled{opacity:.45;cursor:default}
.timeline .receipt-inspect:focus-visible{outline:2px solid var(--cyan);outline-offset:1px}
.qa-test-file{padding:7px 9px;border:1px solid var(--edge);border-radius:7px;font:12px/1.4 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
.qa-test-file[hidden]{display:none}
@media(max-width:440px){.timeline li{grid-template-columns:8px 1fr}.timeline li time{grid-column:2;text-align:left;margin-top:4px}}
.workspace-grid{display:grid;grid-template-columns:minmax(132px,1fr) minmax(0,2.2fr);gap:10px}
.files-pane,.diff-pane{background:rgba(16,24,45,.73);border:1px solid var(--edge);border-radius:13px;padding:12px;min-width:0}
.workspace-filter{display:block;width:100%;min-width:0;padding:9px 7px;color:inherit;background:transparent;border:1px solid var(--edge);border-radius:7px;font:inherit}
.workspace-editor{margin-top:12px;padding:12px;border:1px solid var(--edge);border-radius:12px;min-width:0}
.workspace-editor label{display:block;margin:9px 0 4px}
.workspace-editor textarea{display:block;box-sizing:border-box;width:100%;min-height:72px;resize:vertical;border:1px solid var(--edge);border-radius:7px;padding:8px;color:inherit;background:transparent;font:12px/1.5 ui-monospace,Consolas,monospace}
.workspace-editor-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.workspace-editor-actions button{border:1px solid var(--edge);border-radius:7px;padding:9px;color:inherit;background:transparent;cursor:pointer}
.workspace-editor-actions button:disabled{opacity:.4;cursor:default}
.workspace-editor textarea:focus-visible,.workspace-editor-actions button:focus-visible{outline:2px solid var(--cyan);outline-offset:1px}
.workspace-pages{display:flex;align-items:center;justify-content:space-between;gap:5px;margin-top:8px;font-size:11px}
.workspace-pages button{color:inherit;background:transparent;border:1px solid var(--edge);border-radius:7px;padding:6px;cursor:pointer}
.workspace-pages button:disabled{opacity:.4;cursor:default}
.workspace-pages button:focus-visible,.workspace-filter:focus-visible{outline:2px solid var(--cyan);outline-offset:1px}
.file-list{display:flex;flex-direction:column;gap:4px;max-height:320px;overflow:auto;margin-top:10px}
.file-button{display:block;text-align:left;white-space:normal;word-break:break-word;width:100%;border:1px solid transparent;border-radius:7px;background:transparent;color:#c0cde3;font-size:10px;padding:8px 7px;cursor:pointer}
.file-button[aria-pressed="true"]{background:rgba(121,230,227,.09);border-color:rgba(121,230,227,.3);color:#e3ffff}
.file-button:focus-visible{outline:2px solid var(--cyan);outline-offset:1px}
.patch{margin:9px 0 0;padding:12px;border-radius:9px;background:rgba(0,0,0,.22);color:#b9d8cf;white-space:pre-wrap;overflow-wrap:anywhere;max-height:310px;overflow-y:auto;font:10px/1.5 ui-monospace,Consolas,monospace;tab-size:2}
@media(max-width:520px){.workspace-grid{grid-template-columns:1fr}.file-list{max-height:150px}.patch{max-height:240px}}
@media(prefers-color-scheme:light){.files-pane,.diff-pane{background:rgba(255,255,255,.78)}.file-button{color:#273e59}.file-button[aria-pressed="true"]{color:#1b4b55;background:#ddf3f1}.patch{background:#eaf0f5;color:#205047}}
@keyframes signal{50%{opacity:.27;box-shadow:0 0 20px var(--cyan)}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}}
@media(max-width:520px){.shell{padding:17px;border-radius:15px}.pill{padding:6px 8px;font-size:9px}.brand img{width:36px;height:36px}.brand small{letter-spacing:.04em}.motion-icon{display:none}.flow{gap:4px;grid-template-columns:1fr 10px 1fr 10px 1fr}.node{padding:9px 7px;min-height:78px}.node strong{font-size:10px}.node span{font-size:9px}.foot{align-items:flex-start;flex-direction:column;gap:3px}}
@media(prefers-color-scheme:light){:root{color-scheme:light;--text:#141d30;--muted:#4f607a;--soft:#64738b;--edge:rgba(51,68,99,.18);--glass:rgba(255,255,255,.78)}body{color:#141d30;background:#edf1f8}.shell{background:radial-gradient(ellipse 70% 90% at 80% -15%,#ded9ff,transparent 72%),linear-gradient(145deg,#f8faff,#ecf3fa)}.brand strong,h1,.sectiontitle{color:#16223a}.pill{color:#263856;background:#fff}.subtitle,.node span,.note{color:#536581}.project{color:#233a54}.node,.cell,.detail{background:rgba(255,255,255,.75)}.detail dd{color:#172942}nav{background:#e3e9f5}nav button[aria-selected="true"]{color:#fff;background:#344564}h1 span{color:#3e478c;background:none}.foot strong{color:#374967}}

/* LOCKED HYPERSPEED WORKSPACE v1: native CSS; no external UI runtime. */
:root{--workspace-canvas:#070b15;--workspace-surface:#0e1425;--workspace-card:#10182d;--workspace-border:rgba(205,217,255,.12);--workspace-verified:#91e1ad}
.kmj-workspace{--text:#f4f6fc;--muted:#a5aec6;--soft:#75829f;--edge:rgba(205,217,255,.12);--glass:rgba(16,23,43,.88);color:#f4f6fc;color-scheme:dark;min-height:100vh;display:grid;grid-template-columns:196px minmax(0,1fr) 208px;gap:0;margin:0 auto;max-width:1800px;background:var(--workspace-canvas)}
.kmj-rail,.kmj-inspector{padding:20px 13px;background:linear-gradient(165deg,rgba(15,23,42,.96),rgba(8,13,25,.94));border-color:var(--workspace-border);min-width:0}
.kmj-rail{border-right:1px solid var(--workspace-border)}
.kmj-inspector{border-left:1px solid var(--workspace-border)}
.kmj-side-heading{font-size:10px;font-weight:750;letter-spacing:.15em;text-transform:uppercase;color:var(--muted);margin:24px 10px 10px}
.kmj-rail-brand{display:flex;align-items:center;gap:9px;font-size:14px;letter-spacing:.01em;font-weight:780;padding:6px 6px 14px;border-bottom:1px solid var(--workspace-border)}
.kmj-rail-brand img{width:32px;height:32px;object-fit:contain;flex:none}
.kmj-rail-list{display:grid;gap:5px}
.kmj-rail-action,.kmj-inspector-action{border:1px solid transparent;border-radius:11px;display:block;width:100%;padding:11px 12px;background:transparent;color:#b9c6df;text-align:left;cursor:pointer;font-size:12px;font-weight:650}
.kmj-rail-action:hover,.kmj-inspector-action:hover{background:rgba(121,230,227,.09);border-color:rgba(121,230,227,.18);color:#effcff}
.kmj-rail-action:focus-visible,.kmj-inspector-action:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}
.kmj-rail-action[aria-current="page"]{background:rgba(121,230,227,.12);color:#ebffff;border-color:rgba(121,230,227,.2)}
.kmj-side-note{line-height:1.6;font-size:11px;color:var(--muted);padding:0 10px}
.kmj-main{min-width:0;padding:16px 18px 0;background:radial-gradient(ellipse 90% 42% at 70% 0%,rgba(60,72,140,.19),transparent 75%),var(--workspace-canvas)}
.kmj-main>.shell{max-width:100%;border:0;border-radius:0;box-shadow:none;background:transparent;padding:7px 3px 0;overflow:visible}
.kmj-main>.shell::before{display:none}
.kmj-intro{margin:16px 0;padding:15px 16px;border:1px solid var(--workspace-border);border-radius:15px;background:linear-gradient(120deg,rgba(39,52,84,.55),rgba(14,20,37,.72))}
.kmj-intro-label{font-size:10px;letter-spacing:.11em;color:var(--cyan);font-weight:780}
.kmj-intro p{color:#b8c6dd;font-size:12px;line-height:1.65;margin:7px 0 0}
.kmj-main nav[role="tablist"]{width:100%;flex-wrap:wrap}
.kmj-main nav[role="tablist"] button{flex:1 0 80px}
.kmj-main .panel{min-height:160px}
.kmj-inspector-card{padding:14px 12px;border:1px solid var(--workspace-border);border-radius:14px;background:rgba(18,27,48,.72);margin:0 0 12px}
.kmj-inspector-card h2{font-size:12px;color:#ecf2ff;font-weight:760;margin:0 0 12px}
.kmj-inspector-card dl{display:grid;grid-template-columns:1fr;gap:6px;margin:0}
.kmj-inspector-card dt{color:var(--muted);font-size:10px}
.kmj-inspector-card dd{font-size:11px;color:#d9e5f6;margin:0 0 10px;overflow-wrap:anywhere}
.kmj-inspector-card .kmj-inspector-action{margin-top:5px;border-color:var(--workspace-border)}
.kmj-composer{position:sticky;bottom:0;z-index:2;margin:19px -4px 0;border:1px solid rgba(121,230,227,.3);border-radius:17px 17px 0 0;padding:14px;background:linear-gradient(145deg,rgba(18,27,48,.99),rgba(10,17,32,.99));box-shadow:0 -12px 28px rgba(0,0,0,.18)}
.kmj-composer label{display:block;margin-bottom:8px}
.kmj-composer textarea{display:block;width:100%;min-height:76px;max-height:190px;resize:vertical;background:#0a1324;color:var(--text);border:1px solid var(--workspace-border);border-radius:10px;padding:12px;font:inherit;font-size:14px;line-height:1.5}
.kmj-composer textarea:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}
.kmj-composer-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.kmj-composer-actions button{padding:9px 11px;border-radius:9px;border:1px solid var(--workspace-border);background:#192b45;color:#ecf5ff;cursor:pointer;font-weight:650;font-size:11px}
.kmj-composer-actions button:hover{background:#213a5a}
.kmj-composer-actions button:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}
.kmj-composer .note{margin-top:9px}
.kmj-main .foot{padding-bottom:14px}
@media(max-width:1000px){.kmj-workspace{grid-template-columns:170px minmax(0,1fr)}.kmj-inspector{display:none}.kmj-main{padding:14px}}
@media(max-width:640px){.kmj-workspace{display:block}.kmj-rail{display:none}.kmj-main{padding:9px 12px}.kmj-composer{bottom:0;border-radius:14px 14px 0 0}.kmj-intro{padding:11px}.kmj-main nav[role="tablist"] button{flex:1 0 72px}}
@media(prefers-color-scheme:light){.kmj-workspace .brand strong,.kmj-workspace h1,.kmj-workspace .sectiontitle{color:#f4f6fc}.kmj-workspace .pill{color:#ced7e9;background:rgba(255,255,255,.035)}.kmj-workspace .subtitle,.kmj-workspace .node span,.kmj-workspace .note{color:#a5aec6}.kmj-workspace .node,.kmj-workspace .cell,.kmj-workspace .detail{background:rgba(16,24,45,.73)}.kmj-workspace .detail dd,.kmj-workspace .project{color:#edf3fc}.kmj-workspace nav{background:rgba(231,233,255,.045)}.kmj-workspace nav button[aria-selected="true"]{background:#263150;color:#f5f5ff}.kmj-workspace h1 span{background:linear-gradient(100deg,#cfc6ff 0%,#b9e6ff 95%);color:transparent;background-clip:text;-webkit-background-clip:text}}
@media(prefers-reduced-motion:reduce){.kmj-rail-action,.kmj-composer-actions button{animation:none!important;transition:none!important}}
/* Readability and keyboard efficiency: preserve the locked three-panel identity. */
.kmj-workspace{font-size:14px;line-height:1.55}
.kmj-workspace .kmj-side-heading,.kmj-workspace .micro{font-size:11px}
.kmj-workspace .kmj-rail-action,.kmj-workspace .kmj-inspector-action{font-size:13px;min-height:44px}
.kmj-workspace .kmj-side-note,.kmj-workspace .kmj-intro p,.kmj-workspace .subtitle{font-size:13px;line-height:1.7}
.kmj-workspace .sectiontitle,.kmj-workspace .kmj-inspector-card h2{font-size:13px}
.kmj-workspace .metric label,.kmj-workspace .metric em,.kmj-workspace .node span,.kmj-workspace .cell small,.kmj-workspace .detail,.kmj-workspace .note,.kmj-workspace .timeline li strong,.kmj-workspace .timeline li time,.kmj-workspace .kmj-inspector-card dt,.kmj-workspace .kmj-inspector-card dd{font-size:12px}
.kmj-workspace .metric b{font-size:clamp(25px,3.5vw,32px)}
.kmj-workspace .node strong,.kmj-workspace .kmj-composer-actions button,.kmj-workspace .file-button{font-size:13px}
.kmj-workspace .patch{font-size:12px;line-height:1.6}
.kmj-workspace nav[role="tablist"] button{font-size:13px;min-height:44px}
.kmj-workspace .kmj-composer textarea{font-size:15px;min-height:90px}
.kmj-workspace .kmj-composer-actions button{min-height:42px}
.kmj-workspace .kmj-composer .kmj-shortcut{font-size:12px;margin:7px 0 0;color:#acbdd3}
@media(max-width:640px){.kmj-workspace nav[role="tablist"]{overflow-x:auto;flex-wrap:nowrap}.kmj-workspace nav[role="tablist"] button{flex:0 0 auto;min-width:86px}.kmj-workspace .kmj-composer textarea{font-size:16px}}
.kmj-fleet-controls{display:flex;flex-wrap:wrap;gap:9px;align-items:center;margin:14px 0}
.kmj-fleet-controls button{min-height:42px;padding:9px 12px;border:1px solid var(--edge);border-radius:10px;color:var(--text);background:var(--glass);cursor:pointer;font-size:12px;font-weight:650}
.kmj-fleet-controls button:hover{border-color:rgba(121,230,227,.4)}
.kmj-fleet-controls button:focus-visible,.kmj-device-item:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}
.kmj-fleet-controls button:disabled{opacity:.48;cursor:not-allowed}
.kmj-device-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;margin:12px 0}
.kmj-device-item{width:100%;min-height:54px;text-align:left;border:1px solid var(--edge);border-radius:11px;background:rgba(16,24,45,.75);color:#d6e4f2;padding:10px;cursor:pointer;overflow-wrap:anywhere;font-size:11px}
.kmj-device-item[aria-pressed="true"]{border-color:var(--cyan);background:rgba(121,230,227,.13)}
.kmj-fleet-selected{border:1px solid var(--edge);border-radius:10px;background:rgba(16,24,45,.6);padding:12px;font-size:12px;overflow-wrap:anywhere}
@media(max-width:520px){.kmj-fleet-controls button{flex:1 1 130px}.kmj-device-list{grid-template-columns:1fr}}
</style>
</head>
<body>
<div class="kmj-workspace">
<aside class="kmj-rail" aria-label="CodeBridge project navigation">
  <div class="kmj-rail-brand"><img alt="" src="__CODEBRIDGE_APPROVED_ICON_URL__" width="32" height="32"><span>KMJ CODEBRIDGE</span></div>
  <p class="kmj-side-heading">Workspace</p>
  <div class="kmj-rail-list" aria-label="Workspace sections">
    <button type="button" class="kmj-rail-action" data-target-view="overview" aria-current="page">✦ Overview</button>
    <button type="button" class="kmj-rail-action" data-target-view="work">◷ Workstream</button>
    <button type="button" class="kmj-rail-action" data-target-view="evidence">✓ Verification</button>
    <button type="button" class="kmj-rail-action" data-target-view="workspace">⌘ Project files</button>
    <button type="button" class="kmj-rail-action" data-target-view="devices">↔ Devices &amp; Services</button>
  </div>
  <p class="kmj-side-heading">Conversations</p>
  <p class="kmj-side-note">Host-managed conversations. No unverified history or cross-project data is displayed.</p>
  <p class="kmj-side-heading">Security</p>
  <p class="kmj-side-note">Owner-approved devices, scoped tools and verified job receipts only.</p>
</aside>
<main class="kmj-main" id="kmj-main-content">
<article class="shell" role="region" aria-label="KMJ CodeBridge Mission Control">
<header>
  <div class="brand"><img alt="Approved KMJ TECHNO icon" src="__CODEBRIDGE_APPROVED_ICON_URL__" width="42" height="42">
  <div><strong>KMJ CODEBRIDGE</strong><small>INNOVATE | BUILD | SCALE</small></div></div>
  <div class="pill" id="signalPill"><i class="dot" aria-hidden="true"></i><span id="signalText">AWAITING EVIDENCE</span></div>
</header>
<div class="micro">MISSION CONTROL / PROJECT STATUS</div>
<div class="headline">
  <div><h1>Engineering, <span>in motion.</span></h1>
  <p class="subtitle"><span class="project" id="project">Authorized project</span> · Verified work signals, not simulated progress.</p></div>
  <div class="motion-icon" aria-hidden="true"><svg viewBox="0 0 38 38"><circle cx="19" cy="19" r="11"/><circle cx="19" cy="19" r="3"/><path d="M19 2v6M19 30v6M2 19h6M30 19h6M6 6l4 4M28 28l4 4"/></svg></div>
</div>
<section class="kmj-intro" aria-label="AI workspace information">
  <strong class="kmj-intro-label">AUTHORIZED AI WORKSPACE</strong>
  <p>Ask your connected host AI to work on this project, review verified tool receipts, and inspect authorized files. Replies appear in the host conversation; model availability and task completion are not implied.</p>
</section>
<nav role="tablist" aria-label="Mission Control views">
  <button type="button" role="tab" id="tab-overview" aria-controls="panel-overview" aria-selected="true" data-view="overview">Overview</button>
  <button type="button" role="tab" id="tab-work" aria-controls="panel-work" aria-selected="false" data-view="work" tabindex="-1">Workstream</button>
  <button type="button" role="tab" id="tab-evidence" aria-controls="panel-evidence" aria-selected="false" data-view="evidence" tabindex="-1">Evidence</button>
  <button type="button" role="tab" id="tab-workspace" aria-controls="panel-workspace" aria-selected="false" data-view="workspace" tabindex="-1">Workspace</button>
  <button type="button" role="tab" id="tab-devices" aria-controls="panel-devices" aria-selected="false" data-view="devices" tabindex="-1">Devices</button>
</nav>
<section class="panel" id="panel-overview" role="tabpanel" aria-labelledby="tab-overview">
  <div class="cards">
    <div class="metric cyan"><label>RUNNING TASKS</label><b id="running">—</b><em>Authenticated task report</em></div>
    <div class="metric"><label>QUEUED TASKS</label><b id="queued">—</b><em>From project queue</em></div>
    <div class="metric warn"><label>AVAILABLE SLOTS</label><b id="slots">—</b><em>Authorized capacity only</em></div>
  </div>
  <p class="sectiontitle" style="margin-top:18px">Engineering signal flow</p>
  <div class="flow" aria-label="Observed work stages">
    <div class="node" id="node-inspect"><strong>01 · Inspect</strong><span id="inspectState">Not verified</span></div>
    <div class="connector" aria-hidden="true"></div>
    <div class="node" id="node-execute"><strong>02 · Execute</strong><span id="executeState">Not reported</span></div>
    <div class="connector" aria-hidden="true"></div>
    <div class="node" id="node-verify"><strong>03 · Verify</strong><span id="verifyState">Requires independent gates</span></div>
  </div>
  <p class="note" id="nextAction">Use a verified CodeBridge tool to inspect the next action.</p>
  <div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
    <button id="refreshProgress" type="button" style="padding:8px 11px;border:1px solid var(--edge);border-radius:9px;background:var(--glass);color:var(--text);cursor:pointer">Refresh progress</button>
    <button id="openDevices" type="button" style="padding:8px 11px;border:1px solid rgba(121,230,227,.5);border-radius:9px;background:var(--glass);color:var(--text);cursor:pointer">Connect devices &amp; services</button>
    <span class="note" id="progressRefreshNotice" role="status">Status is the last authenticated snapshot, not continuous polling.</span>
  </div>

</section>
<section class="panel" id="panel-devices" role="tabpanel" aria-labelledby="tab-devices" hidden>
  <h2 class="sectiontitle">Device &amp; Supervisor Control</h2>
  <p class="note">One dashboard for owner-authorized devices. Status comes from fresh account grants and supervisor RPC, not from a browser-declared heartbeat. New enrollment still needs owner approval.</p>
  <div class="cards" style="margin-top:12px">
    <div class="metric cyan"><label>READY CONNECTIONS</label><b id="fleetReady">—</b><em>Verified account result</em></div>
    <div class="metric warn"><label>NEED ATTENTION</label><b id="fleetAttention">—</b><em>Never silently restart</em></div>
    <div class="metric"><label>AUTHORIZED ENTRIES</label><b id="fleetKnown">—</b><em>Latest requested snapshot</em></div>
  </div>
  <div class="kmj-fleet-controls">
    <button type="button" id="refreshFleet">↻ Refresh devices</button>
    <button type="button" id="checkSupervisor">Check Agent + Supervisor</button>
    <button type="button" id="checkHardware">Test Hardware</button>
    <button type="button" id="connectDevice">Connect / Repair selected</button>
    <button type="button" id="beginPairing">＋ Pair new device</button>
  </div>
  <p class="note" id="fleetNotice" role="status">No account connection result yet. Refresh to load authorized devices.</p>
  <div class="kmj-fleet-selected"><strong>Selected:</strong> <span id="fleetSelected">Select a verified device below.</span>
    <p class="note">Agent: <strong id="fleetAgentState">UNKNOWN</strong> · Gateway: <strong id="fleetGatewayState">UNKNOWN</strong></p>
    <p class="note" id="fleetSupervisorDetail">Supervisor service identity and restart rights have not been checked.</p>
    <p class="note">Hardware: <strong id="fleetHardwareState">UNKNOWN</strong></p>
    <p class="note" id="fleetHardwareDetail">Authenticated CPU and memory readback has not been requested.</p>
  </div>
  <div class="kmj-device-list" aria-label="Account-authorized device and project connections">
    <button type="button" class="kmj-device-item" id="fleet-device-0" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-1" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-2" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-3" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-4" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-5" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-6" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-7" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-8" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-9" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-10" aria-pressed="false" hidden></button>
    <button type="button" class="kmj-device-item" id="fleet-device-11" aria-pressed="false" hidden></button>
  </div>
  <div class="kmj-fleet-controls" aria-label="Device list pages">
    <button type="button" id="fleetPrev" disabled>← Previous 12</button>
    <span class="note" id="fleetPageInfo" role="status">No devices loaded</span>
    <button type="button" id="fleetNext" disabled>Next 12 →</button>
  </div>
  <p class="note" id="fleetActionNotice" role="status">Connect / Repair asks the authenticated host to use existing scoped tools. Host acknowledgment does not prove a reconnect, service start or successful pairing.</p>
  <p class="note">Unavailable/offline machines cannot be magically started remotely. Never bypass owner browser pairing, Windows HMAC/ACL, signed release, process identity, or an explicit privileged approval.</p>
</section>
<section class="panel" id="panel-work" role="tabpanel" aria-labelledby="tab-work" hidden>
  <h2 class="sectiontitle">Tracked task states</h2>
  <div class="list">
    <div class="cell"><small>In progress</small><strong id="workRunning">—</strong></div>
    <div class="cell"><small>Waiting</small><strong id="waiting">—</strong></div>
    <div class="cell"><small>Queued</small><strong id="workQueued">—</strong></div>
    <div class="cell"><small>Succeeded</small><strong id="succeeded">—</strong></div>
    <div class="cell"><small>Failed</small><strong id="failed">—</strong></div>
    <div class="cell"><small>Cancelled</small><strong id="cancelled">—</strong></div>
  </div>
  <div class="statusrow"><i aria-hidden="true"></i><span id="workHint">No authenticated task snapshot received.</span></div>
  <h2 class="sectiontitle" style="margin-top:19px">Parallel worker loops</h2>
  <p class="note" id="workerNotice" role="status">No worker handle snapshot received.</p>
  <ol class="timeline" aria-label="Authorized agent worker handles">
    <li id="worker-0" hidden><i aria-hidden="true"></i><strong id="worker-title-0"></strong><span id="worker-state-0"></span></li>
    <li id="worker-1" hidden><i aria-hidden="true"></i><strong id="worker-title-1"></strong><span id="worker-state-1"></span></li>
    <li id="worker-2" hidden><i aria-hidden="true"></i><strong id="worker-title-2"></strong><span id="worker-state-2"></span></li>
    <li id="worker-3" hidden><i aria-hidden="true"></i><strong id="worker-title-3"></strong><span id="worker-state-3"></span></li>
    <li id="worker-4" hidden><i aria-hidden="true"></i><strong id="worker-title-4"></strong><span id="worker-state-4"></span></li>
  </ol>
  <h2 class="sectiontitle" style="margin-top:19px">Agent process resources</h2>
  <p class="note" id="processMetricsNotice" role="status">Dedicated agent counters not verified.</p>
  <div class="list" id="processMetricsPanel" hidden>
    <div class="cell"><small>Resident RAM</small><strong id="processRss">—</strong></div>
    <div class="cell"><small>Heap used</small><strong id="processHeap">—</strong></div>
    <div class="cell"><small>User CPU time</small><strong id="processUserCpu">—</strong></div>
    <div class="cell"><small>System CPU time</small><strong id="processSystemCpu">—</strong></div>
    <div class="cell"><small>Process uptime</small><strong id="processUptime">—</strong></div>
  </div>
  <h2 class="sectiontitle" style="margin-top:19px">Verified operation receipts</h2>
  <p class="note" id="activityNotice">No recent job receipts requested.</p>
  <ol class="timeline" aria-label="Recent authorized project jobs">
    <li id="activity-0" hidden><i aria-hidden="true"></i><strong id="activity-title-0"></strong><time id="activity-time-0"></time><button type="button" class="receipt-inspect" id="activity-inspect-0" disabled>Inspect QA result</button></li>
    <li id="activity-1" hidden><i aria-hidden="true"></i><strong id="activity-title-1"></strong><time id="activity-time-1"></time><button type="button" class="receipt-inspect" id="activity-inspect-1" disabled>Inspect QA result</button></li>
    <li id="activity-2" hidden><i aria-hidden="true"></i><strong id="activity-title-2"></strong><time id="activity-time-2"></time><button type="button" class="receipt-inspect" id="activity-inspect-2" disabled>Inspect QA result</button></li>
    <li id="activity-3" hidden><i aria-hidden="true"></i><strong id="activity-title-3"></strong><time id="activity-time-3"></time><button type="button" class="receipt-inspect" id="activity-inspect-3" disabled>Inspect QA result</button></li>
    <li id="activity-4" hidden><i aria-hidden="true"></i><strong id="activity-title-4"></strong><time id="activity-time-4"></time><button type="button" class="receipt-inspect" id="activity-inspect-4" disabled>Inspect QA result</button></li>
    <li id="activity-5" hidden><i aria-hidden="true"></i><strong id="activity-title-5"></strong><time id="activity-time-5"></time><button type="button" class="receipt-inspect" id="activity-inspect-5" disabled>Inspect QA result</button></li>
  </ol>
  <section class="workspace-editor" aria-label="Selected project QA receipt">
    <h3 class="sectiontitle">Test results · existing project job</h3>
    <p class="note" id="qaReceiptStatus" role="status">Select an authorized job to read its compact result.</p>
    <pre class="patch" id="qaReceiptDetails" aria-label="Runner state and reported test counts"></pre>
    <p class="note">Runner state is separate from project-reported counts. Counts do not attest individual test results, hardware or deployment. Inspecting a result never executes or reruns a job.</p>
  </section>
  <p class="note">Recent jobs are a snapshot, not a continuously streaming feed or whole-project completion metric.</p>
  <section class="workspace-editor" aria-label="Approved isolated test suite runner">
    <h3 class="sectiontitle">Approved QA suites · isolated runner</h3>
    <p class="note">Only existing administrator-approved test/check profiles. No raw shell or caller-selected executable.</p>
    <div class="workspace-editor-actions">
      <button type="button" id="qaProfileLoad" disabled>Load approved QA profiles</button>
    </div>
    <p class="note" id="qaProfileStatus" role="status">Select a project to inspect its QA profiles.</p>
    <div class="workspace-editor-actions" aria-label="Approved named QA profiles">
      <button type="button" id="qaProfile-0" disabled hidden></button>
      <button type="button" id="qaProfile-1" disabled hidden></button>
      <button type="button" id="qaProfile-2" disabled hidden></button>
      <button type="button" id="qaProfile-3" disabled hidden></button>
      <button type="button" id="qaProfile-4" disabled hidden></button>
      <button type="button" id="qaProfile-5" disabled hidden></button>
    </div>
    <div class="workspace-editor-actions">
      <button type="button" id="qaRunIsolated" disabled>Prepare isolated lane and run selected QA</button>
    </div>
    <p class="note" id="qaRunStatus" role="status">No QA run requested.</p>
    <pre class="patch" id="qaRunReceipt" aria-label="Selected suite runner receipt"></pre>
    <p class="note">Run explicitly approves a new local Git checkout in a separate pinned lane. The host independently enforces capacity and permissions. Never automatically retry uncertain work, clear another lane, or infer a release approval.</p>
  </section>

  <section class="workspace-editor" aria-label="Authorized test file explorer">
    <h3 class="sectiontitle">Test file explorer · read-only</h3>
    <p class="note">Browse the existing, authorized project tree. This is file discovery, not individual test discovery or execution.</p>
    <div class="workspace-editor-actions">
      <button type="button" id="qaTestDiscover" disabled>Discover test files</button>
    </div>
    <p class="note" id="qaTestDiscoverStatus" role="status">Choose an authorized project to discover test files.</p>
    <label for="qaTestFilter" class="note">Filter file paths</label>
    <input id="qaTestFilter" class="workspace-filter" type="search" maxlength="128" autocomplete="off" disabled>
    <ol class="file-list" aria-label="Authorized test file paths">
      <li class="qa-test-file" id="qa-test-file-0" hidden></li>
      <li class="qa-test-file" id="qa-test-file-1" hidden></li>
      <li class="qa-test-file" id="qa-test-file-2" hidden></li>
      <li class="qa-test-file" id="qa-test-file-3" hidden></li>
      <li class="qa-test-file" id="qa-test-file-4" hidden></li>
      <li class="qa-test-file" id="qa-test-file-5" hidden></li>
      <li class="qa-test-file" id="qa-test-file-6" hidden></li>
      <li class="qa-test-file" id="qa-test-file-7" hidden></li>
      <li class="qa-test-file" id="qa-test-file-8" hidden></li>
      <li class="qa-test-file" id="qa-test-file-9" hidden></li>
      <li class="qa-test-file" id="qa-test-file-10" hidden></li>
      <li class="qa-test-file" id="qa-test-file-11" hidden></li>
    </ol>
    <div class="workspace-pages">
      <button type="button" id="qaTestPrev" disabled>Previous</button>
      <span id="qaTestPage" aria-live="polite">—</span>
      <button type="button" id="qaTestNext" disabled>Next</button>
    </div>
    <p class="note">Up to 200 entries. Partial snapshots are labelled. No code runs and no file content is retrieved.</p>
  </section>

</section>
<section class="panel" id="panel-evidence" role="tabpanel" aria-labelledby="tab-evidence" hidden>
  <h2 class="sectiontitle">Provenance and operating boundaries</h2>
  <dl class="detail">
    <dt>Device</dt><dd id="device">Not provided</dd>
    <dt>Project</dt><dd id="detailProject">Not provided</dd>
    <dt>Git branch</dt><dd id="branch">Not verified</dd>
    <dt>Working tree</dt><dd id="dirty">Not verified</dd>
    <dt>Git status</dt><dd id="gitEvidence">Not reported</dd>
    <dt>Task status</dt><dd id="taskEvidence">Not reported</dd>
    <dt>Capacity</dt><dd id="capacityEvidence">Not reported</dd>
    <dt>Commercial release</dt><dd>NOT EVALUATED · independent gates required</dd>
  </dl>
  <section class="workspace-editor" aria-label="Exact-source release intent receipt">
    <h2 class="sectiontitle">Release intent receipt</h2>
    <p class="note">Read an existing owner-scoped request by key. A recorded intent is not a signature, approval, deployment or LIVE receipt.</p>
    <label for="releaseReceiptKey">Request key</label>
    <input id="releaseReceiptKey" maxlength="96" autocomplete="off" spellcheck="false" disabled>
    <button type="button" id="releaseReceiptRead" disabled>Read release receipt</button>
    <p class="note" id="releaseReceiptStatus" role="status">Select an enrolled release project.</p>
    <dl class="detail">
      <dt>Exact source revision</dt><dd id="releaseReceiptRevision">Not verified</dd>
      <dt>Deployment</dt><dd>UNVERIFIED · independent gates required</dd>
    </dl>
  </section>
  <p class="note">No automatic polling, command execution, source upload or paid-model inference is performed by this view.</p>
</section>
<section class="panel" id="panel-workspace" role="tabpanel" aria-labelledby="tab-workspace" hidden>
  <h2 class="sectiontitle">Authorized File Explorer · Tracked Diff</h2>
  <div class="workspace-grid">
    <div class="files-pane">
      <strong class="sectiontitle">Project files</strong>
      <label for="workspaceFileFilter" class="note">Search file names in snapshot</label>
      <input id="workspaceFileFilter" class="workspace-filter" type="search" maxlength="128" autocomplete="off" disabled>
      <p class="note" id="workspaceFilesHint" role="status">Request includeWorkspace=true for a bounded device snapshot.</p>
      <div class="workspace-pages">
        <button type="button" id="workspacePrev" aria-label="Previous file page" disabled>Prev</button>
        <span id="workspacePage" aria-live="polite">—</span>
        <button type="button" id="workspaceNext" aria-label="Next file page" disabled>Next</button>
      </div>
      <div class="file-list" aria-label="Authorized project file names">
      <button type="button" class="file-button" id="workspace-file-0" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-1" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-2" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-3" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-4" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-5" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-6" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-7" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-8" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-9" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-10" hidden aria-pressed="false"></button>
      <button type="button" class="file-button" id="workspace-file-11" hidden aria-pressed="false"></button>
      </div>
    </div>
    <div class="diff-pane">
      <strong class="sectiontitle" id="workspaceDiffTitle">Tracked changes</strong>
      <button type="button" id="showAllDiff">All tracked changes</button>
      <p class="note" id="workspaceDiffHint">No verified working-tree diff requested.</p>
      <pre class="patch" id="workspaceDiff" aria-label="Redacted working-tree patch"></pre>
    </div>
  </div>
  <p class="note">Tracked diff is read-only and excludes untracked file contents. The separate editor below requires an explicit file read, preview and approved write.</p>
  <section class="workspace-editor" aria-label="Guarded exact fragment editor">
    <h3 class="sectiontitle">File editor · exact replacement</h3>
    <p class="note" id="workspaceEditorPath">Select a file from the authorized snapshot.</p>
    <p class="note" id="workspaceEditorStatus" role="status">No file loaded.</p>
    <div class="workspace-editor-actions">
      <button type="button" id="workspaceLoadFile" disabled>Load selected file</button>
    </div>
    <div id="workspaceEditorBody" hidden>
      <h4 class="sectiontitle">Current file · plain text</h4>
      <pre class="patch" id="workspaceEditorOriginal" aria-label="Current file contents"></pre>
      <label for="workspaceOldText" class="note">Find exact text (one occurrence)</label>
      <textarea id="workspaceOldText" maxlength="4096" spellcheck="false" disabled></textarea>
      <label for="workspaceNewText" class="note">Replacement text (empty means delete fragment)</label>
      <textarea id="workspaceNewText" maxlength="4096" spellcheck="false" disabled></textarea>
      <div class="workspace-editor-actions">
        <button type="button" id="workspacePreviewEdit" disabled>Preview replacement</button>
        <button type="button" id="workspaceApplyEdit" disabled>Apply previewed edit</button>
        <button type="button" id="workspaceStageEdit" disabled>Stage preview for batch</button>
      </div>
      <div id="workspaceEditorPreviewPanel" hidden>
        <h4 class="sectiontitle">Proposed file · not saved</h4>
        <pre class="patch" id="workspaceEditorPreview" aria-label="Proposed file contents"></pre>
      </div>
    </div>
    <p class="note">Only a bounded text file (32 KiB), one unique fragment and its exact SHA-256 precondition. Redacted files are read-only. No autosave, shell, automatic retry, or permission bypass.</p>
  </section>
  <section class="workspace-editor" aria-label="Reviewed multi-file edit batch">
    <h3 class="sectiontitle">Multi-file review · unsaved drafts</h3>
    <p class="note" id="workspaceBatchStatus" role="status">No staged changes.</p>
    <pre class="patch" id="workspaceBatchReview" aria-label="Staged paths and exact replacements"></pre>
    <div class="workspace-editor-actions">
      <button type="button" id="workspaceClearBatch" disabled>Discard staged previews</button>
      <button type="button" id="workspaceApplyBatch" disabled>Apply all staged changes</button>
    </div>
    <p class="note">Up to four reviewed files in this snapshot only. Staging and browsing do not write files. The existing guarded batch tool requires host permission and each original file hash. Success requires fresh readback of every file. New snapshots discard unsaved drafts; nothing is stored in the browser.</p>
  </section>
</section>

<div class="kmj-composer" aria-label="Project-scoped AI prompt composer">
  <label class="sectiontitle" for="aiPrompt">Ask the connected AI about this project</label>
  <textarea id="aiPrompt" maxlength="1800" aria-keyshortcuts="Control+Enter Meta+Enter" placeholder="Describe a project task or bug. Requires host approval."></textarea>
  <p class="kmj-shortcut" id="composerShortcut">Ctrl+Enter (or ⌘+Enter) asks the connected host AI. Enter adds a new line.</p>
  <div class="kmj-composer-actions">
    <button id="askHostAi" type="button">✧ Send to connected AI</button>
    <button id="queueDevTask" type="button">＋ Queue approved task</button>
    <button id="checkpointHandoff" type="button">↗ Save cross-chat handoff</button>
  </div>
  <p class="note" id="aiChatNotice" role="status">The host controls AI inference and approvals. No task starts merely by opening this interface.</p>
  <p class="note" id="handoffHelp">Long chat? Save a sanitized project checkpoint before opening a new chat. ChatGPT host conversation limits cannot be increased here. A host ACK alone is not proof of a saved checkpoint.</p>
</div>
<footer class="foot"><span>KMJ TECHNO · SECURE BY DESIGN</span><span><strong>Read-only snapshot</strong> · Freshness requires a new tool result</span></footer>
</article>
</main>
<aside class="kmj-inspector" aria-label="Verified project context">
  <div class="kmj-inspector-card">
    <h2>Live evidence</h2>
    <dl><dt>Authorized project</dt><dd id="inspectorProject">Not verified</dd><dt>Device</dt><dd id="inspectorDevice">Not verified</dd><dt>Snapshot</dt><dd id="inspectorSnapshot">Awaiting authenticated result</dd></dl>
    <button class="kmj-inspector-action" type="button" data-target-view="evidence">Review verification →</button>
  </div>
  <div class="kmj-inspector-card">
    <h2>AI connection</h2>
    <dl><dt>Provider / model</dt><dd>Controlled by connected host</dd><dt>Local autonomous coder</dt><dd>Not verified</dd><dt>Permissions</dt><dd>Project-scoped host approvals</dd></dl>
  </div>
  <div class="kmj-inspector-card">
    <h2>Activity</h2>
    <p class="kmj-side-note">Only authenticated job receipts are shown. No invented live percentages.</p>
    <button class="kmj-inspector-action" type="button" data-target-view="work">Review workstream →</button>
  </div>
</aside>
</div>
<script>
(function(){
 "use strict";
 var views=["overview","work","evidence","workspace","devices"];
 var latest=null;
 function text(id,value){var el=document.getElementById(id);if(el)el.textContent=String(value===null||value===undefined?"—":value).slice(0,128);}
 // Project patches are already redacted and bounded by the scoped gateway.
 // Render plain text at that same 24-KiB limit; generic labels stay at 128.
 function patchText(value){
   var el=document.getElementById("workspaceDiff");
   if(el)el.textContent=typeof value==="string"?value.slice(0,24576):"";
 }
 function safeName(value){return typeof value==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(value)?value:"Not provided";}
 function count(value){return Number.isSafeInteger(value)&&value>=0&&value<=1000000?value:null;}
 function stat(value){return value===null?"—":value;}
 function setEvidence(id,valid){text(id,valid===true?"Verified":"Not reported");}
 function tab(view){
   if(view==="devices"&&initialized&&!fleetRequested)requestFleet();
   for(var i=0;i<views.length;i++){
     var name=views[i],active=name===view;
     var t=document.getElementById("tab-"+name);
     var panel=document.getElementById("panel-"+name);
     t.setAttribute("aria-selected",String(active));t.tabIndex=active?0:-1;panel.hidden=!active;
   }
 }
 document.querySelectorAll(".kmj-rail-action[data-target-view],.kmj-inspector-action[data-target-view]").forEach(function(button){
   button.addEventListener("click",function(){
     var view=button.getAttribute("data-target-view");
     if(views.indexOf(view)<0)return;
     tab(view);
     var target=document.getElementById("tab-"+view);
     if(target)target.focus();
     document.querySelectorAll(".kmj-rail-action[data-target-view]").forEach(function(other){
       other.setAttribute("aria-current",String(other.getAttribute("data-target-view")===view?"page":"false"));
     });
   });
 });
 document.querySelectorAll("nav button[data-view]").forEach(function(button){
   button.addEventListener("click",function(){tab(button.getAttribute("data-view"));});
   button.addEventListener("keydown",function(event){
     var position=views.indexOf(button.getAttribute("data-view"));
     var next=event.key==="ArrowRight"?position+1:event.key==="ArrowLeft"?position-1:-1;
     if(next===-1)return;
     event.preventDefault();var view=views[(next+views.length)%views.length];
     tab(view);document.getElementById("tab-"+view).focus();
   });
 });
 function renderProcessMetrics(metrics){
   var fields=["uptimeSeconds","cpuUserMs","cpuSystemMs","rssBytes","heapUsedBytes","heapTotalBytes"];
   var okay=metrics&&metrics.scope==="DEDICATED_AGENT_PROCESS"&&
     fields.every(function(key){return Number.isSafeInteger(metrics[key])&&metrics[key]>=0;})&&
     metrics.heapUsedBytes<=metrics.heapTotalBytes;
   document.getElementById("processMetricsPanel").hidden=!okay;
   text("processMetricsNotice",okay?"Current process snapshot · CPU times since start, not CPU load or child jobs.":"Dedicated agent counters not verified.");
   text("processRss",okay?(metrics.rssBytes/1048576).toFixed(1)+" MiB":"—");
   text("processHeap",okay?(metrics.heapUsedBytes/1048576).toFixed(1)+" / "+(metrics.heapTotalBytes/1048576).toFixed(1)+" MiB":"—");
   text("processUserCpu",okay?(metrics.cpuUserMs/1000).toFixed(2)+" s":"—");
   text("processSystemCpu",okay?(metrics.cpuSystemMs/1000).toFixed(2)+" s":"—");
   text("processUptime",okay?metrics.uptimeSeconds+" s":"—");
 }
 function renderWorkers(workers){
   var kinds=["gate","repair","githubCiWatch","localDraft","coding"];
   var labels=["Quality gates","Repair","GitHub CI watch","Local draft","Coding"];
   var okay=workers&&workers.source==="AUTHORIZED_AGENT_WORKER_HANDLES"&&
     workers.status==="AVAILABLE"&&Array.isArray(workers.items)&&workers.items.length===5&&
     workers.items.every(function(item,index){
       return item&&item.kind===kinds[index]&&typeof item.configured==="boolean"&&typeof item.loopStarted==="boolean";
     });
   renderProcessMetrics(okay?workers.processMetrics:null);
   text("workerNotice",okay?"Observed worker-loop handles only; active inference and task completion not verified.":"Worker handles not verified.");
   for(var i=0;i<5;i++){
     var row=document.getElementById("worker-"+i);
     row.hidden=!okay;
     if(!okay)continue;
     var item=workers.items[i];
     text("worker-title-"+i,labels[i]);
     var state=item.loopStarted?(item.configured?"Handle started":"Handle/config mismatch"):item.configured?"Configured only":"Not configured";
     if(item.kind==="coding"&&item.nativeModelFabric!==undefined){
       var native=item.nativeModelFabric, readiness="not verified";
       if(native&&native.evidence==="CACHED_OBSERVATION_ONLY"&&native.liveInferenceVerified===false){
         if(native.readiness==="NOT_AUTHORIZED")readiness="not authorized";
         else if(native.readiness==="NOT_INSTRUMENTED")readiness="not instrumented";
         else if(item.configured&&item.loopStarted){
           if(native.readiness==="FREE_ADMISSION_CACHED")readiness="free admission cached";
           else if(native.readiness==="BUSY")readiness="busy (cached observation)";
         }
       }
       state+=" · ModelFabric: "+readiness+"; live inference not verified";
     }
     text("worker-state-"+i,state);
   }
 }
 // Read-only test file discovery via existing authorized project_tree.
 var testTreeEntries=[],testTreeEpoch=0,testTreeSerial=0,testTreePending=null;
 var testTreeReady=false,testTreeTruncated=false,testTreePage=0;
 function testTreeScope(){
   if(!latest||!validFleetId(latest.device)||!validFleetId(latest.project))return null;
   return {device:latest.device,project:latest.project};
 }
 function safeTestTreePath(path){
   return typeof path==="string"&&path.length>6&&path.length<=512&&
     /^tests\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+){0,3}$/.test(path)&&
     path.split("/").every(function(part){
       return part!=="."&&part!==".."&&part!==".git"&&
         part!==".ssh"&&!part.startsWith(".env");
     });
 }
 function testFileCandidate(path){
   return /(?:^|\/)(?:test_[A-Za-z0-9_.-]+\.py|[A-Za-z0-9_.-]+\.(?:test|spec)\.(?:[cm]?js|jsx|ts|tsx)|[A-Za-z0-9_.-]+(?:_test|Test)\.(?:cpp|cc|cxx|php)|CTestTestfile\.cmake)$/i.test(path);
 }
 function showTestTreePage(){
   var scope=testTreeScope(),filter=document.getElementById("qaTestFilter");
   var query=typeof filter.value==="string"?filter.value.slice(0,128).toLowerCase():"";
   var matches=testTreeEntries.filter(function(path){return path.toLowerCase().indexOf(query)>=0;});
   var pages=Math.ceil(matches.length/12);
   testTreePage=Math.max(0,Math.min(testTreePage,Math.max(0,pages-1)));
   var start=testTreePage*12,chosen=matches.slice(start,start+12);
   document.getElementById("qaTestDiscover").disabled=!initialized||!scope||!!testTreePending;
   filter.disabled=!testTreeReady||!!testTreePending;
   document.getElementById("qaTestPrev").disabled=!testTreeReady||testTreePage===0;
   document.getElementById("qaTestNext").disabled=!testTreeReady||testTreePage+1>=pages;
   text("qaTestPage",pages?(testTreePage+1)+" / "+pages:"—");
   for(var i=0;i<12;i++){
     var row=document.getElementById("qa-test-file-"+i);
     row.hidden=!chosen[i];row.textContent=chosen[i]||"";
   }
   text("qaTestDiscoverStatus",testTreePending?"Reading authorized test file tree...":
     testTreeReady?
       (matches.length?(start+1)+"–"+(start+chosen.length)+" of "+matches.length+
         " matching test files":"No matching test files")+
       (testTreeTruncated?" · partial project tree":" · bounded project tree"):
       "Choose an authorized project to discover test files.");
 }
 function resetTestTree(){
   testTreeEpoch++;
   testTreeEntries=[];testTreeReady=false;testTreeTruncated=false;testTreePage=0;
   document.getElementById("qaTestFilter").value="";
   showTestTreePage();
 }
 document.getElementById("qaTestDiscover").addEventListener("click",function(){
   var scope=testTreeScope();
   if(!initialized||!scope||testTreePending)return;
   testTreeEntries=[];testTreeReady=false;testTreePage=0;
   var id="qa-tree-"+(++testTreeSerial);
   testTreePending={id:id,scope:scope,epoch:testTreeEpoch};
   showTestTreePage();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:"project_tree",
     arguments:{device:scope.device,project:scope.project,path:"tests",maxDepth:3,maxEntries:200}
   }},"*");
 });
 document.getElementById("qaTestFilter").addEventListener("input",function(){
   if(!testTreeReady||testTreePending)return;
   testTreePage=0;showTestTreePage();
 });
 document.getElementById("qaTestPrev").addEventListener("click",function(){
   if(this.disabled)return;
   testTreePage--;showTestTreePage();
 });
 document.getElementById("qaTestNext").addEventListener("click",function(){
   if(this.disabled)return;
   testTreePage++;showTestTreePage();
 });
 function receiveTestTreeReply(message){
   if(!testTreePending||message.id!==testTreePending.id)return false;
   var request=testTreePending;testTreePending=null;
   var scope=testTreeScope();
   if(request.epoch!==testTreeEpoch||!scope||scope.device!==request.scope.device||
      scope.project!==request.scope.project){
     showTestTreePage();return true;
   }
   var report=!message.error&&message.result&&!message.result.isError?
     message.result.structuredContent:null;
   var valid=report&&report.path==="tests"&&report.maxDepth===3&&
     report.maxEntries===200&&typeof report.truncated==="boolean"&&
     Array.isArray(report.entries)&&report.entries.length<=200;
   var files=[],seen={};
   if(valid){
     for(var i=0;i<report.entries.length;i++){
       var entry=report.entries[i];
       if(!entry||!safeTestTreePath(entry.path)||
          !Number.isSafeInteger(entry.depth)||entry.depth<0||entry.depth>3||
          ["file","directory","dir"].indexOf(entry.type)<0||
          Object.prototype.hasOwnProperty.call(seen,entry.path)){
         valid=false;break;
       }
       seen[entry.path]=true;
       if(entry.type==="file"&&testFileCandidate(entry.path))files.push(entry.path);
     }
   }
   testTreeEntries=valid?files:[];
   testTreeReady=!!valid;
   testTreeTruncated=valid&&report.truncated;
   showTestTreePage();
   if(!valid)text("qaTestDiscoverStatus","Test file tree unavailable or invalid; no test result inferred.");
   return true;
 }
 // Only explicitly selected, administrator-approved test/check profiles.
 // The host independently authorizes exact-head checkout and execution.
 var qaProfiles=[],qaSelected=null,qaEpoch=0,qaSerial=0;
 var qaProfilePending=null,qaRunPending=null,qaAttempt=null;
 function qaScope(){
   if(!latest||!validFleetId(latest.device)||!validFleetId(latest.project))return null;
   return {device:latest.device,project:latest.project};
 }
 function qaButtons(){
   var usable=!!qaScope()&&initialized===true;
   document.getElementById("qaProfileLoad").disabled=!usable||!!qaProfilePending||!!qaRunPending||!!qaAttempt;
   for(var i=0;i<6;i++){
     var profile=qaProfiles[i],button=document.getElementById("qaProfile-"+i);
     button.hidden=!profile;
     button.disabled=!profile||!usable||!!qaProfilePending||!!qaRunPending||!!qaAttempt;
     button.textContent=profile?profile.command+":"+profile.variant:"";
     button.setAttribute("aria-pressed",profile===qaSelected?"true":"false");
   }
   document.getElementById("qaRunIsolated").disabled=
     !usable||!qaSelected||!!qaProfilePending||!!qaRunPending||!!qaAttempt||
     typeof window.crypto?.randomUUID!=="function";
 }
 function resetQaProfile(){
   qaEpoch++;qaProfiles=[];qaSelected=null;qaAttempt=null;
   document.getElementById("qaRunReceipt").textContent="";
   text("qaProfileStatus","Select a project to inspect its QA profiles.");
   text("qaRunStatus",qaRunPending?
     "Previous QA action may have taken effect; verify the host independently.":
     "No QA run requested.");
   qaButtons();
 }
 document.getElementById("qaProfileLoad").addEventListener("click",function(){
   var scope=qaScope();
   if(!initialized||!scope||qaProfilePending||qaRunPending||qaAttempt)return;
   var id="qa-profile-"+(++qaSerial);
   qaProfilePending={id:id,scope:scope,epoch:qaEpoch};
   qaProfiles=[];qaSelected=null;
   text("qaProfileStatus","Reading approved host profiles...");
   qaButtons();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:"list_project_commands",arguments:scope
   }},"*");
 });
 for(var qaProfileIndex=0;qaProfileIndex<6;qaProfileIndex++){
   (function(index){
     document.getElementById("qaProfile-"+index).addEventListener("click",function(){
       if(document.getElementById("qaProfile-"+index).disabled||!qaProfiles[index]||
          qaRunPending||qaAttempt)return;
       qaSelected=qaProfiles[index];
       text("qaProfileStatus","Selected "+qaSelected.command+":"+qaSelected.variant+".");
       qaButtons();
     });
   })(qaProfileIndex);
 }
 function qaReceiveProfiles(message){
   if(!qaProfilePending||message.id!==qaProfilePending.id)return false;
   var request=qaProfilePending;
   qaProfilePending=null;
   var scope=qaScope();
   if(request.epoch!==qaEpoch||!scope||scope.device!==request.scope.device||
      scope.project!==request.scope.project){qaButtons();return true;}
   var data=!message.error&&message.result&&!message.result.isError?
     message.result.structuredContent:null;
   var valid=data&&Array.isArray(data.commands)&&data.commands.length<=64;
   var chosen=[],seen={};
   if(valid){
     for(var i=0;i<data.commands.length;i++){
       var command=data.commands[i];
       if(!command||typeof command.id!=="string"||
         !/^[A-Za-z0-9_-]{1,64}$/.test(command.id)||
         !Array.isArray(command.variants)||command.variants.length>16){
         valid=false;break;
       }
       if(command.risk!=="TEST"||command.approvalRequired!==false||
          ["build","test"].indexOf(command.category)<0)continue;
       for(var j=0;j<command.variants.length;j++){
         var variant=command.variants[j];
         if(variant!=="test"&&variant!=="check")continue;
         var key=command.id+":"+variant;
         if(Object.prototype.hasOwnProperty.call(seen,key)){valid=false;break;}
         seen[key]=true;
         if(chosen.length<6)chosen.push({
           command:command.id,variant:variant,category:command.category
         });
       }
       if(!valid)break;
     }
   }
   qaProfiles=valid?chosen:[];qaSelected=null;
   text("qaProfileStatus",valid?
     (chosen.length?chosen.length+" approved QA profile(s); select one.":
       "No eligible approved test/check profile."):
     "Profile list invalid or unavailable; no execution allowed.");
   qaButtons();return true;
 }
 function qaSend(stage,name,args){
   var id="qa-run-"+(++qaSerial);
   qaRunPending={id:id,stage:stage,attempt:qaAttempt};
   qaButtons();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:name,arguments:args
   }},"*");
 }
 document.getElementById("qaRunIsolated").addEventListener("click",function(){
   var scope=qaScope();
   if(!initialized||!scope||!qaSelected||qaProfilePending||qaRunPending||qaAttempt||
      typeof window.crypto?.randomUUID!=="function")return;
   var token=window.crypto.randomUUID();
   if(typeof token!=="string"||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)){
     text("qaRunStatus","Secure request ID unavailable; no command sent.");
     return;
   }
   var suffix=token.replace(/-/g,"");
   qaAttempt={scope:scope,profile:qaSelected,epoch:qaEpoch,
     laneId:"qa-"+suffix.slice(0,20),requestKey:"mission-qa-"+suffix};
   document.getElementById("qaRunReceipt").textContent="";
   text("qaRunStatus","Verifying the local exact Git HEAD...");
   qaSend("head","git_log",{device:scope.device,project:scope.project,limit:1});
 });
 function qaReceiveRun(message){
   if(!qaRunPending||message.id!==qaRunPending.id)return false;
   var pending=qaRunPending;
   qaRunPending=null;
   var attempt=pending.attempt,scope=qaScope();
   if(!qaAttempt||qaAttempt!==attempt||attempt.epoch!==qaEpoch||!scope||
      scope.device!==attempt.scope.device||scope.project!==attempt.scope.project){
     text("qaRunStatus","Old-scope QA result unverified; inspect host jobs and lanes.");
     qaButtons();return true;
   }
   var data=!message.error&&message.result&&!message.result.isError?
     message.result.structuredContent:null;
   if(pending.stage==="head"){
     var match=typeof data?.log==="string"&&data.log.length<=2048?
       /^([a-f0-9]{40})\t[^\r\n]{1,1995}\r?\n?$/.exec(data.log):null;
     if(!match){
       text("qaRunStatus","Exact HEAD unverified; no checkout or job requested.");
       qaButtons();return true;
     }
     attempt.head=match[1];
     text("qaRunStatus","Requesting an explicitly approved isolated checkout...");
     qaSend("prepare","worktree_lane_prepare",{
       device:scope.device,project:scope.project,laneId:attempt.laneId,
       expectedHead:attempt.head,approveLocalGitCheckout:true
     });
     return true;
   }
   if(pending.stage==="prepare"){
     if(!data||data.device!==scope.device||data.project!==scope.project||
        data.laneId!==attempt.laneId||data.head!==attempt.head||
        data.dirty!==false||data.reused!==false){
       text("qaRunStatus","Isolated lane unavailable or unverified; no QA job requested.");
       qaButtons();return true;
     }
     text("qaRunStatus","Isolated lane verified; requesting the approved QA profile...");
     qaSend("run","ide_run_project_task",{
       device:scope.device,project:scope.project,
       command:attempt.profile.command,variant:attempt.profile.variant,
       laneId:attempt.laneId,expectedHead:attempt.head,
       requestKey:attempt.requestKey,waitMs:0
     });
     return true;
   }
   // Require the exact approved command identity, not merely an arbitrary
   // job whose label shares the isolated lane and pinned Git HEAD suffix.
   var expectedGate="command:"+attempt.profile.command+":"+
     attempt.profile.variant+":"+attempt.profile.category+
     "@"+attempt.laneId+"#"+attempt.head;
   var accepted=data&&validFleetId(data.job)&&data.gate===expectedGate&&
     data.evidenceScope==="LOCAL_RUNNER_AND_UNTRUSTED_PROJECT_OUTPUT"&&
     data.approvalOrDeploymentProven===false&&receiptStates.indexOf(data.state)>=0;
   if(!accepted){
     text("qaRunStatus","Job outcome unverified; inspect isolated jobs before retry.");
     qaButtons();return true;
   }
   document.getElementById("qaRunReceipt").textContent=[
     "Approved profile: "+attempt.profile.command+":"+attempt.profile.variant,
     "Isolated head: "+attempt.head,"Runner job: "+data.job,
     "Runner state: "+data.state,"Not a release approval."
   ].join("\n");
   text("qaRunStatus",terminalReceiptStates.indexOf(data.state)>=0?
     "Terminal runner receipt received; tests need independent review.":
     "Authorized job submitted; inspect its receipt to verify completion.");
   qaButtons();return true;
 }
 // Release receipt controls: the host retains all owner and scope checks.
 var releaseReceiptSerial=0,releaseReceiptPending=null;
 function releaseReceiptScope(){
   if(!latest)return null;
   if(latest.device==="kmj-codebridge-elite"&&latest.project==="kmj-codebridge")return "codebridge";
   if(latest.device==="kmj-elite-main-platform"&&latest.project==="kmj-main-platform")return "main-platform";
   return null;
 }
 function releaseReceiptKeyValid(key){
   return typeof key==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(key);
 }
 function releaseReceiptControls(){
   var key=document.getElementById("releaseReceiptKey");
   key.disabled=!initialized||!releaseReceiptScope()||!!releaseReceiptPending;
   document.getElementById("releaseReceiptRead").disabled=key.disabled||!releaseReceiptKeyValid(key.value);
 }
 function resetReleaseReceipt(){
   releaseReceiptPending=null;
   document.getElementById("releaseReceiptKey").value="";
   text("releaseReceiptRevision","Not verified");
   text("releaseReceiptStatus",releaseReceiptScope()?
     "Enter an existing request key. No deployment is inferred.":
     "Release intent lookup is not supported for this project.");
   releaseReceiptControls();
 }
 function readReleaseReceipt(){
   var projectId=releaseReceiptScope(),requestKey=document.getElementById("releaseReceiptKey").value;
   if(!initialized||!projectId||releaseReceiptPending||!releaseReceiptKeyValid(requestKey))return;
   var id="release-receipt-"+(++releaseReceiptSerial);
   releaseReceiptPending={id:id,projectId:projectId,requestKey:requestKey};
   text("releaseReceiptRevision","Not verified");
   text("releaseReceiptStatus","Reading owner-scoped request...");
   releaseReceiptControls();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:"release_status",arguments:{projectId:projectId,requestKey:requestKey}
   }},"*");
 }
 function receiveReleaseReceipt(message){
   if(!releaseReceiptPending||message.id!==releaseReceiptPending.id)return false;
   var request=releaseReceiptPending;releaseReceiptPending=null;
   releaseReceiptControls();
   text("releaseReceiptRevision","Not verified");
   if(releaseReceiptScope()!==request.projectId)return true;
   var data=!message.error&&message.result&&!message.result.isError?message.result.structuredContent:null;
   if(!data||data.authorization!=="NONE"||data.execution!=="NOT_PERFORMED"||data.liveStatus!=="UNVERIFIED"){
     text("releaseReceiptStatus","Receipt unavailable, denied or invalid. Deployment unverified.");
     return true;
   }
   if(data.state==="REQUEST_NOT_FOUND"){
     text("releaseReceiptStatus","No matching scoped request found. Deployment unverified.");
     return true;
   }
   var intent=data.intent;
   if(data.state!=="REQUEST_RECORDED"||!intent||intent.projectId!==request.projectId||
      intent.requestKey!==request.requestKey||typeof intent.revision!=="string"||
      !/^[a-f0-9]{40}$/.test(intent.revision)){
     text("releaseReceiptStatus","Receipt not correlated. Deployment unverified.");
     return true;
   }
   text("releaseReceiptRevision",intent.revision);
   text("releaseReceiptStatus","Exact-source intent recorded. Approval, execution and LIVE unverified.");
   return true;
 }
 document.getElementById("releaseReceiptRead").addEventListener("click",readReleaseReceipt);
 document.getElementById("releaseReceiptKey").addEventListener("input",function(){
   text("releaseReceiptRevision","Not verified");
   text("releaseReceiptStatus","Enter an existing request key. No deployment is inferred.");
   releaseReceiptControls();
 });
 // End release receipt controls.
 var receiptItems=[],receiptEpoch=0,receiptSerial=0,receiptPending=null;
 var receiptStates=["queued","running","succeeded","failed","cancelled","timed_out","interrupted"];
 var terminalReceiptStates=["succeeded","failed","cancelled","timed_out","interrupted"];
 function receiptGate(value){
   return typeof value==="string"&&value.length<=128&&/^[A-Za-z0-9_.:-]{1,100}(?:@[A-Za-z0-9][A-Za-z0-9_-]{0,47})?(?:#[a-f0-9]{40})?$/.test(value);
 }
 function receiptScope(){
   if(!latest||!validFleetId(latest.device)||!validFleetId(latest.project))return null;
   return {device:latest.device,project:latest.project};
 }
 function receiptControls(){
   for(var i=0;i<6;i++){
     document.getElementById("activity-inspect-"+i).disabled=
       initialized!==true||!!receiptPending||!receiptScope()||!receiptItems[i];
   }
 }
 function resetReceiptView(){
   receiptEpoch++;
   receiptItems=[];
   document.getElementById("qaReceiptDetails").textContent="";
   text("qaReceiptStatus",receiptPending?
     "Previous read pending; result cannot update this snapshot.":
     "Select an authorized job to read its compact result.");
 }
 function inspectReceipt(index){
   var scope=receiptScope(),item=receiptItems[index];
   if(!initialized||receiptPending||!scope||!item)return;
   var id="qa-receipt-"+(++receiptSerial);
   receiptPending={id:id,epoch:receiptEpoch,scope:scope,job:item.id,gate:item.gate};
   document.getElementById("qaReceiptDetails").textContent="";
   text("qaReceiptStatus","Reading scoped runner receipt...");
   receiptControls();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:"ide_job_receipt",arguments:{device:scope.device,project:scope.project,job:item.id,waitMs:0}
   }},"*");
 }
 for(var receiptIndex=0;receiptIndex<6;receiptIndex++){
   (function(index){
     document.getElementById("activity-inspect-"+index).addEventListener("click",function(){
       inspectReceipt(index);
     });
   })(receiptIndex);
 }
 var qaSummaryFields={
   node:["total","suites","passed","failed","cancelled","skipped","todo"],
   phpunit:["total","assertions","passed","failed","errors","skipped","incomplete","risky","warnings","deprecations","notices"],
   ctest:["total","passed","failed"],
   cargo:["passed","failed","ignored","measured","filteredOut"],
   pytest:["passed","failed","skipped","errors","xfailed","xpassed","deselected","subtestsPassed","warnings"]
 };
 function reportTestCounts(data){
   if(data.testSummariesVerified!==false||!Array.isArray(data.testSummaries)||
      data.testSummaries.length>5)return [];
   var result=[],seen=[];
   for(var i=0;i<data.testSummaries.length;i++){
     var summary=data.testSummaries[i];
     if(!summary||!Object.prototype.hasOwnProperty.call(qaSummaryFields,summary.framework)||
        seen.indexOf(summary.framework)>=0)return [];
     seen.push(summary.framework);
     var fields=qaSummaryFields[summary.framework],counts=[];
     for(var j=0;j<fields.length;j++){
       var key=fields[j];
       if(!Object.prototype.hasOwnProperty.call(summary,key))continue;
       var value=summary[key];
       if(!Number.isSafeInteger(value)||value<0||value>9999999)return [];
       counts.push(key+": "+value);
     }
     if(!counts.length)return [];
     result.push(summary.framework+": "+counts.join(" · "));
   }
   return result;
 }
 function receiveReceiptReply(message){
   if(!receiptPending||message.id!==receiptPending.id)return false;
   var request=receiptPending;receiptPending=null;
   var scope=receiptScope();
   if(request.epoch!==receiptEpoch||!scope||scope.device!==request.scope.device||
      scope.project!==request.scope.project){
     text("qaReceiptStatus","Previous job result not shown after snapshot change.");
     receiptControls();return true;
   }
   var data=!message.error&&message.result&&!message.result.isError?message.result.structuredContent:null;
   var valid=data&&data.job===request.job&&data.gate===request.gate&&receiptGate(data.gate)&&
     data.evidenceScope==="LOCAL_RUNNER_AND_UNTRUSTED_PROJECT_OUTPUT"&&
     typeof data.receiptSha256==="string"&&/^[a-f0-9]{64}$/.test(data.receiptSha256)&&
     receiptStates.indexOf(data.state)>=0&&
     data.terminal===(terminalReceiptStates.indexOf(data.state)>=0)&&
     (data.exitCode===null||Number.isSafeInteger(data.exitCode))&&
     data.executionSucceeded===(data.state==="succeeded"&&data.exitCode===0)&&
     data.approvalOrDeploymentProven===false;
   if(!valid){
     text("qaReceiptStatus","Job result unavailable or not correlated. No test success inferred.");
     receiptControls();return true;
   }
   var report=["Profile: "+data.gate,"Runner state: "+data.state,
     "Exit code: "+(data.exitCode===null?"not reported":data.exitCode),
     "Execution succeeded: "+(data.executionSucceeded?"yes":"no"),
     "Receipt SHA-256 (not a signature): "+data.receiptSha256,
     "Log tail truncated: "+(data.truncated===true?"yes":data.truncated===false?"no":"unknown")];
   var counts=reportTestCounts(data);
   report.push("", "Project-reported counts · not independently verified");
   report.push.apply(report,counts.length?counts:["No validated numeric summary in this receipt."]);
   document.getElementById("qaReceiptDetails").textContent=report.join("\n");
   text("qaReceiptStatus",data.terminal?
     "Terminal runner receipt received. Counts remain reported-only.":
     "Job has not finished. Inspect again to read its updated receipt.");
   receiptControls();return true;
 }
 // Convert only human-visible job timestamps. Authenticated receipts and
 // API/CI timestamps remain canonical ISO UTC for exact comparisons.
 function formatIstTimestamp(stamp){
   if(typeof stamp!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/.test(stamp))return null;
   var date=new Date(stamp);
   if(!Number.isFinite(date.getTime())||date.toISOString()!==stamp)return null;
   var fields={};
   new Intl.DateTimeFormat("en-GB",{
     timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit",
     hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"
   }).formatToParts(date).forEach(function(part){
     if(part.type!=="literal")fields[part.type]=part.value;
   });
   if(!/^[0-9]{2}$/.test(fields.day)||!/^[0-9]{2}$/.test(fields.month)||
      !/^[0-9]{4}$/.test(fields.year)||!/^[0-9]{2}$/.test(fields.hour)||
      !/^[0-9]{2}$/.test(fields.minute)||!/^[0-9]{2}$/.test(fields.second))return null;
   return fields.day+fields.month+fields.year+" "+fields.hour+":"+
     fields.minute+":"+fields.second+" IST";
 }
 function renderActivity(activity){
   resetReceiptView();
   var okay=activity&&activity.source==="AUTHORIZED_PROJECT_JOB_RECEIPTS"&&
     activity.status==="AVAILABLE"&&Array.isArray(activity.items)&&activity.items.length<=6;
   text("activityNotice",okay
     ? "Project-scoped job records · "+(activity.hasMore?"More entries available":"Up to six recent entries")
     : "No verified recent project-job receipts available.");
   for(var i=0;i<6;i++){
     var row=document.getElementById("activity-"+i);
     var entry=okay?activity.items[i]:null;
     var displayTime=entry?formatIstTimestamp(entry.at):null;
     var safe=entry&&receiptGate(entry.gate)&&
       ["queued","running","succeeded","failed","cancelled","timed_out","interrupted"].indexOf(entry.state)>=0&&
       displayTime!==null;
     row.hidden=!safe;
     if(!safe){
       text("activity-title-"+i,"");text("activity-time-"+i,"");
       continue;
     }
     row.setAttribute("data-state",entry.state);
     document.getElementById("activity-title-"+i).textContent=entry.gate+" · "+entry.state;
     text("activity-time-"+i,displayTime);
     if(validFleetId(entry.id))receiptItems[i]={id:entry.id,gate:entry.gate};
   }
   receiptControls();
 }
 var aiMessagePending=false;
 var handoffPending=false;
 var refreshPending=null,refreshSerial=0;
 var queuePending=false;
 var queueSerial=0;
 // Preserve the idempotency key across ambiguous host replies to avoid duplicate tasks.
 var queueAttempt=null;
 function submitHostMessage(){
   var el=document.getElementById("aiPrompt");
   var instruction=el&&typeof el.value==="string"?el.value.trim():"";
   var device=latest&&latest.device,project=latest&&latest.project;
   if(!initialized||aiMessagePending||handoffPending){
     text("aiChatNotice","AI chat host is not initialized or a request is pending.");return;
   }
   if(typeof device!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(device)||
      typeof project!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(project)||
      instruction.length<4||instruction.length>1800){
     text("aiChatNotice","Choose an authorized project and enter a valid instruction.");return;
   }
   aiMessagePending=true;
   text("aiChatNotice","Requesting host approval; no task queued yet.");
   window.parent.postMessage({jsonrpc:"2.0",id:2,method:"ui/message",params:{
     role:"user",content:{type:"text",text:
       "Continue authorized KMJ CodeBridge project "+project+" on "+device+
       ". Check real status and available tools before acting. Task: "+instruction+
       ". Use approved project-scoped tools only; no unapproved production cutover or paid cloud inference."+
       " At verified milestones save a sanitized, version-checked compact handoff for lane mission-control; only report saved after readback."}
   }},"*");
 }
 document.getElementById("askHostAi").addEventListener("click",submitHostMessage);
 // The host AI, not this untrusted iframe, decides what verified facts to persist.
 // No automatic transcript capture, unapproved tools/call, or fake checkpoint state.
 document.getElementById("checkpointHandoff").addEventListener("click",function(){
   var device=latest&&latest.device,project=latest&&latest.project;
   if(!initialized||handoffPending||aiMessagePending){
     text("aiChatNotice","Host not ready or an AI request is pending; no checkpoint saved.");return;
   }
   if(typeof device!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(device)||
      typeof project!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(project)){
     text("aiChatNotice","A verified authorized device and project are required; no checkpoint saved.");return;
   }
   handoffPending=true;
   text("aiChatNotice","Asking the connected host to verify and save a compact handoff; not saved yet.");
   window.parent.postMessage({jsonrpc:"2.0",id:5,method:"ui/message",params:{
     role:"user",content:{type:"text",text:
       "Prepare a verified KMJ CodeBridge cross-chat handoff for authorized device "+device+
       " and project "+project+" using stable lane mission-control. Read current project state using multi_chat_sync or chat_workspace_open, including exact Git identity, pending tasks, decisions and blockers. Read the current revision with compact_session_resume, or chat_continuity_read if UNKNOWN_TOOL. Save sanitized bounded facts using compact_session_save with exact expectedRevision and a fresh idempotency requestKey; if unsupported, fall back to chat_continuity_save with summary, next and blockers and the matching legacy revision. Re-read via compact_session_resume or chat_continuity_read to verify persistence. Label all caller-reported or unchecked results unverified. If save/readback is unavailable or denied, explicitly report NOT_SAVED. Return a short new-chat resume instruction using this same device/project/lane. Never capture a raw transcript, pretend ChatGPT context was extended, start jobs, deploy production, bypass approvals or invoke paid cloud AI."}
   }},"*");
 });
 document.getElementById("aiPrompt").addEventListener("keydown",function(event){
   if(event.key!=="Enter"||(!event.ctrlKey&&!event.metaKey)||event.shiftKey||event.isComposing)return;
   event.preventDefault();
   submitHostMessage();
 });
 document.getElementById("refreshProgress").addEventListener("click",function(){
   var device=latest&&latest.device,project=latest&&latest.project;
   if(!initialized||refreshPending){text("progressRefreshNotice","Host unavailable or refresh pending.");return;}
   if(typeof device!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(device)||
      typeof project!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(project)){
     text("progressRefreshNotice","No authorized device/project snapshot.");return;
   }
   var id="progress-refresh-"+(++refreshSerial);
   refreshPending={id:id,device:device,project:project};
   text("progressRefreshNotice","Checking fresh server-authorized progress...");
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:"render_codebridge_status",
     arguments:{device:device,project:project,includeWorkspace:false}
   }},"*");
 });
 document.getElementById("queueDevTask").addEventListener("click",function(){
   var el=document.getElementById("aiPrompt");
   var instruction=el&&typeof el.value==="string"?el.value.trim():"";
   var device=latest&&latest.device,project=latest&&latest.project;
   if(!initialized||queuePending){text("aiChatNotice","Host not ready or task submission pending.");return;}
   if(typeof device!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(device)||
      typeof project!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(project)||
      instruction.length<4||instruction.length>1800){
     text("aiChatNotice","Enter a valid instruction for an authorized project.");return;
   }
   queuePending=true;
   text("aiChatNotice","Requesting permission to enqueue a project-scoped task...");
   if(!queueAttempt||queueAttempt.device!==device||queueAttempt.project!==project||queueAttempt.objective!==instruction){
     queueAttempt={device:device,project:project,objective:instruction,
       key:"mission-ui:"+Date.now()+":"+String(++queueSerial)};
   }
   var key=queueAttempt.key;
   window.parent.postMessage({jsonrpc:"2.0",id:3,method:"tools/call",params:{
     name:"autopilot_enqueue",arguments:{
       device:device,project:project,key:key,objective:instruction,priority:0,dependsOn:[]
     }
   }},"*");
 });
 // Device control only uses account-scoped MCP tools and host-approved actions.
 // No browser-origin restart, enrollment credentials, token storage or shell.
 var fleet=null,selectedFleet=null,fleetPending=false,fleetRequested=false,fleetPage=0;
 var supervisorPending=0,supervisorScope=null,connectPending=false,pairPending=false;
 var supervisorRounds=0,supervisorReplyIds={agent:null,gateway:null};
 var supervisorReceived={agent:false,gateway:false};
 var verifyPending=false,verifyScope=null;
 var hardwareRound=0,hardwareRequest=null;
 function validFleetId(s){return typeof s==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(s);}
 function currentFleetScope(){
   if(!selectedFleet||!Array.isArray(fleet))return null;
   for(var i=0;i<fleet.length;i++){
     var item=fleet[i];
     if(item.device===selectedFleet.device&&item.project===selectedFleet.project)return item;
   }
   return null;
 }
 function showSelected(){
   var scope=currentFleetScope();
   text("fleetSelected",scope?scope.device+" / "+scope.project:"Select an account-authorized device.");
   var total=fleet?fleet.length:0;
   var pageCount=Math.max(1,Math.ceil(total/12));
   fleetPage=Math.max(0,Math.min(fleetPage,pageCount-1));
   for(var i=0;i<12;i++){
     var row=document.getElementById("fleet-device-"+i),entry=fleet&&fleet[fleetPage*12+i];
     row.hidden=!entry;
     row.setAttribute("aria-pressed",String(!!scope&&!!entry&&scope.device===entry.device&&scope.project===entry.project));
     if(entry)text("fleet-device-"+i,entry.device+" / "+entry.project+" · "+entry.status);
   }
   document.getElementById("fleetPrev").disabled=fleetPage===0;
   document.getElementById("fleetNext").disabled=fleetPage>=pageCount-1;
   text("fleetPageInfo",total?
     "Showing "+(fleetPage*12+1)+"–"+Math.min(total,(fleetPage+1)*12)+" of "+total+
     " authorized entries":"No authorized entries reported");
 }
 function renderFleet(data){
   if(!data||!Array.isArray(data.devices)||data.devices.length>128)return false;
   var unique={},valid=[];
   for(var i=0;i<data.devices.length;i++){
     var x=data.devices[i];
     if(!x||!validFleetId(x.device)||!validFleetId(x.project)||
        typeof x.status!=="string"||!/^[A-Z][A-Z0-9_]{1,63}$/.test(x.status)||
        (x.connectionState!==undefined&&x.connectionState!==null&&
        (typeof x.connectionState!=="string"||!/^(online|offline|stale|never_seen|unknown)$/.test(x.connectionState))))return false;
     var key=x.device+"/"+x.project;
     if(unique[key])return false;unique[key]=true;
     // An absent connectionState is a legitimate unregistered/offline device;
     // never turn missing data into a fabricated online connection.
     valid.push({device:x.device,project:x.project,status:x.status,
       connectionState:x.connectionState===undefined||x.connectionState===null?"unknown":x.connectionState});
   }
   fleet=valid;
   if(!currentFleetScope()){
     selectedFleet=null;
     if(latest&&validFleetId(latest.device)&&validFleetId(latest.project)){
       for(var j=0;j<valid.length;j++){
         if(valid[j].device===latest.device&&valid[j].project===latest.project){selectedFleet=valid[j];break;}
       }
     }
   }
   // Keep the selected authorized device visible after a fresh snapshot.
   var existing=currentFleetScope();
   if(existing){
     selectedFleet=existing;
     fleetPage=Math.floor(valid.indexOf(existing)/12);
   }else fleetPage=0;
   var ready=valid.filter(function(e){return e.status==="READY"&&e.connectionState==="online";}).length;
   text("fleetReady",ready);text("fleetAttention",valid.length-ready);
   text("fleetKnown",valid.length);
   text("fleetNotice",valid.length+" authorized entries reported. Use the device pages below to select an authorized device. Snapshot only.");
   showSelected();
   return true;
 }
 function requestFleet(){
   if(!initialized||fleetPending){text("fleetNotice","Host is unavailable or a check is already pending.");return;}
   fleetPending=true;fleetRequested=true;
   text("fleetNotice","Checking authenticated account device grants...");
   window.parent.postMessage({jsonrpc:"2.0",id:6,method:"tools/call",params:{
     name:"connection_overview",arguments:{}
   }},"*");
 }
 function clearSupervisor(){
   supervisorScope=null;supervisorPending=0;
   hardwareRequest=null;
   text("fleetHardwareState","UNKNOWN");text("fleetHardwareDetail","No verified hardware snapshot for this selection.");
   supervisorReplyIds={agent:null,gateway:null};
   supervisorReceived={agent:false,gateway:false};
   text("fleetAgentState","UNKNOWN");text("fleetGatewayState","UNKNOWN");
   text("fleetSupervisorDetail","No verified Supervisor status for this selection.");
 }
 for(var fleetIndex=0;fleetIndex<12;fleetIndex++){
   (function(index){
     document.getElementById("fleet-device-"+index).addEventListener("click",function(){
       var entry=fleet&&fleet[fleetPage*12+index];
       if(!entry||supervisorPending||verifyPending)return;
       selectedFleet=entry;clearSupervisor();showSelected();
       text("fleetActionNotice","Selected authorized device. Check Supervisor or request Connect / Repair.");
     });
   })(fleetIndex);
 }
 for(var delta=-1;delta<=1;delta+=2){
   (function(step){
     document.getElementById(step<0?"fleetPrev":"fleetNext").addEventListener("click",function(){
       if(!Array.isArray(fleet)||supervisorPending||verifyPending)return;
       var pages=Math.max(1,Math.ceil(fleet.length/12));
       var next=fleetPage+step;
       if(next<0||next>=pages)return;
       fleetPage=next;showSelected();
     });
   })(delta);
 }
 document.getElementById("refreshFleet").addEventListener("click",requestFleet);
 document.getElementById("openDevices").addEventListener("click",function(){tab("devices");});
 function checkSupervisor(){
   var scope=currentFleetScope();
   if(!initialized||!scope||supervisorPending||verifyPending||fleetPending||connectPending||pairPending){
     text("fleetActionNotice","Wait for the current authorized device verification before checking Supervisor.");return;
   }
   supervisorScope={device:scope.device,project:scope.project};
   supervisorPending=2;
   // New RPC ids after the first round prevent late replies from an earlier
   // device check from being mistaken for this round's service evidence.
   var firstId=supervisorRounds===0?7:12+2*(supervisorRounds-1);
   supervisorRounds++;
   supervisorReplyIds={agent:firstId,gateway:firstId+1};
   supervisorReceived={agent:false,gateway:false};
   text("fleetAgentState","CHECKING");text("fleetGatewayState","CHECKING");
   text("fleetSupervisorDetail","Checking allowlisted agent and gateway service status; no restart.");
   for(var i=0;i<2;i++){
     var service=i===0?"agent":"gateway";
     window.parent.postMessage({jsonrpc:"2.0",id:i===0?supervisorReplyIds.agent:supervisorReplyIds.gateway,method:"tools/call",params:{
       name:"supervisor_status",arguments:{device:scope.device,project:scope.project,service:service}
     }},"*");
   }
 }
 document.getElementById("checkSupervisor").addEventListener("click",checkSupervisor);
 document.getElementById("checkHardware").addEventListener("click",function(){
   var scope=currentFleetScope();
   if(!initialized||!scope||hardwareRequest||supervisorPending||verifyPending||fleetPending||connectPending||pairPending){
     text("fleetActionNotice","Select an authorized device and finish the current check first.");return;
   }
   hardwareRequest={id:"hardware-"+(++hardwareRound),device:scope.device,project:scope.project};
   text("fleetHardwareState","CHECKING");
   text("fleetHardwareDetail","Requesting authenticated read-only hardware facts; no service changes.");
   window.parent.postMessage({jsonrpc:"2.0",id:hardwareRequest.id,method:"tools/call",params:{
     name:"supervisor_device_status",arguments:{device:scope.device,project:scope.project}
   }},"*");
 });
 function hostConnect(kind){
   var scope=kind==="pair"?null:currentFleetScope();
   if(!initialized||connectPending||pairPending||verifyPending||aiMessagePending||handoffPending||(kind!=="pair"&&!scope)){
     text("fleetActionNotice","Host not ready; refresh the fleet and select an authorized device.");return;
   }
   var body;
   if(kind==="pair"){
     pairPending=true;
     body="Start KMJ CodeBridge official one-click NEW DEVICE pairing workflow through kmjtechno.com owner-authorized HTTPS browser approval only. Check existing device grants first; avoid duplicate enrollment. Offer a single reviewed signed installer/launcher when a first local action is required. No GitHub login or private token copying. Never silently create a device, disable HMAC/ACL, or run arbitrary shell. Report explicit remaining owner approval; verify account grant plus new authenticated heartbeat before READY.";
   }else{
     // A READY connection needs a fresh owner-scoped read, not a restart.
     // A subsequent authenticated service check stays read-only.
     if(scope.status==="READY"&&scope.connectionState==="online"){
       verifyPending=true;verifyScope={device:scope.device,project:scope.project};
       text("fleetActionNotice","Rechecking current account grant; no restart or enrollment...");
       window.parent.postMessage({jsonrpc:"2.0",id:11,method:"tools/call",params:{
         name:"connection_overview",arguments:{expectedDevice:scope.device,expectedProject:scope.project}
       }},"*");
       return;
     }
     connectPending=true;
     body="One-click KMJ CodeBridge CONNECT/REPAIR for account-authorized device "+scope.device+" project "+scope.project+". First check connection_overview, connection_doctor, then supervisor_status for agent and gateway. If already READY, do not restart anything. If offline, use only existing allowlisted fixed service recovery when supported with verified process identity, no active jobs, approval and HMAC/ACL gates. supervisor_restart is permissible ONLY when that exact allowlisted device/service explicitly reports restart supported and owner policy approves. Never use arbitrary shell, create duplicate agents, rotate credentials, bypass OAuth or ask for GitHub login. For unreachable devices identify the ONE local signed launcher or browser approval required. After any action repeat account-grant+fresh-heartbeat+Supervisor checks and report PASS only with those receipts; otherwise BLOCKED.";
   }
   text("fleetActionNotice","Owner workflow requested through host. Connection/service outcome NOT VERIFIED.");
   window.parent.postMessage({jsonrpc:"2.0",id:kind==="pair"?10:9,method:"ui/message",params:{
     role:"user",content:{type:"text",text:body}
   }},"*");
 }
 document.getElementById("connectDevice").addEventListener("click",function(){hostConnect("connect");});
 document.getElementById("beginPairing").addEventListener("click",function(){hostConnect("pair");});

 var selectedWorkspaceFiles=[];
 var snapshotWorkspaceFiles=[];
 var workspacePage=0,workspaceTreeAvailable=false,workspaceTreeTruncated=false;
 var selectedPatch=null;
 var editorPath=null,editorBase=null,editorPreview=null,editorRequest=null;
 var editorEpoch=0,editorSerial=0;
 var editorLimit=32768,fragmentLimit=4096;
 var batchEntries=[],batchRequest=null,batchEpoch=0,batchSerial=0;
 function editorElement(id){return document.getElementById(id);}
 function editorScope(){
   if(!editorPath||selectedWorkspaceFiles.indexOf(editorPath)<0||!latest||
      !validFleetId(latest.device)||!validFleetId(latest.project))return null;
   return {device:latest.device,project:latest.project,path:editorPath};
 }
 function safeEditorPath(path){
   return typeof path==="string"&&path.length>0&&path.length<=512&&
     !path.startsWith("/")&&!/[\\:\x00-\x1f\x7f]/.test(path)&&
     path.split("/").every(function(part){
       return part.length>0&&!/^(?:\.\.?|\.git|\.env(?:\..*)?|\.ssh|node_modules|\.codebridge-.*)$/i.test(part)&&!/[<>]/.test(part);
     });
 }
 function editorBytes(value){
   try{return new TextEncoder().encode(value).length;}catch(_){return null;}
 }
 function editorControls(){
   var ready=initialized===true&&!editorRequest&&!batchRequest&&!!editorScope();
   var editable=ready&&editorBase&&editorBase.redacted===false;
   editorElement("workspaceLoadFile").disabled=!ready;
   editorElement("workspaceOldText").disabled=!editable;
   editorElement("workspaceNewText").disabled=!editable;
   editorElement("workspacePreviewEdit").disabled=!editable;
   editorElement("workspaceApplyEdit").disabled=!(editable&&editorPreview&&!batchEntries.length);
   batchControls();
 }
 function clearEditorPreview(){
   editorPreview=null;
   editorElement("workspaceEditorPreviewPanel").hidden=true;
   editorElement("workspaceEditorPreview").textContent="";
 }
 function clearEditorData(){
   editorBase=null;
   clearEditorPreview();
   editorElement("workspaceEditorBody").hidden=true;
   editorElement("workspaceEditorOriginal").textContent="";
   editorElement("workspaceOldText").value="";
   editorElement("workspaceNewText").value="";
 }
 function selectEditorFile(path){
   editorEpoch++;
   editorPath=safeEditorPath(path)?path:null;
   clearEditorData();
   editorElement("workspaceEditorPath").textContent=editorPath||"Select a file from the authorized snapshot.";
   text("workspaceEditorStatus",editorRequest?
     "Previous request pending; its reply cannot update this selection.":
     editorPath?"Load the selected file to read its current version.":"No file loaded.");
   editorControls();
 }
 function editorSend(phase,scope,args,extra){
   var id="workspace-editor-"+(++editorSerial);
   editorRequest={id:id,phase:phase,scope:scope,epoch:editorEpoch,extra:extra||null};
   editorControls();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:phase==="write"?"edit_file":"read_file",arguments:args
   }},"*");
 }
 function validEditorRead(data,path){
   return data&&data.path===path&&typeof data.content==="string"&&
     data.content.length<=editorLimit&&Number.isSafeInteger(data.bytes)&&data.bytes>=0&&data.bytes<=editorLimit&&
     typeof data.sha256==="string"&&/^[a-f0-9]{64}$/.test(data.sha256)&&
     typeof data.redacted==="boolean"&&
     (data.redacted||editorBytes(data.content)===data.bytes);
 }
 function showEditorRead(data){
   editorBase={content:data.content,sha256:data.sha256,redacted:data.redacted};
   editorElement("workspaceEditorBody").hidden=false;
   editorElement("workspaceEditorOriginal").textContent=data.content;
 }
 editorElement("workspaceLoadFile").addEventListener("click",function(){
   var scope=editorScope();
   if(!initialized||!scope||editorRequest||batchRequest)return;
   clearEditorData();
   text("workspaceEditorStatus","Reading authorized file and version...");
   editorSend("read",scope,scope,null);
 });
 function editorFragmentsChanged(){
   clearEditorPreview();editorControls();
   if(editorBase&&!editorRequest)text("workspaceEditorStatus","Preview the exact replacement before applying.");
 }
 editorElement("workspaceOldText").addEventListener("input",editorFragmentsChanged);
 editorElement("workspaceNewText").addEventListener("input",editorFragmentsChanged);
 editorElement("workspacePreviewEdit").addEventListener("click",function(){
   if(!initialized||editorRequest||batchRequest||!editorScope()||!editorBase||editorBase.redacted)return;
   clearEditorPreview();
   var oldText=editorElement("workspaceOldText").value,newText=editorElement("workspaceNewText").value;
   if(typeof oldText!=="string"||typeof newText!=="string"||!oldText||
      oldText.length>fragmentLimit||newText.length>fragmentLimit||oldText===newText||
      oldText.indexOf(String.fromCharCode(0))>=0||newText.indexOf(String.fromCharCode(0))>=0){
     text("workspaceEditorStatus","Enter a nonempty exact fragment and a different bounded replacement.");editorControls();return;
   }
   var first=editorBase.content.indexOf(oldText);
   if(first<0||editorBase.content.indexOf(oldText,first+1)>=0){
     text("workspaceEditorStatus","Find text must occur exactly once.");editorControls();return;
   }
   var after=editorBase.content.slice(0,first)+newText+editorBase.content.slice(first+oldText.length);
   var bytes=editorBytes(after);
   if(bytes===null||bytes>editorLimit){
     text("workspaceEditorStatus","Proposed file exceeds the editor byte budget.");editorControls();return;
   }
   editorPreview={oldText:oldText,newText:newText,after:after,bytes:bytes,hash:editorBase.sha256};
   editorElement("workspaceEditorPreview").textContent=after;
   editorElement("workspaceEditorPreviewPanel").hidden=false;
   text("workspaceEditorStatus","Preview only. Apply explicitly to request the guarded write.");
   editorControls();
 });
 editorElement("workspaceApplyEdit").addEventListener("click",function(){
   var scope=editorScope(),preview=editorPreview;
   if(!initialized||!scope||editorRequest||batchRequest||batchEntries.length||!editorBase||editorBase.redacted||!preview||
      preview.hash!==editorBase.sha256||preview.oldText!==editorElement("workspaceOldText").value||
      preview.newText!==editorElement("workspaceNewText").value)return;
   // The host still authorizes this explicit action. The existing edit tool
   // independently enforces project grant, write lane, exact hash and policy.
   clearEditorData();
   text("workspaceEditorStatus","Requesting approved write; outcome not verified.");
   editorSend("write",scope,{
     device:scope.device,project:scope.project,path:scope.path,
     expectedHash:preview.hash,oldText:preview.oldText,newText:preview.newText
   },preview);
 });
 function receiveEditorReply(message){
   if(!editorRequest||message.id!==editorRequest.id)return false;
   var request=editorRequest;editorRequest=null;
   var scope=editorScope();
   if(request.epoch!==editorEpoch||!scope||scope.device!==request.scope.device||
      scope.project!==request.scope.project||scope.path!==request.scope.path){
     editorControls();return true;
   }
   var data=!message.error&&message.result&&!message.result.isError?message.result.structuredContent:null;
   if(request.phase==="write"){
     var preview=request.extra;
     if(!data||data.path!==scope.path||data.previous_sha256!==preview.hash||
        typeof data.sha256!=="string"||!/^[a-f0-9]{64}$/.test(data.sha256)||
        data.sha256===preview.hash||data.changed!==true||data.bytes!==preview.bytes){
       text("workspaceEditorStatus","Write not verified. Reload before any retry.");
       editorControls();return true;
     }
     text("workspaceEditorStatus","Write receipt received; verifying fresh readback...");
     editorSend("readback",scope,scope,{hash:data.sha256,after:preview.after});
     return true;
   }
   if(!validEditorRead(data,scope.path)){
     clearEditorData();
     text("workspaceEditorStatus",request.phase==="readback"?
       "Write receipt received; readback not verified. Reload before editing.":
       "File unavailable, oversized or not verified.");
     editorControls();return true;
   }
   if(request.phase==="readback"&&(data.redacted||data.sha256!==request.extra.hash||data.content!==request.extra.after)){
     clearEditorData();
     text("workspaceEditorStatus","Write receipt received; readback differs. Reload before editing.");
     editorControls();return true;
   }
   showEditorRead(data);
   text("workspaceEditorStatus",request.phase==="readback"?"Edit applied and fresh file readback matched.":
     data.redacted?"Redacted file loaded for viewing only.":"Current file loaded. Preview a unique replacement.");
   editorControls();return true;
 }
 // In-memory review only. Nothing enters a write request before an explicit
 // Apply action. A batch is tied to one authenticated snapshot and scope.
 function batchScope(){
   if(!latest||!validFleetId(latest.device)||!validFleetId(latest.project)||
      !workspaceTreeAvailable||!batchEntries.length)return null;
   if(!batchEntries.every(function(entry){
     return entry.device===latest.device&&entry.project===latest.project&&
       safeEditorPath(entry.path)&&snapshotWorkspaceFiles.indexOf(entry.path)>=0;
   }))return null;
   return {device:latest.device,project:latest.project};
 }
 function currentPreview(){
   var scope=editorScope(),preview=editorPreview;
   if(!scope||!editorBase||editorBase.redacted||!preview||
      preview.hash!==editorBase.sha256||
      preview.oldText!==editorElement("workspaceOldText").value||
      preview.newText!==editorElement("workspaceNewText").value)return null;
   return {device:scope.device,project:scope.project,path:scope.path,
     hash:preview.hash,oldText:preview.oldText,newText:preview.newText,
     after:preview.after,bytes:preview.bytes};
 }
 function batchControls(){
   var ready=initialized===true&&!editorRequest&&!batchRequest;
   var preview=ready?currentPreview():null;
   editorElement("workspaceStageEdit").disabled=!preview||
     (batchEntries.length>=4&&!batchEntries.some(function(entry){return entry.path===preview.path;}));
   editorElement("workspaceClearBatch").disabled=!!batchRequest||!batchEntries.length;
   editorElement("workspaceApplyBatch").disabled=!(ready&&batchScope());
   editorElement("workspaceBatchReview").textContent=batchEntries.map(function(entry,index){
     return (index+1)+". "+entry.path+"\nExpected SHA-256: "+entry.hash+
       "\nFind exactly:\n"+entry.oldText+"\nReplace with:\n"+entry.newText;
   }).join("\n\n");
 }
 function resetBatch(){
   batchEpoch++;
   batchEntries=[];
   // Release private draft contents if a new snapshot invalidates a pending
   // request. Keep only its correlation metadata until the reply is consumed.
   if(batchRequest)batchRequest.entries=null;
   text("workspaceBatchStatus",batchRequest?
     "Previous batch request pending; result cannot update this snapshot.":
     "No staged changes.");
 }
 editorElement("workspaceStageEdit").addEventListener("click",function(){
   if(!initialized||editorRequest||batchRequest)return;
   var preview=currentPreview();
   if(!preview)return;
   var alias=preview.path.toLowerCase();
   var existing=batchEntries.findIndex(function(entry){return entry.path.toLowerCase()===alias;});
   if(existing>=0&&batchEntries[existing].path!==preview.path){
     text("workspaceBatchStatus","Ambiguous case-aliased file path; not staged.");return;
   }
   if(existing<0&&batchEntries.length>=4){
     text("workspaceBatchStatus","Four-file review limit reached.");return;
   }
   if(existing>=0)batchEntries[existing]=preview;else batchEntries.push(preview);
   text("workspaceBatchStatus",batchEntries.length+" reviewed file(s) staged; not written.");
   editorControls();
 });
 editorElement("workspaceClearBatch").addEventListener("click",function(){
   if(batchRequest)return;
   batchEntries=[];
   text("workspaceBatchStatus","Staged previews discarded; no write requested.");
   editorControls();
 });
 function sendBatch(phase,scope,entries,args){
   var id="workspace-batch-"+(++batchSerial);
   batchRequest={id:id,phase:phase,scope:scope,entries:entries,epoch:batchEpoch};
   editorControls();
   window.parent.postMessage({jsonrpc:"2.0",id:id,method:"tools/call",params:{
     name:phase==="write"?"write_files_atomic":"read_files_batch",arguments:args
   }},"*");
 }
 editorElement("workspaceApplyBatch").addEventListener("click",function(){
   var scope=batchScope();
   if(!initialized||!scope||editorRequest||batchRequest)return;
   // Freeze reviewed values before clearing the visible draft queue. Neither
   // later input changes nor selection changes can alter the submitted batch.
   var entries=batchEntries.slice();
   batchEntries=[];clearEditorData();
   text("workspaceEditorStatus","Batch requested; reload a file before further editing.");
   text("workspaceBatchStatus","Requesting approved batch write; outcome not verified.");
   sendBatch("write",scope,entries,{
     device:scope.device,project:scope.project,
     changes:entries.map(function(entry){
       return {path:entry.path,content:entry.after,expectedHash:entry.hash};
     })
   });
 });
 function receiveBatchReply(message){
   if(!batchRequest||message.id!==batchRequest.id)return false;
   var request=batchRequest;batchRequest=null;
   if(request.epoch!==batchEpoch||!request.entries||!latest||
      latest.device!==request.scope.device||latest.project!==request.scope.project){
     text("workspaceBatchStatus","Previous batch outcome not shown; reload files to verify.");
     editorControls();return true;
   }
   var entries=request.entries,scope=request.scope;
   var data=!message.error&&message.result&&!message.result.isError?message.result.structuredContent:null;
   if(request.phase==="write"){
     var valid=data&&data.count===entries.length&&Array.isArray(data.changed)&&
       data.changed.length===entries.length&&entries.every(function(entry,index){
         var receipt=data.changed[index];
         return receipt&&receipt.path===entry.path&&receipt.previous_sha256===entry.hash&&
           typeof receipt.sha256==="string"&&/^[a-f0-9]{64}$/.test(receipt.sha256)&&
           receipt.sha256!==entry.hash&&receipt.bytes===entry.bytes&&receipt.changed===true;
       });
     if(!valid){
       text("workspaceBatchStatus","Batch write not verified. Reload every affected file before retrying.");
       editorControls();return true;
     }
     var verifiedEntries=entries.map(function(entry,index){
       return {path:entry.path,after:entry.after,hash:data.changed[index].sha256};
     });
     text("workspaceBatchStatus","Batch receipt received; verifying all files...");
     sendBatch("readback",scope,verifiedEntries,{
       device:scope.device,project:scope.project,
       files:entries.map(function(entry){return {path:entry.path};})
     });
     return true;
   }
   var matched=data&&data.count===entries.length&&Array.isArray(data.files)&&
     data.files.length===entries.length&&entries.every(function(entry,index){
       var file=data.files[index];
       return validEditorRead(file,entry.path)&&!file.redacted&&
         file.sha256===entry.hash&&file.content===entry.after;
     });
   text("workspaceBatchStatus",matched?
     entries.length+" file(s) applied and fresh readback matched.":
     "Batch receipt received; full readback not verified. Reload affected files.");
   editorControls();return true;
 }
 function showAllWorkspaceDiff(){
   selectEditorFile(null);
   for(var i=0;i<12;i++){
     document.getElementById("workspace-file-"+i).setAttribute("aria-pressed","false");
   }
   text("workspaceDiffTitle","Tracked changes");
   patchText(selectedPatch===null?"":selectedPatch||"Working tree has no tracked changes.");
 }
 document.getElementById("showAllDiff").addEventListener("click",showAllWorkspaceDiff);
 function renderSelectedFile(path){
   var selected=selectedWorkspaceFiles.indexOf(path)>=0?path:null;
   for(var i=0;i<12;i++){
     var file=document.getElementById("workspace-file-"+i);
     file.setAttribute("aria-pressed",String(file.getAttribute("data-path")===selected));
   }
   selectEditorFile(selected);
   if(selected===null)return;
   text("workspaceDiffTitle",selected+" · Tracked changes");
   if(selectedPatch===null){
     patchText("");
     return;
   }
   if(!selectedPatch){
     patchText("Working tree has no tracked changes.");
     return;
   }
   var token="diff --git a/"+selected+" b/"+selected;
   var chunks=selectedPatch.split(/(?=^diff --git )/m);
   var selectedPart=null;
   for(var j=0;j<chunks.length;j++){
     if(chunks[j].indexOf(token+String.fromCharCode(10))===0||chunks[j].indexOf(token+String.fromCharCode(13,10))===0){
       selectedPart=chunks[j];break;
     }
   }
   text("workspaceDiffTitle",selected+" · Tracked changes");
   patchText(selectedPart||"No tracked diff for this file in the current bounded snapshot.");
 }
 for(var fileIndex=0;fileIndex<12;fileIndex++){
   (function(index){
     var button=document.getElementById("workspace-file-"+index);
     button.addEventListener("click",function(){
       if(!button.hidden)renderSelectedFile(button.getAttribute("data-path"));
     });
   })(fileIndex);
 }
 function renderWorkspacePage(){
   var filter=document.getElementById("workspaceFileFilter");
   var query=typeof filter.value==="string"?filter.value.slice(0,128).toLowerCase():"";
   var matches=snapshotWorkspaceFiles.filter(function(path){
     return path.toLowerCase().indexOf(query)>=0;
   });
   var pages=Math.ceil(matches.length/12);
   workspacePage=Math.max(0,Math.min(workspacePage,Math.max(0,pages-1)));
   var start=workspacePage*12;
   selectedWorkspaceFiles=matches.slice(start,start+12);
   filter.disabled=!workspaceTreeAvailable;
   document.getElementById("workspacePrev").disabled=!workspaceTreeAvailable||workspacePage===0;
   document.getElementById("workspaceNext").disabled=!workspaceTreeAvailable||workspacePage+1>=pages;
   text("workspacePage",pages?(workspacePage+1)+" / "+pages:"—");
   text("workspaceFilesHint",workspaceTreeAvailable
     ? (matches.length?(start+1)+"–"+(start+selectedWorkspaceFiles.length)+" of "+matches.length:"No matching files")+
       " in snapshot"+(workspaceTreeTruncated?" · partial snapshot":"")
     : "Request includeWorkspace=true for a verified project tree.");
   for(var i=0;i<12;i++){
     var row=document.getElementById("workspace-file-"+i);
     var entry=selectedWorkspaceFiles[i]||null;
     row.hidden=!entry;
     row.setAttribute("data-path",entry||"");
     row.setAttribute("aria-pressed","false");
     // Full bounded path is needed to distinguish similarly named files.
     row.textContent=entry||"";
   }
   showAllWorkspaceDiff();
 }
 document.getElementById("workspaceFileFilter").addEventListener("input",function(){
   if(!workspaceTreeAvailable)return;
   workspacePage=0;renderWorkspacePage();
 });
 document.getElementById("workspacePrev").addEventListener("click",function(){
   if(document.getElementById("workspacePrev").disabled)return;
   workspacePage--;renderWorkspacePage();
 });
 document.getElementById("workspaceNext").addEventListener("click",function(){
   if(document.getElementById("workspaceNext").disabled)return;
   workspacePage++;renderWorkspacePage();
 });
 function renderWorkspace(workspace){
   resetBatch();
   var tree=workspace&&workspace.source==="AUTHORIZED_PROJECT_READS"&&
     workspace.tree&&workspace.tree.status==="AVAILABLE"?workspace.tree:null;
   var diff=workspace&&workspace.source==="AUTHORIZED_PROJECT_READS"&&
     workspace.diff&&workspace.diff.status==="AVAILABLE"?workspace.diff:null;
   var entries=tree&&Array.isArray(tree.entries)?tree.entries.slice(0,48).filter(function(e){
     return e&&e.type==="file"&&typeof e.path==="string"&&e.path.length>0&&e.path.length<513;
   }):[];
   snapshotWorkspaceFiles=entries.map(function(e){return e.path;});
   workspaceTreeAvailable=!!tree&&Array.isArray(tree.entries);
   workspaceTreeTruncated=workspaceTreeAvailable&&(tree.truncated===true||tree.entries.length>48);
   // A new snapshot may represent a different device, project or grant.
   // Never keep a previous selection, filter, page or path across it.
   workspacePage=0;
   document.getElementById("workspaceFileFilter").value="";
   selectedPatch=diff&&typeof diff.patch==="string"?diff.patch:null;
   text("workspaceDiffHint",selectedPatch!==null
     ? diff.truncated?"Tracked diff · truncated to safe UI limit":"Tracked diff · authorized repository"
     : "No verified tracked diff available.");
   renderWorkspacePage();
 }
 function render(input){
   var data=input&&input.structuredContent&&input.structuredContent.product==="KMJ CodeBridge"?input.structuredContent:input;
   if(!data||data.product!=="KMJ CodeBridge")return;
   // Any accepted snapshot supersedes a previously requested refresh, even
   // for the same scope. Retired response IDs are never reused.
   if(refreshPending){
     refreshPending=null;
     text("progressRefreshNotice","Newer snapshot received; previous refresh retired.");
   }
   latest=data;
   resetReleaseReceipt();
   document.getElementById("signalPill").classList.add("has-data");
   text("signalText","SNAPSHOT RECEIVED");
   var project=safeName(data.project),device=safeName(data.device);
   text("project",project);text("detailProject",project);text("device",device);
   text("inspectorProject",project);text("inspectorDevice",device);
   text("inspectorSnapshot","Authenticated project snapshot received");
   var tasks=data.evidence&&data.evidence.tasks===true&&data.tasks?data.tasks:null;
   var running=tasks?count(tasks.running):null,queued=tasks?count(tasks.queued):null;
   var capacity=data.evidence&&data.evidence.capacity===true?count(data.availableAuthorizedSlots):null;
   text("running",stat(running));text("queued",stat(queued));text("slots",stat(capacity));
   text("workRunning",stat(running));text("workQueued",stat(queued));
   ["waiting","succeeded","failed","cancelled"].forEach(function(key){text(key,stat(tasks?count(tasks[key]):null));});
   var gitValid=data.evidence&&data.evidence.git===true&&data.git;
   text("branch",gitValid&&typeof data.git.branch==="string"?data.git.branch:"Not verified");
   text("dirty",gitValid?(data.git.dirty?"Modified files present":"No changes reported"):"Not verified");
   setEvidence("gitEvidence",!!gitValid);setEvidence("taskEvidence",!!tasks);setEvidence("capacityEvidence",capacity!==null);
   var inspect=document.getElementById("node-inspect"),execute=document.getElementById("node-execute");
   inspect.classList.toggle("active",!!gitValid);
   execute.classList.toggle("active",running!==null&&running>0);
   execute.classList.toggle("busy",running!==null&&running>0);
   text("inspectState",gitValid?"Git state observed":"Not verified");
   text("executeState",running!==null&&running>0?"Work in progress":queued!==null&&queued>0?"Work queued":tasks?"No active jobs reported":"Not reported");
   text("verifyState","Independent CI and policy gates");
   text("nextAction",data.nextReadyTaskId?"Next ready task: "+safeName(data.nextReadyTaskId):"Next: "+safeName(data.action));
   text("workHint",tasks?"Task counts from latest authorized snapshot.":"No authenticated task snapshot received.");
   renderWorkers(data.workers);
   renderActivity(data.activity);
   renderWorkspace(data.workspace);
   resetTestTree();
   resetQaProfile();
 }
 // ChatGPT's legacy bridge is optional. The portable MCP Apps protocol
 // requires a JSON-RPC initialize/initialized handshake with the parent host.
 // Read snapshots and explicit user actions use host-mediated tools; writes remain gated.
 try{if(window.openai&&window.openai.toolOutput)render(window.openai.toolOutput);}catch(_){}
 var initializeId=1;
 var initialized=false;
 window.addEventListener("message",function(event){
   if(event.source!==window.parent)return;
   var message=event.data;
   if(!message||message.jsonrpc!=="2.0")return;
   if(message.id===initializeId){
     if(!initialized&&message.result&&message.result.protocolVersion){
       initialized=true;
       editorControls();receiptControls();showTestTreePage();qaButtons();releaseReceiptControls();
       window.parent.postMessage({
         jsonrpc:"2.0",method:"ui/notifications/initialized",params:{}
       },"*");
     }
     return;
   }
   if(qaReceiveRun(message))return;
   if(qaReceiveProfiles(message))return;
   if(receiveTestTreeReply(message))return;
   if(receiveReleaseReceipt(message))return;
   if(receiveReceiptReply(message))return;
   if(receiveBatchReply(message))return;
   if(receiveEditorReply(message))return;
   if(message.id===11&&verifyPending){
     verifyPending=false;
     var checked=message.result&&message.result.structuredContent;
     var selection=currentFleetScope();
     var scopeMatched=verifyScope&&selection&&
       selection.device===verifyScope.device&&selection.project===verifyScope.project;
     var exact=checked&&!message.error&&!message.result.isError&&
       Array.isArray(checked.devices)&&checked.devices.length===1&&
       checked.devices[0]&&typeof checked.devices[0]==="object"&&scopeMatched&&
       checked.devices[0].device===verifyScope.device&&
       checked.devices[0].project===verifyScope.project;
     var live=exact&&checked.devices[0].status==="READY"&&
       checked.devices[0].connectionState==="online";
     if(exact&&!live){
       // Authoritative new result supersedes a stale READY fleet snapshot.
       selection.status=checked.devices[0].status;
       selection.connectionState=checked.devices[0].connectionState||"unknown";
       showSelected();
     }
     verifyScope=null;
     if(live){
       text("fleetActionNotice","CONNECTED: fresh scoped account status PASS. Supervisor check follows; no restart.");
       checkSupervisor();
     }else{
       text("fleetActionNotice","Connection NOT VERIFIED after fresh scoped check. Refresh or request guarded repair.");
     }
     return;
   }
   if(message.id===6&&fleetPending){
     fleetPending=false;
     var account=message.result&&message.result.structuredContent;
     if(message.error||!message.result||message.result.isError||!renderFleet(account)){
       fleet=null;selectedFleet=null;clearSupervisor();showSelected();
       text("fleetReady","—");text("fleetAttention","—");text("fleetKnown","—");
       text("fleetNotice","Verified account fleet unavailable or malformed. No connection state assumed.");
     }else clearSupervisor();
     return;
   }
   if(hardwareRequest&&message.id===hardwareRequest.id){
     var request=hardwareRequest;hardwareRequest=null;
     var selected=currentFleetScope();
     if(!selected||selected.device!==request.device||selected.project!==request.project)return;
     var facts=message.result&&message.result.structuredContent;
     var valid=!message.error&&message.result&&!message.result.isError&&facts&&
       (facts.platform==="linux"||facts.platform==="win32")&&
       Number.isSafeInteger(facts.cpuCount)&&facts.cpuCount>0&&facts.cpuCount<=4096&&
       Number.isSafeInteger(facts.totalMemoryBytes)&&facts.totalMemoryBytes>0&&
       Number.isSafeInteger(facts.freeMemoryBytes)&&facts.freeMemoryBytes>=0&&
       facts.freeMemoryBytes<=facts.totalMemoryBytes;
     if(valid){
       text("fleetHardwareState","RPC VERIFIED");
       text("fleetHardwareDetail",facts.cpuCount+" logical CPUs · "+
         (facts.totalMemoryBytes/1073741824).toFixed(1)+" GiB RAM · "+
         (facts.freeMemoryBytes/1073741824).toFixed(1)+" GiB free. Snapshot only; not a GPU, camera or stress test.");
     }else{
       text("fleetHardwareState","NOT VERIFIED");
       text("fleetHardwareDetail","Authenticated hardware response unavailable or invalid. Use the approved signed host-side setup; no hardware failure or repair is inferred.");
     }
     return;
   }
   if((message.id===supervisorReplyIds.agent||message.id===supervisorReplyIds.gateway)&&supervisorPending>0){
     var service=message.id===supervisorReplyIds.agent?"agent":"gateway";
     if(supervisorReceived[service])return; // duplicate host RPC, not another service
     supervisorReceived[service]=true;
     var response=message.result&&message.result.structuredContent;
     var scope=currentFleetScope();
     var status="UNKNOWN";
     if(!message.error&&message.result&&!message.result.isError&&response&&
        supervisorScope&&scope&&scope.device===supervisorScope.device&&
        scope.project===supervisorScope.project&&response.service===service){
       if(response.supervisor==="windows-native"&&response.installed===true){
         status=typeof response.state==="string"&&/^(active|inactive|failed|unknown)$/.test(response.state)
           ?response.state.toUpperCase():"UNKNOWN";
         if(status==="UNKNOWN"&&response.activeProcessRuntime&&response.activeProcessRuntime.verified===false)
           status="PROCESS UNVERIFIED";
       }else if(response.activeState==="active"&&response.subState==="running"&&
           Number.isSafeInteger(response.mainPid)&&response.mainPid>0){
         // Authenticated Linux systemd service receipt, not a Windows HMAC claim.
         status="SERVICE RUNNING";
       }else if(response.activeState==="inactive"&&response.subState==="dead"){
         status="SERVICE INACTIVE";
       }else if(response.activeState==="failed"){
         status="SERVICE FAILED";
       }
     }
     if(status==="UNKNOWN"&&(message.error||(message.result&&message.result.isError))){
       // Only fixed, known supervisor error markers become user-facing labels.
       // Never echo raw exceptions, endpoints, configurations or credentials.
       var err=message.error&&typeof message.error.message==="string"?message.error.message:"";
       var blocks=message.result&&Array.isArray(message.result.content)?message.result.content:[];
       for(var k=0;k<Math.min(3,blocks.length);k++){
         if(blocks[k]&&typeof blocks[k].text==="string")err+=blocks[k].text.slice(0,4096);
       }
       if(err.indexOf("SUPERVISOR_UNAVAILABLE")!==-1||
          err.indexOf("SUPERVISOR_NOT_CONFIGURED")!==-1)status="SETUP REQUIRED";
       else if(err.indexOf("SUPERVISOR_SERVICE_NOT_ALLOWED")!==-1)status="NOT SUPPORTED";
     }
     text(service==="agent"?"fleetAgentState":"fleetGatewayState",status);
     supervisorPending--;
     if(supervisorPending===0){
       var a=document.getElementById("fleetAgentState").textContent;
       var g=document.getElementById("fleetGatewayState").textContent;
       var detail=a==="SETUP REQUIRED"||g==="SETUP REQUIRED"?
         "Verified Supervisor RPC unavailable. A one-time approved, signed host-side setup is required; the browser cannot install privileged services.":
         g==="NOT SUPPORTED"?
           "This device does not expose a gateway Supervisor service. Agent status is separate; do not attempt gateway restart.":
           "Supervisor RPC results are a snapshot; restart support, process identity and permissions require independent verified evidence.";
       text("fleetSupervisorDetail",detail);
     }
     return;
   }
   if((message.id===9&&connectPending)||(message.id===10&&pairPending)){
     var action=message.id===9?"Connection repair":"Pairing";
     if(message.id===9)connectPending=false;else pairPending=false;
     var accepted=!message.error&&message.result&&!message.result.isError;
     text("fleetActionNotice",accepted?
       action+" request accepted by host. Actual connection or enrollment NOT VERIFIED; refresh the account fleet after host completes.":
       action+" was denied or failed at host. No device or service change is verified.");
     return;
   }
   if(refreshPending&&message.id===refreshPending.id){
     var request=refreshPending;refreshPending=null;
     var scope=message.result&&message.result.structuredContent;
     if(!message.error&&message.result&&!message.result.isError&&
        scope&&latest&&scope.product==="KMJ CodeBridge"&&
        latest.device===request.device&&latest.project===request.project&&
        scope.device===request.device&&scope.project===request.project){
       render(scope);
       text("progressRefreshNotice","New authenticated snapshot received; not a continuous stream.");
     }else text("progressRefreshNotice","Fresh progress unavailable or host denied the request.");
     return;
   }
   if(message.id===3&&queuePending){
     queuePending=false;
     var receipt=message.result&&message.result.structuredContent;
     var ok=!message.error&&message.result&&!message.result.isError&&queueAttempt&&
       receipt&&typeof receipt.id==="string"&&
       /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receipt.id)&&
       receipt.project===queueAttempt.project&&receipt.key===queueAttempt.key&&
       receipt.state==="queued";
     if(ok)queueAttempt=null;
     text("aiChatNotice",ok?
       "Task queued with scoped receipt; worker claim and completion NOT verified.":
       "Queue acceptance NOT verified; inspect project queue before retrying (same idempotency key).");
     return;
   }
   if(message.id===5&&handoffPending){
     handoffPending=false;
     var accepted=!message.error&&message.result&&
       typeof message.result==="object"&&!message.result.isError;
     text("aiChatNotice",accepted?
       "Host received handoff request; checkpoint is UNVERIFIED until a successful scoped CodeBridge readback.":
       "Host denied or failed the handoff request; no saved checkpoint is verified.");
     return;
   }
   if(message.id===2&&aiMessagePending){
     aiMessagePending=false;
     var acknowledged=!message.error&&message.result&&
       typeof message.result==="object"&&!message.result.isError;
     text("aiChatNotice",acknowledged?
       "Host acknowledged AI chat message; execution, model and job status are not verified.":
       "Host denied or returned an error; no AI chat delivery or work is verified.");
     return;
   }
   if(message.method!=="ui/notifications/tool-result")return;
   var params=message.params||{};
   render(params.structuredContent||params.result&&params.result.structuredContent);
 });
 if(window.parent&&typeof window.parent.postMessage==="function"){
   window.parent.postMessage({
     jsonrpc:"2.0",
     id:initializeId,
     method:"ui/initialize",
     params:{
       appInfo:{name:"KMJ CodeBridge Mission Control",version:"1.0.0"},
       appCapabilities:{},
       protocolVersion:"2026-01-26"
     }
   },"*");
 }
})();
</script>
</body>
</html>`;
