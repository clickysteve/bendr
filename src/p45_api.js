/* ---------------- BENDR_API ----------------
   The public, versioned way for anything else to drive BENDR: another app in
   the same page, a test, a script in the console, or (through the live link
   below) another app in another window. It speaks in BENDR's own terms,
   parameters, sources, patches and takes as BENDR_INTERCHANGE defines them,
   and knows nothing about any particular caller.

   Compatibility: within an API version, calls are only ever added. A field
   that a caller does not recognise is to be ignored, and a field that BENDR
   does not recognise in a patch is kept (patches carry other apps' data under
   "ext" untouched). A breaking change gets a new API version, and the old one
   is kept alongside it for at least one release. docs/API.md is the reference. */
const BENDR_API_VERSION = 1;
const apiListeners = {};
function apiEmit(ev, data){
  for(const fn of (apiListeners[ev] || [])){ try{ fn(data); }catch(e){ console.error(e); } }
}
function apiCaps(){
  return {
    api: BENDR_API_VERSION,
    formats: Object.assign({}, BI.FORMAT),
    take: {version: 2, hz: PERF_HZ, maxSeconds: 900, sources: true, macros: true, marks: true, loop: true, overdub: true, audioLock: true},
    grade: true,
    guard: {modes: BI.GUARD_MODES.slice(), edges: BI.GUARD_EDGES.slice(), perChannel: true},
    media: {hash: "sha256", fullLimit: BI.HASH_FULL_LIMIT, slice: BI.HASH_SLICE, kinds: ["video","image"]},
    sources: BI.SOURCE_KINDS.slice(),
    render: {offline: ("VideoEncoder" in window), take: true},
    link: {protocol: LINK_PROTOCOL, messages: LINK_MESSAGES.slice()}
  };
}
function apiDescribe(){
  return {
    app: "bendr", version: BENDR_VERSION, api: BENDR_API_VERSION,
    params: PLIST.map(p=>({id:p.id, name:p.name, sec:p.sec, min:p.min, max:p.max, def:p.def, master:!!p.master})),
    sections: SECTIONS.map(s=>({id:s.id, name:s.name, master:MASTER_SECS.has(s.id)})),
    channels: CHANNELS.slice(),
    switches: Object.keys(BI.SWITCHES), bends: BI.BENDS.slice(),
    grade: {neutral: Object.assign({}, BI.GRADE_NEUTRAL), palMethods: BI.PAL_METHODS, ditherKinds: BI.DITHER_KINDS,
            swapOrders: BI.SWAP_ORDERS, isoChannels: BI.ISO_CHANNELS},
    guard: {modes: BI.GUARD_MODES, edges: BI.GUARD_EDGES,
            features: BI.GUARD_FEATURES.map(f=>({id:f.id, label:f.label, protected:f.protected, strict:f.strict, motion:!!f.motion}))},
    presets: PRESETS.map(p=>p[0]),
    capabilities: apiCaps()
  };
}
function apiParam(id){ const p = P[id]; if(!p) throw new Error("no parameter "+id); return p; }
const BENDR_API = {
  version: BENDR_API_VERSION,
  app: "bendr",
  build: BENDR_VERSION,
  interchange: BI,
  capabilities: apiCaps,
  describe: apiDescribe,
  /* ---- patches ---- */
  getPatch: opts=>serializePatch(opts),
  loadPatch(patch, opts){
    if(!BI.isPatch(patch)) throw new Error("not a BENDR patch");
    if(!opts || opts.undoable !== false) pushHistory();
    loadPatch(JSON.parse(JSON.stringify(patch)));
    apiEmit("patch", {loaded:true});
    return {missing: mediaMissing()};
  },
  describePatch: p=>BI.describePatch(p),
  /* ---- parameters ---- */
  getParam(id, ch){ const p = apiParam(id); return p.master ? mBase[id] : chanBase[ch || "A"][id]; },
  setParam(id, v, ch){
    const p = apiParam(id);
    v = Math.min(p.max, Math.max(p.min, +v));
    if(p.master){ mBase[id] = v; morphOverride.add("M:"+id); }
    else for(const c of (ch ? [ch] : [activeChan])){ chanBase[c][id] = v; morphOverride.add(c+":"+id); }
    refreshUIThrottled(true);
    return v;
  },
  /* the value being drawn this frame, after modulation, bends and the guard */
  currentParam(id, ch){ const p = apiParam(id); return p.master ? mCur[id] : chanCur[ch || "A"][id]; },
  /* ---- sources and media ---- */
  setSource: (ch, spec)=>applySourceSpec(ch, spec, {quiet:true}),
  getSource: ch=>currentSourceSpec(ch),
  media: {
    has: hashes=>(hashes || []).filter(h=>mediaHas(h)),
    add(blob, ref){ const e = mediaAddBlob(blob, ref); mediaResolveWaiting(); return mediaRefOf(e); },
    list: ()=>[...mediaBin.values()].map(mediaRefOf),
    missing: ()=>mediaMissing(),
    hash: blob=>BI.contentHash(blob)
  },
  /* ---- the take ---- */
  transport: {
    play(from){ perfPlay(from); apiEmit("transport", BENDR_API.transport.state()); },
    stop(){ perfStop(); apiEmit("transport", BENDR_API.transport.state()); },
    seek(t){ perfSeek(t); },
    loop(on, a, b){ perfRec.loop = !!on; perfRec.range = (isFinite(a) && isFinite(b) && b > a) ? [a, b] : null; perfChanged(); refreshPerfUI(); },
    record(){ perfStart(); },
    state: ()=>({mode: perfRec.mode, t: perfRec.t, len: perfRec.len, loop: perfRec.loop, range: perfRec.range, held: [...perfRec.held], dub: perfRec.dub})
  },
  take: {
    info: ()=>BI.describePatch(serializePatch()),
    keys: ()=>BI.takeKeys(perfRec.data),
    lane: k=>BI.takeLane(perfRec.data, k),
    clearKey(k){ perfClearKey(k); },
    restoreKey: k=>perfRestoreKey(k),
    takeOver(k){ perfTakeOver(k); },
    release(k){ if(k) perfRelease(k); else perfReleaseAll(); },
    overdub(on){ perfRec.dub = !!on; refreshPerfUI(); },
    marks: ()=>perfRec.marks.slice()
  },
  /* ---- rendering ---- */
  render: opts=>offlineRender(opts || {}),
  /* ---- events: "patch", "take", "transport", "link" ---- */
  on(ev, fn){ (apiListeners[ev] || (apiListeners[ev] = [])).push(fn); return ()=>BENDR_API.off(ev, fn); },
  off(ev, fn){ const a = apiListeners[ev]; if(a){ const i = a.indexOf(fn); if(i >= 0) a.splice(i, 1); } }
};
window.BENDR_API = BENDR_API;

/* ---------------- the live link ----------------
   Another app opens BENDR in a window of its own and the two talk over
   postMessage, and nothing else: no shared storage, no cookies, no server,
   nothing uploaded anywhere. Footage goes from one window to the other in the
   browser's memory, and only the files BENDR does not already have.

   Who may talk to BENDR is decided three ways, all of which must agree:
   - the origin. The opener names its origin in the address it opens BENDR at
     (#link=SESSION&from=ORIGIN), BENDR only answers origins on its list, and
     the browser itself refuses to deliver a message addressed to an origin to
     a window that is not at that origin;
   - the window. Every message must come from the very window that opened this
     one (event.source === window.opener), not merely from the right origin;
   - the session. The opener makes a random session id and puts it in the
     fragment, which never leaves the browser; every message must carry it.
   clickysteve.github.io is one origin shared by every project page under it,
   so the origin alone says nothing about which app is talking there: on that
   origin the window and the session are what keep a link to the app that
   asked for it. The custom domains are each their own origin.

   Capabilities are negotiated in the handshake: each side lists the messages
   and formats it understands, and only what both understand is used. The
   file route (SEND saves a package, LOAD/drop opens it) always works, with or
   without a link. */
const LINK_PROTOCOL = "bendr-link/1";
const LINK_MESSAGES = ["hello","welcome","media-have","media-want","media-put","patch-load","patch-return","status","bye"];
/* the apps BENDR answers, where they are actually served */
const LINK_ORIGINS_PROD = [
  "https://cutr.allmyfriendsaresynths.com",
  "https://clickysteve.github.io"
];
function linkDevBuild(){ return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname); }
function linkOriginAllowed(o){
  if(typeof o !== "string") return false;
  if(LINK_ORIGINS_PROD.indexOf(o) >= 0) return true;
  /* a development build of BENDR talks to development builds of other apps,
     and only then */
  return linkDevBuild() && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/.test(o);
}
const link = {state:"off", session:"", origin:"", peer:null, caps:null, app:"", from:"", sent:0};
function linkSend(type, body, transfer){
  if(!link.peer || link.state === "off") return false;
  try{ link.peer.postMessage(Object.assign({proto:LINK_PROTOCOL, session:link.session, type}, body || {}), link.origin, transfer || []); return true; }
  catch(e){ console.warn("link send failed", e); return false; }
}
function linkParse(){
  const h = location.hash.replace(/^#/, "");
  if(!h) return null;
  const q = new URLSearchParams(h);
  const session = q.get("link"), from = q.get("from");
  if(!session || !from) return null;
  return {session, from};
}
function linkStart(){
  const want = linkParse();
  if(!want) return;
  /* the fragment has done its job; take it out of the address bar */
  try{ history.replaceState(null, "", location.pathname + location.search); }catch(e){}
  if(!/^[A-Za-z0-9_-]{16,128}$/.test(want.session)){ console.warn("link: malformed session"); return; }
  if(!linkOriginAllowed(want.from)){ toast("A page at "+want.from+" asked to link to BENDR. It is not on the list, so BENDR is not answering.", true); return; }
  if(!window.opener){ toast("The link was asked for, but the window that asked has gone", true); return; }
  link.state = "hello"; link.session = want.session; link.origin = want.from; link.peer = window.opener;
  linkSend("hello", {app:"bendr", build:BENDR_VERSION, caps:apiCaps()});
  refreshLinkUI();
}
window.addEventListener("message", e=>{
  const d = e.data;
  if(!d || typeof d !== "object" || d.proto !== LINK_PROTOCOL) return;
  /* origin, window and session, every message */
  if(link.state === "off" || e.origin !== link.origin || e.source !== link.peer || d.session !== link.session) return;
  linkHandle(d).catch(err=>{ console.error(err); linkSend("status", {error:String(err && err.message || err)}); });
});
async function linkHandle(d){
  switch(d.type){
    case "welcome":
      if(link.state !== "hello") return;
      link.state = "on";
      link.app = String(d.app || "app").slice(0, 24);
      link.caps = d.caps || {};
      toast("Linked to "+link.app.toUpperCase()+"  ·  RETURN sends your edit back");
      refreshLinkUI(); apiEmit("link", {state:"on", app:link.app});
      return;
    case "media-want":
      /* "which of these do you have?": answer with the ones BENDR holds, so
         nothing it already has is sent again */
      if(link.state !== "on") return;
      linkSend("media-have", {ask:d.ask, have:(d.hashes || []).filter(h=>typeof h === "string" && mediaHas(h))});
      return;
    case "media-put":
      if(link.state !== "on" || !d.blob || !d.ref) return;
      if(!(d.blob instanceof Blob)) return;
      { const ent = mediaAddBlob(d.blob, d.ref); mediaResolveWaiting(); linkSend("status", {got:ent.hash || ent.id}); }
      return;
    case "patch-load":
      if(link.state !== "on" || !BI.isPatch(d.patch)) return;
      pushHistory();
      loadPatch(d.patch);
      link.from = d.ref ? String(d.ref).slice(0, 128) : "";
      if(perfRec.data.length && d.play !== false) perfPlay(0);
      { const miss = mediaMissing();
        toast("From "+link.app.toUpperCase()+": "+(d.label ? String(d.label).slice(0,60) : "a performance")
              + (miss.length ? "  ·  waiting for "+miss.length+" file"+(miss.length===1?"":"s") : ""), !!miss.length); }
      refreshLinkUI(); apiEmit("patch", {from:link.app});
      return;
    case "bye":
      linkClose(true);
      return;
  }
}
/* send the edited performance back: the same patch SAVE would write */
async function linkReturn(){
  if(link.state !== "on"){ toast("Not linked: SAVE writes the patch to a file, which the other app can open", true); return; }
  if(perfRec.mode === "play") perfReleaseAll(true);
  try{ await mediaSettle(); }catch(e){}
  const patch = serializePatch();
  linkSend("patch-return", {patch, ref:link.from});
  toast("Sent back to "+link.app.toUpperCase());
}
function linkClose(fromPeer){
  if(link.state === "off") return;
  if(!fromPeer) linkSend("bye", {});
  const app = link.app;
  link.state = "off"; link.peer = null; link.session = ""; link.origin = ""; link.caps = null;
  refreshLinkUI(); apiEmit("link", {state:"off"});
  if(fromPeer) toast((app || "The other app").toUpperCase()+" closed the link. SAVE still writes the patch to a file.");
}
window.addEventListener("beforeunload", ()=>{ if(link.state !== "off") linkSend("bye", {}); });
function refreshLinkUI(){
  const app = (link.app || "APP").toUpperCase();
  for(const [id, on] of [["btnLinkReturn", "↩ RETURN TO "+app], ["btnLinkHdr", "↩ "+app]]){
    const b = document.getElementById(id);
    if(!b) continue;
    b.style.display = link.state === "off" ? "none" : "";
    b.textContent = link.state === "on" ? on : "LINKING…";
    b.disabled = link.state !== "on";
  }
}
function buildLinkUI(){
  const host = document.getElementById("btnSave");
  if(!host || document.getElementById("btnLinkReturn")) return;
  const b = document.createElement("button");
  b.id = "btnLinkReturn"; b.className = host.className; b.style.display = "none";
  attachTip(b, "RETURN", "Sends the patch and the take, as they are now, back to the app that sent them. The other app decides what to do with it, and keeps what it had until you say so there.",
    "SAVE writes the same thing to a file, which works with or without a link.");
  b.onclick = linkReturn;
  host.parentNode.insertBefore(b, host.nextSibling);
  // the same, always in view in the header while a link is open (the menu one is beside SAVE)
  const near = document.getElementById("btnMulti");
  if(near){
    const h = document.createElement("button");
    h.id = "btnLinkHdr"; h.className = "cy"; h.style.display = "none";
    attachTip(h, "RETURN", "Linked: sends the patch and the take, as they are now, back to the app that sent them. That app shows what changed and asks what to do; nothing there changes until you choose.",
      "Also under PATCH, beside SAVE FILE.");
    h.onclick = linkReturn;
    near.parentNode.insertBefore(h, near);
  }
}

/* ---------------- media panel ----------------
   What is in the bin, which channel or take uses it, and what a loaded patch
   asked for and did not find. Lives on the PERFORM tab beside the recorder. */
function renderMediaPanel(){
  const host = document.getElementById("mediaPanel");
  if(!host) return;
  host.innerHTML = "";
  const used = mediaInUse();
  const ents = [...mediaBin.values()].filter((e,i,a)=>a.indexOf(e) === i);
  for(const e of ents){
    const row = document.createElement("div"); row.className = "mediarow";
    const on = CHANNELS.filter(ch=>SRC[ch].mode === "file" && SRC[ch].mediaId === e.id);
    row.textContent = (e.kind === "image" ? "▣ " : "▶ ") + e.name.slice(0, 34)
      + "  " + (e.bytes/1048576).toFixed(1) + " MB"
      + (on.length ? "  ·  " + on.join("") : used.has(e.id) ? "  ·  TAKE" : "")
      + (e.hash ? "" : "  ·  …");
    row.title = (e.hash ? "sha256 " + e.hash : "identifying…");
    host.appendChild(row);
  }
  for(const r of mediaMissing()){
    const row = document.createElement("div"); row.className = "mediarow missing";
    row.textContent = "✕ " + r.name.slice(0, 34) + "  " + (r.bytes ? (r.bytes/1048576).toFixed(1) + " MB" : "") + "  ·  DROP TO RELINK";
    row.title = "This patch uses this file and it is not here. Drop it (or the folder's files) on the window: it is matched by content, so a renamed copy is found too.";
    host.appendChild(row);
  }
  if(!ents.length && !mediaMissing().length){
    const e = document.createElement("div"); e.className = "mediarow paldim"; e.textContent = "NO MEDIA LOADED";
    host.appendChild(e);
  }
}
function buildMediaUI(){
  const pd = document.getElementById("pfmain");
  if(!pd || document.getElementById("mediaPanel")) return;
  const col = document.createElement("div"); col.className = "pfcol";
  const h = document.createElement("h4"); h.textContent = "MEDIA"; col.appendChild(h);
  const list = document.createElement("div"); list.id = "mediaPanel"; list.className = "mediapanel";
  col.appendChild(list);
  const fb = document.createElement("button"); fb.textContent = "FORGET UNUSED";
  attachTip(fb, "FORGET UNUSED", "Lets go of every file that no channel and no take is using. Files are held so that a take can switch back to them instantly and nothing is ever decoded or sent twice.");
  fb.onclick = ()=>{ const n = mediaForgetUnused(); toast(n ? "Let go of "+n+" file"+(n===1?"":"s") : "Everything in the bin is in use"); };
  col.appendChild(fb);
  const note = pd.querySelector(".pfnote");
  pd.insertBefore(col, note || null);
  renderMediaPanel();
}

/* A few things here only exist once the panel has been built, which happens in
   init (p44); this runs after it. */
function apiInit(){
  buildLinkUI(); buildMediaUI(); refreshMarksUI(); refreshLinkUI();
  linkStart();
  apiEmit("ready", {version:BENDR_VERSION});
}
if(document.readyState === "complete") setTimeout(apiInit, 0);
else window.addEventListener("load", ()=>setTimeout(apiInit, 0));
