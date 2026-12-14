/* ---------------- record / snapshot / fullscreen ---------------- */
let recorder=null, recChunks=[], recStart=0, recTimer=null;
/* Every chunk the recorder produced was held in memory until you pressed stop,
   which is fine for a minute and is a way to lose the tab at half an hour: at
   the bitrate this thing records glitch material, thirty minutes is a couple
   of gigabytes sitting in one array. Written straight to disk where the
   browser allows it, and where it does not, watched and stopped with an
   explanation rather than left to take the page down. */
let recStream2 = null, recWriter = null, recBytes = 0, recHandle = null;
const REC_MEM_CAP = 1200e6;      /* only applies when there is no file to write to */
const btnRec = document.getElementById("btnRec"), recTime = document.getElementById("recTime");
btnRec.onclick = toggleRec;
let recStream = null, recSize = null, recLocked = false;
/* about a quarter of a bit per pixel, which is generous for normal footage and
   merely adequate for this, bounded so a 4K recording does not ask for a gigabit */
function bitrateFor(w, h, fps){
  return Math.max(8_000_000, Math.min(160_000_000, Math.round(w*h*fps*0.25)));
}
/* the rate REC and the offline render work at, which is not the display rate
   and not necessarily the engine rate either */
function captureFps(){
  const e = document.getElementById("selCapFps");
  const v = e ? parseInt(e.value) : 30;
  return (v >= 1 && v <= 120) ? v : 30;
}
async function toggleRec(){
  if(recorder){ recorder.stop(); return; }
  /* Each recording used to add another live capture stream to the canvas and
     never let go of it. Stopping the whole stream fixed that and introduced
     something worse: the audio track belongs to recDest and is shared, and is
     the same track object every time, so stopping it killed audio for the rest
     of the session. The first recording had sound and every one after it was
     silent. Only the video track is ours to stop. */
  if(recStream){ try{ recStream.getVideoTracks().forEach(t=>t.stop()); }catch(e){} }
  /* The canvas backing store is normally sized to the window, so recording
     captured whatever the pane happened to be - about 900 x 500 with the panel
     open - and upscaled it. That is the softness. Pin it to the processing
     raster for the duration, the way the offline render already does, so 1080p
     processing records 1080p and 4K records 4K. The CSS size does not change,
     so nothing moves on screen. */
  recSize = {w: canvas.width, h: canvas.height};
  canvas.width = procW; canvas.height = procH;
  recLocked = true;
  const capFps = captureFps();
  const stream = recStream = canvas.captureStream(capFps);
  /* Whatever is being listened to goes into the recording: the soundtrack of
     the clip, an audio file loaded for reactivity, or a live input. This used
     to test for the soundtrack alone, so building a piece against a track and
     then recording it handed back a silent video with nothing to say why.
     All three sources already run into recDest; only the gate was wrong. */
  let recAudio = false;
  if(audioCtx && recDest && audioMode !== "off"){
    const tracks = recDest.stream.getAudioTracks();
    for(const tr of tracks) stream.addTrack(tr);
    recAudio = tracks.length > 0;
  }
  let mime = "";
  for(const m of ["video/mp4;codecs=avc1.640028,mp4a.40.2","video/mp4;codecs=avc1.42E01E,mp4a.40.2",
                  "video/mp4;codecs=avc1.640028","video/mp4",
                  "video/webm;codecs=vp9,opus","video/webm;codecs=vp9","video/webm;codecs=vp8,opus","video/webm"]){
    if(MediaRecorder.isTypeSupported(m)){ mime=m; break; }
  }
  const isMp4 = mime.indexOf("mp4") >= 0;
  recChunks = []; recBytes = 0; recWriter = null; recHandle = null;
  /* Offer a file up front. Writing as it goes is the difference between a take
     limited by the disk and a take limited by how much the tab can hold before
     it dies, and half an hour of this material is a couple of gigabytes.
     Declining is fine and lands on the old in-memory path with a ceiling. */
  if(window.showSaveFilePicker){
    try{
      recHandle = await window.showSaveFilePicker({
        suggestedName: "bendr-"+stamp()+(isMp4?".mp4":".webm"),
        types:[{description: isMp4 ? "MP4 video" : "WebM video",
                accept: isMp4 ? {"video/mp4":[".mp4"]} : {"video/webm":[".webm"]}}]});
      recWriter = await recHandle.createWritable();
    }catch(e){
      recHandle = null; recWriter = null;
      if(e && e.name === "AbortError"){
        toast("Recording to memory instead \u2014 the take is capped at "
              + Math.round(REC_MEM_CAP/1e6) + " MB", false);
      }
    }
  }
  /* Glitch material is about the worst case an encoder ever sees: every frame
     is high-entropy and almost nothing survives between frames. A flat 16 Mbit
     was thin at 1080p and meaningless at 4K, so scale it with the pixel rate. */
  recorder = new MediaRecorder(stream, {mimeType:mime, videoBitsPerSecond: bitrateFor(procW, procH, capFps)});
  recorder.ondataavailable = e=>{
    if(!e.data.size) return;
    recBytes += e.data.size;
    if(recWriter){
      /* straight to the file: nothing accumulates and the length is whatever
         the disk will take */
      recWriter.write(e.data).catch(err=>{ console.warn(err); });
      return;
    }
    recChunks.push(e.data);
    if(recBytes > REC_MEM_CAP && recorder){
      toast("Recording stopped at " + (recBytes/1048576).toFixed(0) + " MB \u2014 without a file to write to it "
            + "has to be held in memory, and past this the tab is at risk. Record again to carry on, or use "
            + "RENDER, which writes to disk.", true);
      try{ recorder.stop(); }catch(e){}
    }
  };
  recorder.onstop = async ()=>{
    const size = recBytes;
    if(recWriter){
      try{ await recWriter.close(); }catch(e){ console.warn(e); }
      recWriter = null;
    } else {
      const blob = new Blob(recChunks, {type: isMp4 ? "video/mp4" : "video/webm"});
      dl(URL.createObjectURL(blob), "bendr-"+stamp()+(isMp4?".mp4":".webm"));
    }
    recChunks = [];
    recorder=null; btnRec.classList.remove("rec-on"); btnRec.textContent="● REC";
    if(recStream){ try{ recStream.getVideoTracks().forEach(t=>t.stop()); }catch(e){} recStream=null; }
    recLocked = false;
    if(recSize){ canvas.width = recSize.w; canvas.height = recSize.h; recSize = null; markSizeDirty(); }
    recTime.style.display="none"; clearInterval(recTimer);
    /* say whether the sound made it, because a silent file discovered later is
       the expensive way to find out that AUDIO REACT was set to OFF */
    toast("Recording saved, "+procW+"\u00d7"+procH+" @"+capFps+"fps, "
          + (recAudio ? "with audio" : "no audio — AUDIO REACT is OFF")
          + " ("+(size/1048576).toFixed(1)+" MB "+(isMp4?"MP4":"WebM — this browser can't record MP4; use RENDER for MP4")
          + (recHandle ? ", written to "+recHandle.name : "")+")");
    recHandle = null;
  };
  recorder.start(250);
  recStart = performance.now();
  btnRec.classList.add("rec-on"); btnRec.textContent="■ STOP";
  recTime.style.display="inline";
  recTimer = setInterval(()=>{
    const s = Math.floor((performance.now()-recStart)/1000);
    const mb = recBytes/1048576;
    recTime.textContent = Math.floor(s/60)+":"+String(s%60).padStart(2,"0")
      + (mb > 1 ? "  " + mb.toFixed(0) + "MB" : "");
    /* held in memory and getting heavy: say so while there is still time to act */
    recTime.classList.toggle("warn", !recWriter && recBytes > REC_MEM_CAP*0.6);
  }, 250);
}
/* the drawing buffer is only valid inside the frame callback now, so a still
   is a request that the next frame fulfils */
let grabQueue = [];
function serviceGrabs(){
  if(!grabQueue.length) return;
  const q = grabQueue; grabQueue = [];
  for(const fn of q){ try{ fn(canvas); }catch(e){ console.error(e); } }
}
function grabCanvas(fn){ grabQueue.push(fn); }
/* so a test, or anything else outside the loop, can still read a frame */
window.__grab = (type)=>new Promise(res=>grabCanvas(c=>res(c.toDataURL(type||"image/png"))));
/* SNAP used to hand back whatever the display canvas happened to be. That is
   the size of the pane on screen and has nothing to do with the raster the
   picture was processed at, so a still taken from a half-width window came out
   around nine hundred pixels wide while the engine had been running at 1920.
   It renders one frame at the processing resolution now, the same way the
   offline render does, so a patch at 1080p always saves 1920x1080.

   While the recorder is running it takes the picture as it stands instead. It
   is already the right size, because REC pins the canvas to the same raster for
   the duration, and both the recorder and the pop-out hold a captureStream off
   this canvas: resizing it underneath a MediaRecorder mid-take is a good way to
   end up with a broken file. */
function snapStill(){
  if(recorder){
    grabCanvas(c=>c.toBlob(b=>{
      if(!b) return;
      dl(URL.createObjectURL(b), "bendr-"+stamp()+".png");
      toast("Still saved  " + c.width + "x" + c.height);
    }, "image/png"));
    return;
  }
  const W = procW, H = procH;
  const oldW = canvas.width, oldH = canvas.height;
  const wasLocked = recLocked;
  let shot = null;
  try{
    recLocked = true;                  /* the same latch REC uses to own the size */
    canvas.width = W; canvas.height = H;
    renderFrame(performance.now()/1000, 1/Math.max(1, captureFps()));
    /* copy it out in the same task as the draw: preserveDrawingBuffer is off,
       so the buffer stops being readable the moment this one yields */
    shot = document.createElement("canvas");
    shot.width = W; shot.height = H;
    shot.getContext("2d").drawImage(canvas, 0, 0);
  }catch(e){
    shot = null;
    toast("Still failed: " + (e && e.message), true);
  }finally{
    canvas.width = oldW; canvas.height = oldH;
    recLocked = wasLocked;
    markSizeDirty();
  }
  if(!shot) return;
  shot.toBlob(b=>{
    if(!b){ toast("Still failed", true); return; }
    dl(URL.createObjectURL(b), "bendr-"+stamp()+".png");
    toast("Still saved  " + W + "x" + H);
  }, "image/png");
}
document.getElementById("btnSnap").onclick = snapStill;
document.getElementById("btnFull").onclick = ()=>{
  const w = document.getElementById("canvasWrap");
  if(document.fullscreenElement) document.exitFullscreen();
  else w.requestFullscreen();
};

/* pop-out output window — the app itself opened in #output receiver mode.
   The popout runs its own render-driving loop, so fullscreening it (which
   occludes and throttles this window) no longer freezes the picture. */
let popWin = null, outStream = null, outTrack = null;
window.__getOutputStream = ()=>{
  if(!outStream){
    outStream = canvas.captureStream(0);   // frames pushed manually every tick
    outTrack = outStream.getVideoTracks()[0];
  }
  return outStream;
};
const btnPop = document.getElementById("btnPop");
btnPop.onclick = ()=>{
  if(popWin && !popWin.closed){ popWin.close(); popWin = null; btnPop.classList.remove("on"); return; }
  if(location.protocol.indexOf("http") === 0){
    /* served over http(s): open the app itself in #output receiver mode (clean URL) */
    popWin = window.open(location.href.split("#")[0]+"#output", "bendr_output", "width=1280,height=720");
    if(!popWin){ toast("Popup blocked — allow popups for this page", true); return; }
  } else {
    /* file:// — separate files are cross-origin, so build the output page in-window */
    popWin = window.open("", "bendr_output", "width=1280,height=720");
    if(!popWin){ toast("Popup blocked — allow popups for this page", true); return; }
    const pd = popWin.document;
    pd.title = "BENDR — OUTPUT";
    pd.body.style.cssText = "margin:0;background:#000;overflow:hidden;cursor:none;";
    const pv = pd.createElement("video");
    pv.muted = true; pv.autoplay = true; pv.playsInline = true;
    pv.style.cssText = "width:100vw;height:100vh;object-fit:contain;display:block;";
    pv.srcObject = window.__getOutputStream();
    pd.body.appendChild(pv);
    pv.play().catch(()=>{});
    pv.ondblclick = ()=>{
      if(pd.fullscreenElement) pd.exitFullscreen();
      else pv.requestFullscreen().catch(()=>{});
    };
    /* drive the render loop from the popout: when it goes fullscreen and occludes
       the main window, Chrome throttles the main rAF — the popout keeps ticking */
    const w = popWin;
    (function drive(){
      if(!w || w.closed) return;
      try{ w.requestAnimationFrame(drive); }catch(e){ return; }
      doTick();
    })();
  }
  const closePoll = setInterval(()=>{
    if(!popWin || popWin.closed){ clearInterval(closePoll); popWin = null; btnPop.classList.remove("on"); }
  }, 800);
  btnPop.classList.add("on");
  toast("Output window open — double-click it for fullscreen, or point OBS at it");
};

/* big performance randomize/mutate pads */
/* BYPASS was wired to nothing. The button had no handler at all and the B key
   called a setBypass that was never defined, so it threw on every press and
   every release, and the one control that answers "what have I actually done
   to this picture" had never worked. It is a momentary: held, not latched,
   because you want to glance at the clean signal and let go. */
function setBypass(on){
  bypass = on ? 1 : 0;
  const b = document.getElementById("btnBypass");
  if(b) b.classList.toggle("on", !!on);
  document.body.classList.toggle("bypassing", !!on);
}
{
  const b = document.getElementById("btnBypass");
  const dn = e=>{ e.preventDefault(); setBypass(true); };
  const up = ()=>setBypass(false);
  b.addEventListener("mousedown", dn);
  b.addEventListener("touchstart", dn, {passive:false});
  b.addEventListener("mouseup", up);
  b.addEventListener("mouseleave", up);
  b.addEventListener("touchend", up);
  /* a window that loses focus mid-hold would otherwise stay bypassed forever */
  window.addEventListener("blur", up);
}

document.getElementById("btnRnd").onclick = randomizeAll;
document.getElementById("btnMut").onclick = mutate;

/* what a roll is allowed to touch. A preference rather than part of the patch,
   so it lives with the browser and survives a load. */
function refreshRndOpts(){
  const set = (id, on)=>{ const b=document.getElementById(id); if(b) b.classList.toggle("on", !!on); };
  set("rndScopeActive", rndOpts.scope === "active");
  set("rndScopeAll",    rndOpts.scope === "all");
  set("rndScopeLink",   rndOpts.scope === "link");
  set("rndKeepSrc", rndOpts.keepSrc);
  set("rndKeepMod", rndOpts.keepMod);
  set("rndKeepMix", rndOpts.keepMix);
  try{ localStorage.setItem("bendr.rndopts", JSON.stringify(rndOpts)); }catch(e){}
}
try{
  const saved = JSON.parse(localStorage.getItem("bendr.rndopts") || "null");
  if(saved && typeof saved === "object"){
    if(["active","all","link"].indexOf(saved.scope) >= 0) rndOpts.scope = saved.scope;
    rndOpts.keepSrc = !!saved.keepSrc; rndOpts.keepMod = !!saved.keepMod; rndOpts.keepMix = !!saved.keepMix;
  }
}catch(e){}
for(const [id, fn] of [
  ["rndScopeActive", ()=>{ rndOpts.scope = "active"; }],
  ["rndScopeAll",    ()=>{ rndOpts.scope = "all"; }],
  ["rndScopeLink",   ()=>{ rndOpts.scope = "link"; }],
  ["rndKeepSrc",     ()=>{ rndOpts.keepSrc = !rndOpts.keepSrc; }],
  ["rndKeepMod",     ()=>{ rndOpts.keepMod = !rndOpts.keepMod; }],
  ["rndKeepMix",     ()=>{ rndOpts.keepMix = !rndOpts.keepMix; }],
]){
  const b = document.getElementById(id);
  if(b) b.onclick = ()=>{ fn(); refreshRndOpts(); };
}
refreshRndOpts();


/* bend buttons: mouse + touch */
for(const b of document.querySelectorAll(".bend[data-bend]")){
  const id = b.dataset.bend;
  const dn = e=>{ e.preventDefault(); bendHeld[id]=true; b.classList.add("held"); };
  const up = ()=>{ bendHeld[id]=false; b.classList.remove("held"); };
  b.addEventListener("mousedown", dn); b.addEventListener("touchstart", dn, {passive:false});
  b.addEventListener("mouseup", up); b.addEventListener("mouseleave", up); b.addEventListener("touchend", up);
}


/* ---------------- multiview ---------------- */
function setMultiView(on){
  multiView = on;
  document.body.classList.toggle("multi", on);
  const b = document.getElementById("btnMulti");
  if(b) b.classList.toggle("on", on);
}
document.getElementById("btnMulti").onclick = ()=>setMultiView(!multiView);

/* ---------------- snapshot bank ----------------
   Eight whole-panel states with a glide time. Recall crossfades every value
   from where it is now to where the slot says, which is the difference between
   a preset and a performance move. */
const SNAP_N = 8;
const snapSlots = new Array(SNAP_N).fill(null);
let snapStoreArm = false, snapGlide = 0.6;
let glideFrom = null, glideTo = null, glideT = 0, glideLen = 0;
function snapCapture(){
  const st = snapshotAll();
  return {chan:st.chan, master:st.master,
    g:{mixMode, mixMode2, mixModeM, wipeInv, wipeInv2, wipeInvM,
       mixBlend, mixBlend2, mixBlendM, mixKey, mixKey2, mixKeyM,
       osdMode, osdDate, fbWrap, fbMirror, fbBlend,
       fbNL, fbInvert, fbTrailMode, rescanMode, keyChroma, edgeMode, fieldSrc, flowField, flowEdge,
       outModel, b1:busSrc.b1.slice(), b2:busSrc.b2.slice(),
       mixTopo, lsrc:laySrc.slice(), lbl:layBlend.slice(), lky:layKeyMode.slice()},
    chain: chainOrder.slice(), stages: {...stageEnabled}};
}
function snapStore(i){
  snapSlots[i] = snapCapture();
  refreshSnapUI();
  toast("Snapshot "+(i+1)+" stored");
}
function snapRecall(i){
  const st = snapSlots[i];
  if(!st){ toast("Snapshot "+(i+1)+" is empty — arm STORE and click it", true); return; }
  pushHistory();
  /* discrete things jump; continuous things glide */
  const g = st.g || {};
  if(g.b1) busSrc.b1 = g.b1.slice();
  if(g.b2) busSrc.b2 = g.b2.slice();
  if(g.lsrc) laySrc = g.lsrc.slice();
  if(g.lbl)  layBlend = g.lbl.slice();
  if(g.lky)  layKeyMode = g.lky.slice();
  if(g.mixTopo !== undefined) mixTopo = g.mixTopo;
  if(typeof refreshLayerUI === "function") refreshLayerUI();
  for(const k of ["mixMode","mixMode2","mixModeM","mixBlend","mixBlend2","mixBlendM",
                  "mixKey","mixKey2","mixKeyM","osdMode","osdDate","fbWrap","fbMirror","fbBlend","fbNL",
                  "edgeMode","fieldSrc","flowField","flowEdge","outModel"]){
    if(g[k] !== undefined) eval(k+" = g."+k);
  }
  for(const k of ["wipeInv","wipeInv2","wipeInvM","fbInvert","fbTrailMode","rescanMode","keyChroma"]){
    if(g[k] !== undefined) eval(k+" = g."+k);
  }
  if(st.chain) chainOrder = st.chain.slice();
  if(st.stages) stageEnabled = {...stageEnabled, ...st.stages};
  if(snapGlide < 0.02){
    applySnapValues(st, 1, null);
    glideFrom = glideTo = null;
  } else {
    glideFrom = snapCapture(); glideTo = st; glideT = 0; glideLen = snapGlide;
  }
  morphOverride.clear();
  refreshUI(); refreshToggles(); renderChain(); refreshSnapUI(); refreshBusUI();
  toast("Snapshot "+(i+1)+(snapGlide>=0.02 ? " — gliding over "+snapGlide.toFixed(1)+"s" : ""));
}
function applySnapValues(to, m, from){
  for(const ch of CHANNELS){
    const t = to.chan && to.chan[ch]; if(!t) continue;
    const f = from && from.chan && from.chan[ch];
    for(const p of CLIST){
      if(t[p.id] === undefined) continue;
      const a = f && f[p.id] !== undefined ? f[p.id] : chanBase[ch][p.id];
      chanBase[ch][p.id] = a + (t[p.id]-a)*m;
    }
  }
  if(to.master) for(const p of MLIST){
    if(to.master[p.id] === undefined) continue;
    const a = from && from.master && from.master[p.id] !== undefined ? from.master[p.id] : mBase[p.id];
    mBase[p.id] = a + (to.master[p.id]-a)*m;
  }
}
/* a glide in flight must not keep writing over a preset, an init or an undo
   that happens while it is travelling */
function cancelGlide(){ glideFrom = glideTo = null; }
function updateGlide(dt){
  if(!glideTo) return;
  glideT = Math.min(1, glideT + dt/Math.max(0.02, glideLen));
  const m = glideT*glideT*(3-2*glideT);
  applySnapValues(glideTo, m, glideFrom);
  if(glideT >= 1){ glideFrom = glideTo = null; refreshUI(); }
}
function refreshSnapUI(){
  for(let i=0;i<SNAP_N;i++){
    const b = document.getElementById("snap"+i);
    if(b) b.classList.toggle("full", !!snapSlots[i]);
  }
  const sb = document.getElementById("snapStoreBtn");
  if(sb) sb.classList.toggle("on", snapStoreArm);
}
window.__animateParam = function(pid){
  const m = mkLfo({rate:0.25, shape:"sine"});
  mods.push(m); rebuildMODSRC(); buildModPage();
  addRoute(m.id, pid);
  toast(m.name+" \u2192 "+P[pid].name+" \u2014 shape it on the MOD tab");
};
window.__snapHit = i=>{ if(snapStoreArm){ snapStore(i); snapStoreArm=false; } else snapRecall(i); refreshSnapUI(); };

/* ---------------- performance recorder ----------------
   Samples every base value 24 times a second and stores only what changed, so
   a long take is a few hundred kilobytes rather than a video. Playing it back
   moves the controls, which means the same performance can be replayed against
   different footage.

   A take (format version 2, BENDR_INTERCHANGE describes it) also carries what
   each channel is looking at and when that changes, the places a channel's
   memory starts again from nothing, the macros, the mode switches, the grade's
   palette and the frame guard. Version 1 takes, which have none of those, play
   exactly as they always did.

   Editing a take without throwing it away:
   - Touch any control while a take plays and it is yours: playback stops
     writing that one control and leaves the rest running. RELEASE hands it
     back to the take.
   - With OVERDUB on, what you do with a control you have taken over is
     written into the take when you release it, over the stretch you held it,
     and the take carries on from there exactly as before.
   - Right-click a control for CLEAR (it holds one value for the whole take)
     and RESTORE (its original movement comes back from the take as it was
     first recorded or imported).
   - IN and OUT mark a passage; LOOP with a passage marked loops just that. */
const perfRec = {mode:"off", data:[], t:0, len:0, loop:true, cursor:0, acc:0,
  v:2, sources:[], marks:[], range:null, orig:null, audio:null,
  held:new Set(), dub:false, dubPts:new Map(), dubFrom:new Map(), rev:0};
const PERF_HZ = 24;
const PERF_SW = Object.keys(BI.SWITCHES).filter(n=>n !== "act" && n !== "pal" && n !== "fg");
function swPath(n){ return BI.SWITCHES[n]; }
function swGet(n){
  const path = swPath(n);
  if(path.indexOf("busSrc.") === 0){ const q = path.split("."); return busSrc[q[1]][+q[2]]; }
  return eval(path);
}
function swSet(n, v){
  const path = swPath(n);
  if(!path) return;
  if(path.indexOf("busSrc.") === 0){
    const q = path.split(".");
    if(CHANNELS.indexOf(v) >= 0){ busSrc[q[1]][+q[2]] = v; if(typeof refreshBusUI === "function") refreshBusUI(); }
    return;
  }
  if(path === "activeChan"){ if(CHANNELS.indexOf(v) >= 0) setActiveChan(v); return; }
  eval(path+" = v");
  if(path === "mixTopo" && typeof refreshLayerUI === "function") refreshLayerUI();
}
function perfFlat(){
  const o = {};
  for(const ch of CHANNELS){ const cb = chanBase[ch]; for(const p of CLIST) o[ch+":"+p.id] = cb[p.id]; }
  for(const p of MLIST) o["M:"+p.id] = mBase[p.id];
  for(const k in bendHeld) o["#"+k] = bendHeld[k] ? 1 : 0;
  for(const n of PERF_SW) o["#"+n] = swGet(n);
  o["#pal"] = BI.paletteString(gradePalette);
  o["#fg"] = BI.guardString(frameGuard);
  for(const ch of CHANNELS) o["#fg:"+ch] = frameGuardCh[ch] ? BI.guardString(frameGuardCh[ch]) : "";
  for(const m of mods) if(m.type === "macro") o["@"+m.id] = m.val;
  return o;
}
function perfApply(k, v){
  const c0 = k.charAt(0);
  if(c0 === "#"){
    const n = k.slice(1);
    if(n in bendHeld){ bendHeld[n] = !!v; markBend(n, !!v); return; }
    if(n === "pal"){ setGradePalette(BI.paletteFrom(v)); return; }
    if(n === "fg"){ frameGuard = BI.guardParse(v) || BI.guardDefault("free"); bumpParams(); refreshGuardUI(); return; }
    if(n.indexOf("fg:") === 0){
      const ch = n.slice(3);
      if(CHANNELS.indexOf(ch) < 0) return;
      if(v) frameGuardCh[ch] = BI.guardParse(v); else delete frameGuardCh[ch];
      bumpParams(); refreshGuardUI(); return;
    }
    if(BI.SWITCHES[n]) swSet(n, v);
    return;
  }
  if(c0 === "@"){
    const m = modById(k.slice(1));
    if(m && m.type === "macro") m.val = v;
    return;
  }
  const i = k.indexOf(":");
  if(i < 0) return;
  const ch = k.slice(0,i), id = k.slice(i+1);
  if(!P[id]) return;
  if(ch === "M") mBase[id] = v; else if(chanBase[ch]) chanBase[ch][id] = v;
}
/* what a keyframe does besides moving controls: change a channel's source, or
   start a channel's memory again from nothing */
function perfFrameExtras(f, at){
  if(f.src) for(const ch in f.src){
    const spec = perfRec.sources[f.src[ch]];
    if(spec && CHANNELS.indexOf(ch) >= 0){
      applySourceSpec(ch, spec, {quiet:true, noUI: ch !== activeChan, at: Math.max(0, perfRec.t - f.t)});
      if(spec.kind !== "file") SRC[ch].patClock = spec.clock || 0;
      perfSrcAt[ch] = {spec, t:f.t};
    }
  }
  if(f.reset) for(const ch of f.reset) if(CHANNELS.indexOf(ch) >= 0){
    flushChannelState(ch);
    const S = SRC[ch];
    if(S.mode !== "file") S.patClock = (perfSrcAt[ch] && perfSrcAt[ch].spec.clock) || 0;
  }
}
const perfSrcAt = {};                /* ch -> {spec, t}: the source a take put there, and when */
let perfIdx = null, perfIdxRev = -1;
function perfIndex(){
  if(perfIdx && perfIdxRev === perfRec.rev) return perfIdx;
  perfIdx = BI.takeIndex(perfRec.data); perfIdxRev = perfRec.rev;
  return perfIdx;
}
function perfChanged(){ perfRec.rev++; patchDirty++; }
/* the whole rig as the take has it at t: every control, each channel's source */
function perfSeek(t, opts){
  if(!perfRec.data.length) return;
  t = Math.max(0, Math.min(perfRec.len || 0, t));
  const s = BI.takeSample(perfIndex(), t);
  perfRec.t = t;
  for(const k in s.v) if(!perfRec.held.has(k)) perfApply(k, s.v[k]);
  for(const ch in s.src){
    const spec = perfRec.sources[s.src[ch]];
    if(!spec) continue;
    const at = s.srcAt[ch] || 0;
    applySourceSpec(ch, spec, {quiet:true, noUI:true, at: t - at});
    /* a generated source's clock is where it would have got to */
    if(spec.kind !== "file") SRC[ch].patClock = (spec.clock || 0) + (t - at)*(SRC[ch].speed || 1);
    perfSrcAt[ch] = {spec, t:at};
  }
  /* the memory of a channel starts again at a seek: what it would have held
     depends on frames that were never drawn, which is what PRE-ROLL is for */
  if(!opts || !opts.keepState) for(const ch of CHANNELS) flushChannelState(ch);
  perfRec.cursor = BI.takeCursor(perfRec.data, t);
  perfLast = perfFlat();
  perfAudioSync(true);
  syncChanInputUI(); refreshUI(); refreshToggles();
}
let perfLast = null;
function perfStart(){
  perfRec.data = [{t:0, v:perfFlat()}];
  perfRec.sources = []; perfRec.marks = []; perfRec.range = null; perfRec.orig = null; perfRec.audio = null;
  perfRec.held.clear(); perfRec.dubPts.clear(); perfRec.dubFrom.clear();
  perfRec.v = 2;
  perfSrcLast = {};
  perfNoteSources(perfRec.data[0]);
  perfLast = {...perfRec.data[0].v};
  perfRec.mode = "rec"; perfRec.t = 0; perfRec.acc = 0; perfRec.cursor = 0;
  perfChanged();
  refreshPerfUI(); toast("Recording performance — every control you touch is being written down");
}
/* a source change while recording goes into the take as a keyframe's src */
let perfSrcLast = {};
function perfNoteSources(frame){
  for(const ch of CHANNELS){
    const spec = currentSourceSpec(ch);
    const key = BI.sourceKey(spec);
    if(perfSrcLast[ch] === key) continue;
    perfSrcLast[ch] = key;
    let i = perfRec.sources.findIndex(s=>BI.sourceKey(s) === key);
    if(i < 0){ perfRec.sources.push(BI.sourceNormalize(spec)); i = perfRec.sources.length - 1; }
    (frame.src || (frame.src = {}))[ch] = i;
  }
}
function perfStop(){
  if(perfRec.mode === "rec"){
    perfRec.len = perfRec.t;
    if(!perfRec.orig) perfRec.orig = BI.clone(perfRec.data);
  }
  if(perfRec.mode === "play") perfReleaseAll(true);
  perfRec.mode = "off";
  perfAudioSync(false);
  refreshPerfUI();
}
function perfPlay(from){
  if(!perfRec.data.length){ toast("Nothing recorded yet", true); return; }
  perfRec.mode = "play"; perfRec.acc = 0;
  const a = (perfRec.range && perfRec.loop) ? perfRec.range[0] : 0;
  perfSeek(from !== undefined ? from : a);
  refreshPerfUI();
}
function perfClear(){
  perfRec.data = []; perfRec.len = 0; perfRec.mode = "off";
  perfRec.sources = []; perfRec.marks = []; perfRec.range = null; perfRec.orig = null; perfRec.audio = null;
  perfRec.held.clear(); perfRec.dubPts.clear(); perfRec.dubFrom.clear();
  perfChanged(); refreshPerfUI();
}
/* ---- taking over, overdubbing, releasing ---- */
function perfTakeOver(k){
  if(perfRec.held.has(k)) return;
  perfRec.held.add(k);
  if(perfRec.dub){ perfRec.dubFrom.set(k, perfRec.t); perfRec.dubPts.set(k, []); }
  refreshHeldUI();
}
/* hand a control back to the take. With overdub on, what was done with it
   while it was held is written in first; either way it then follows the take
   from where the take has got to. */
function perfRelease(k, quiet){
  if(!perfRec.held.has(k)) return;
  perfRec.held.delete(k);
  const pts = perfRec.dubPts.get(k);
  if(pts && pts.length){
    pushHistory();
    const t0 = perfRec.dubFrom.get(k), t1 = perfRec.t;
    perfRec.data = t1 >= t0 ? BI.takeOverdub(perfRec.data, k, pts, t0, t1)
                            : BI.takeOverdub(perfRec.data, k, pts.filter(p=>p[0] >= t0), t0, perfRec.len);
    perfChanged();
    if(!quiet) toast("Overdub written: "+perfKeyName(k));
  }
  perfRec.dubPts.delete(k); perfRec.dubFrom.delete(k);
  /* back to the take's value right now */
  const s = BI.takeSample(perfIndex(), perfRec.t);
  if(k in s.v) perfApply(k, s.v[k]);
  if(perfLast) perfLast[k] = perfFlat()[k];
  refreshHeldUI(); refreshUIThrottled(true);
}
function perfReleaseAll(quiet){ for(const k of [...perfRec.held]) perfRelease(k, quiet); }
function perfKeyName(k){
  const pk = BI.parseKey(k);
  if(pk.kind === "master") return (P[pk.id] ? P[pk.id].name : pk.id);
  if(pk.kind === "channel") return (P[pk.id] ? P[pk.id].name : pk.id)+" ("+pk.ch+")";
  if(pk.kind === "macro"){ const m = modById(pk.id); return m ? m.name : pk.id; }
  return k.slice(1).toUpperCase();
}
/* the keys a parameter row stands for, on the channel being edited */
function perfKeysFor(p){
  if(p.master) return ["M:"+p.id];
  return linkChans ? CHANNELS.map(ch=>ch+":"+p.id) : [activeChan+":"+p.id];
}
function perfTakeMoves(k){ return perfRec.data.some((f,i)=>i > 0 && (k in f.v)); }
function perfClearKey(k){
  pushHistory();
  const cur = perfFlat()[k];
  perfRec.data = BI.takeClearKey(perfRec.data, k, cur);
  perfChanged();
}
function perfRestoreKey(k){
  if(!perfRec.orig) return false;
  pushHistory();
  perfRec.data = BI.takeRestoreKey(perfRec.data, perfRec.orig, k);
  perfChanged();
  if(perfRec.mode === "play"){ const s = BI.takeSample(perfIndex(), perfRec.t); if(k in s.v) perfApply(k, s.v[k]); }
  return true;
}
/* ---- the passage loop and the marks ---- */
function perfSetIn(){ const b = perfRec.range ? perfRec.range[1] : perfRec.len; perfRec.range = [Math.min(perfRec.t, b), b]; perfChanged(); refreshPerfUI(); }
function perfSetOut(){ const a = perfRec.range ? perfRec.range[0] : 0; perfRec.range = [a, Math.max(perfRec.t, a + 1/PERF_HZ)]; perfChanged(); refreshPerfUI(); }
function perfClearRange(){ perfRec.range = null; perfChanged(); refreshPerfUI(); }
/* ---- the soundtrack a take was made against ---- */
function perfAudioSync(on){
  if(typeof audioFileEl === "undefined" || !audioFileEl || !audioFileEl.src) return;
  const a = perfRec.audio;
  if(!a) return;
  try{
    if(!on){ audioFileEl.pause(); return; }
    const want = (a.offset || 0) + perfRec.t;
    if(Math.abs(audioFileEl.currentTime - want) > 0.08) audioFileEl.currentTime = Math.max(0, want);
    if(perfRec.mode === "play" && audioFileEl.paused && !offline) audioFileEl.play().catch(()=>{});
  }catch(e){}
}
/* where a take wants a channel's clip to be at take time t (offline render) */
function perfVideoTime(ch, t){
  const at = perfSrcAt[ch];
  if(!at || at.spec.kind !== "file" || at.spec.still) return null;
  return (at.spec.in || 0) + (t - at.t)*(at.spec.speed || 1);
}
function updatePerf(dt){
  if(perfRec.mode === "off") return;
  perfRec.t += dt;
  if(perfRec.mode === "rec"){
    perfRec.acc += dt;
    if(perfRec.acc < 1/PERF_HZ) return;
    perfRec.acc = 0;
    const now = perfFlat(), d = BI.takeDiff(perfLast, now);
    const fr = {t:perfRec.t, v:d || {}};
    perfNoteSources(fr);
    if(d) for(const k in d) perfLast[k] = d[k];
    if(d || fr.src) perfRec.data.push(fr);
    perfRec.len = perfRec.t;
    if(perfRec.t > 900) perfStop();     /* fifteen minutes is plenty */
  } else {
    /* anything moved since the take last wrote it was moved by a hand */
    perfRec.acc += dt;
    if(perfLast && perfRec.acc >= 1/PERF_HZ){
      perfRec.acc = 0;
      const now = perfFlat();
      const d = BI.takeDiff(perfLast, now);
      if(d) for(const k in d){
        if(!perfRec.held.has(k)) perfTakeOver(k);
        perfLast[k] = d[k];
      }
      if(perfRec.dub) for(const k of perfRec.held){
        const pts = perfRec.dubPts.get(k);
        if(pts) pts.push([perfRec.t, now[k]]);
      }
    }
    const end = (perfRec.range && perfRec.loop) ? perfRec.range[1] : perfRec.len;
    while(perfRec.cursor < perfRec.data.length && perfRec.data[perfRec.cursor].t <= Math.min(perfRec.t, end)){
      const f = perfRec.data[perfRec.cursor++];
      for(const k in f.v){
        if(perfRec.held.has(k)) continue;
        perfApply(k, f.v[k]);
        if(perfLast) perfLast[k] = f.v[k];
      }
      perfFrameExtras(f);
    }
    if(perfRec.t >= end && (perfRec.cursor >= perfRec.data.length || perfRec.range)){
      if(perfRec.loop){
        /* an overdub that runs over the loop point is written at the end of
           the passage, and carries on recording from its start */
        if(perfRec.dub) for(const k of [...perfRec.held]){
          const pts = perfRec.dubPts.get(k);
          if(pts && pts.length){
            perfRec.data = BI.takeOverdub(perfRec.data, k, pts, perfRec.dubFrom.get(k), end);
            perfChanged();
          }
          perfRec.dubPts.set(k, []);
          perfRec.dubFrom.set(k, perfRec.range ? perfRec.range[0] : 0);
        }
        perfSeek(perfRec.range ? perfRec.range[0] : 0);
      } else { perfStop(); }
    }
    if(!offline && (frameNo % 24) === 0) perfAudioSync(true);
    refreshUIThrottled();
  }
  refreshPerfUI();
}
let uiThrottle = 0;
function refreshUIThrottled(now){
  if(!now && ++uiThrottle % 6) return;
  refreshUI();
}
function perfFmt(t){ return isFinite(t) ? t.toFixed(1) : "0.0"; }
function refreshPerfUI(){
  const st = document.getElementById("perfState");
  if(!st) return;
  const m = perfRec.mode;
  const r = perfRec.range;
  st.textContent = (m==="off" ? (perfRec.len ? "TAKE "+perfFmt(perfRec.len)+"s" : "NO TAKE")
                  : m==="rec" ? "REC "+perfFmt(perfRec.t)+"s"
                  : "PLAY "+perfFmt(perfRec.t)+" / "+perfFmt(perfRec.len)+"s")
                  + (r ? "  ·  LOOP "+perfFmt(r[0])+"–"+perfFmt(r[1]) : "")
                  + (perfRec.held.size ? "  ·  "+perfRec.held.size+" HELD" : "");
  const rb = document.getElementById("perfRecBtn"), pb = document.getElementById("perfPlayBtn"),
        lb = document.getElementById("perfLoopBtn"), db = document.getElementById("perfDubBtn"),
        hb = document.getElementById("perfRelBtn");
  if(rb) rb.classList.toggle("rec-on", m==="rec");
  if(pb) pb.classList.toggle("on", m==="play");
  if(lb) lb.classList.toggle("on", perfRec.loop);
  if(db) db.classList.toggle("rec-on", perfRec.dub);
  if(hb) hb.disabled = !perfRec.held.size;
  const sc = document.getElementById("perfScrub");
  if(sc && !sc.matches(":active")){ sc.max = Math.max(0.01, perfRec.len); sc.value = perfRec.t; }
}
/* a held control is marked on its row, so you can see which ones are yours */
function refreshHeldUI(){
  for(const id in uiRefs){
    const r = uiRefs[id]; if(!r || !r.row) continue;
    const p = P[id];
    const keys = p ? perfKeysFor(p) : [];
    r.row.classList.toggle("held", keys.some(k=>perfRec.held.has(k)));
  }
  refreshPerfUI();
}

/* Crash and reload insurance. A tab crash, an accidental refresh or a laptop
   going flat used to lose the patch, the eight snapshots and the take. */
let patchDirty = 0, autosaveLastJson = "";
function writeAutosave(){
  /* This was gated on a counter that only pushHistory ever incremented, so the
     autosave only wrote when an undo entry was pushed. Everything that does not
     push one — changing a channel's source, every mode toggle, the shader
     editor, the text page — was never recorded, and reopening the window came
     back with the source you had two edits ago. Comparing the payload cannot
     miss anything and cannot need a new call site every time something is
     added: one stringify every seven seconds is nothing next to what the
     render loop is doing. */
  try{
    /* the same patch SAVE writes. A take goes in while it is small enough
       for the browser's storage; a long one is left to SAVE. */
    let st = serializePatch({orig:false});
    let body = JSON.stringify(st);
    if(body.length > 2.5e6 && st.perfTake){ st = serializePatch({take:false}); body = JSON.stringify(st); }
    if(body === autosaveLastJson) return;
    autosaveLastJson = body;
    localStorage.setItem("bendr.autosave", '{"t":' + Date.now() + ',"st":' + body + '}');
  }catch(e){}
}
setInterval(writeAutosave, 7000);
window.addEventListener("beforeunload", writeAutosave);
function restoreAutosave(){
  let saved = null;
  try{ saved = JSON.parse(localStorage.getItem("bendr.autosave") || "null"); }catch(e){}
  if(!saved || !saved.st) return false;
  /* anything older than half a day is more likely to confuse than to help */
  if(Date.now() - (saved.t||0) > 12*3600*1000) return false;
  try{
    pushHistory();
    restoreState(saved.st);
    toast("Picked up where you left off \u2014 press Z for a clean start");
    return true;
  }catch(e){ return false; }
}

/* keyboard */
/* A select that has been used keeps focus, and typingNow then swallows every
   keyboard shortcut - so choosing a transition and then reaching for a bend pad
   did nothing at all. Hand focus back as soon as the choice is made. */
document.addEventListener("change", e=>{
  if(e.target && e.target.tagName === "SELECT") e.target.blur();
}, true);
function typingNow(e){
  const t = e.target;
  return t && (t.tagName==="INPUT" || t.tagName==="SELECT" || t.tagName==="TEXTAREA" || t.isContentEditable);
}
window.addEventListener("keydown", e=>{
  if(typingNow(e)) return;
  const k = e.key.toLowerCase();
  /* with shift held e.key is "!" not "1", so this has to come off e.code */
  if(e.shiftKey && /^Digit[1-8]$/.test(e.code||"")){ window.__snapHit(+e.code.slice(5)-1); return; }
  if(e.shiftKey && (e.code === "KeyR")){ toggleRec(); return; }
  if(!e.shiftKey && k>="1" && k<="9"){ loadPreset(+k-1); return; }
  /* the panic key: empties every buffer that feeds itself, touching no controls */
  if(k==="0"){ flushBuffers(); return; }
  if(k==="v"){ setMultiView(!multiView); return; }
  if(k===" "){ e.preventDefault(); randomizeAll(); return; }
  if(k==="m"){ mutate(); return; }
  if(k==="z"){ if(e.shiftKey) redo(); else undo(); return; }
  if(k==="f"){ document.getElementById("btnFull").click(); return; }
  if(k==="s"){ document.getElementById("btnSnap").click(); return; }
  if(k==="h"){ if(help.classList.contains("show")) help.classList.remove("show"); else window.__openHelp(); return; }
  if(e.key === "Escape" && help.classList.contains("show")){ help.classList.remove("show"); return; }
  /* / used to focus the panel filter, which only ever searched the panel. It
     opens the search that finds anything, anywhere; the filter box is still
     there to narrow what is in front of you. */
  if(k==="/"){ e.preventDefault(); if(window.__findParam) window.__findParam(); else if(window.__focusFilter) window.__focusFilter(); return; }
  if(k==="d"){ setDock(dockTab==="mod" ? "matrix" : "mod"); return; }
  if(k==="p"){ btnPlay.click(); return; }
  if(k==="b"){ if(!e.repeat) setBypass(true); return; }
  if(k==="q"){ bendHeld.sync=true; markBend("sync",true); }
  if(k==="w"){ bendHeld.roll=true; markBend("roll",true); }
  if(k==="e"){ bendHeld.rainbow=true; markBend("rainbow",true); }
  if(k==="r" && !e.metaKey && !e.ctrlKey){ if(e.repeat) return; bendHeld.drop=true; markBend("drop",true); }
  if(k==="t"){ bendHeld.melt=true; markBend("melt",true); }
  if(k==="y"){ bendHeld.kill=true; markBend("kill",true); }
});
window.addEventListener("keyup", e=>{
  if(typingNow(e)) return;
  const k = e.key.toLowerCase();
  if(k==="b") setBypass(false);
  if(k==="q"){ bendHeld.sync=false; markBend("sync",false); }
  if(k==="w"){ bendHeld.roll=false; markBend("roll",false); }
  if(k==="e"){ bendHeld.rainbow=false; markBend("rainbow",false); }
  if(k==="r"){ bendHeld.drop=false; markBend("drop",false); }   /* recording is SHIFT+R */
  if(k==="t"){ bendHeld.melt=false; markBend("melt",false); }
  if(k==="y"){ bendHeld.kill=false; markBend("kill",false); }
});
function markBend(id, on){
  const el = document.querySelector(".bend[data-bend='"+id+"']");
  if(el) el.classList.toggle("held", on);
}

/* drag & drop */
const dropHint = document.getElementById("dropHint");
function isFileDrag(e){
  if(dragStage) return false;                       /* reordering the chain, not dropping a file */
  const t = e.dataTransfer && e.dataTransfer.types;
  return !t || Array.prototype.indexOf.call(t, "Files") !== -1;
}
window.addEventListener("dragover", e=>{
  if(!isFileDrag(e)) return;
  e.preventDefault(); dropHint.classList.add("show");
});
window.addEventListener("dragleave", e=>{ if(e.relatedTarget===null) dropHint.classList.remove("show"); });
/* Several files at once: a patch and the footage it uses, a folder's worth of
   clips, or the files a loaded patch is waiting for. A patch loads first; then
   anything the patch (or an earlier one) is missing is matched by content and
   relinked; whatever is left goes onto the channels in order, starting with
   the one being edited. One file on its own does exactly what it always did. */
window.addEventListener("drop", async e=>{
  dropHint.classList.remove("show");
  if(!isFileDrag(e)) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  if(!files.length) return;
  if(files.length === 1 && !mediaMissing().length){ handleFile(files[0], activeChan); return; }
  const patches = files.filter(f=>/\.json$/i.test(f.name));
  let rest = files.filter(f=>!/\.json$/i.test(f.name));
  if(patches.length) await loadStateFile(patches[0]);
  if(mediaMissing().length && rest.length){
    const got = await mediaRelink(rest);
    rest = rest.filter(f=>!got.some(g=>g.file === f));
    if(got.length) toast("Relinked "+got.length+" file"+(got.length===1?"":"s")
      + (mediaMissing().length ? "  \u00b7  still missing "+mediaMissing().length : ""), !!mediaMissing().length);
  }
  if(patches.length && !rest.length) return;
  let i = CHANNELS.indexOf(activeChan);
  for(const f of rest.slice(0, CHANNELS.length)){
    handleFile(f, CHANNELS[i % CHANNELS.length], {quiet: rest.length > 1});
    i++;
  }
  if(rest.length > 1) toast(Math.min(rest.length, 4)+" files onto "+CHANNELS.slice(0).concat(CHANNELS).slice(CHANNELS.indexOf(activeChan), CHANNELS.indexOf(activeChan)+Math.min(rest.length,4)).join(" ")
    + (rest.length > 4 ? "  \u00b7  the other "+(rest.length-4)+" are in the media bin" : ""));
  for(const f of rest.slice(CHANNELS.length)) mediaEnsure(f);
});


/* ---- codec mosh ---------------------------------------------------------
   Datamoshing done the way it is actually done, rather than approximated with
   a shader. The finished picture is encoded to video every frame; the encoded
   chunks are damaged on the way past; the damaged stream is decoded and the
   result is what you see.

   The whole effect rests on one fact about how video is stored. A keyframe is
   a complete picture. Everything between keyframes is only the difference from
   the frame before, carried mostly as motion vectors: "this block moved here".
   Throw the keyframes away and the decoder never gets a new picture, so it
   keeps applying new movement to an old one. The motion of the current shot
   paints itself onto a picture from before the cut. That is the bloom.

   Nothing here is speculative about the codec: we hand a VideoEncoder real
   frames and hand a VideoDecoder real chunks, and every artefact is the
   decoder's own reaction to a stream it cannot fully resolve. The cost is that
   the pipeline is asynchronous, so the moshed picture lands a frame or two
   behind, and that a decoder pushed this way will occasionally give up, which
   is why there is a resurrection policy below rather than a try/catch.        */

let moshEnc = null, moshDec = null, moshTex = null;
let moshW = 0, moshH = 0;                 /* size the pair was configured for */
let moshCodec = "";                       /* which codec we settled on */
let moshSeen = false;                     /* has a key chunk reached the decoder */
let moshNeedKey = false;                  /* force a key on the next encode */
let moshRing = [];                        /* recent deltas, for re-injection */
let moshLast = null;
let moshStamp = 0;                        /* monotonic stamps for the decoder */
let moshCount = 0;                        /* frames handed to the encoder */
let moshFails = 0;                        /* decoder deaths since the last good run */
let moshGood = 0;                         /* frames decoded since the last death */
let moshBuilding = false;
let moshHasFrame = false;
let moshOff = false;                      /* given up: unsupported or too fragile */
let moshNote = "";
const MOSH_SUPPORTED = (typeof VideoEncoder === "function" && typeof VideoDecoder === "function"
                        && typeof VideoFrame === "function" && typeof EncodedVideoChunk === "function");

/* deterministic-ish cheap noise; Math.random is fine here, this is a fault
   generator and nothing downstream needs to reproduce it */
function moshRnd(){ return Math.random(); }

function moshReset(){
  moshSeen = false; moshNeedKey = true; moshRing.length = 0; moshLast = null;
  moshStamp = 0; moshGood = 0;
}

function moshStop(){
  try{ if(moshEnc && moshEnc.state !== "closed") moshEnc.close(); }catch(e){}
  try{ if(moshDec && moshDec.state !== "closed") moshDec.close(); }catch(e){}
  moshEnc = null; moshDec = null; moshW = 0; moshH = 0; moshHasFrame = false;
  moshReset();
}

/* The decoder is the fragile half: feed it a stream with holes in it for long
   enough and it will eventually error rather than produce a frame. Rebuilding
   it and demanding a fresh keyframe is the correct response, and it is also
   visible in a good way — the picture snaps back and starts falling apart
   again. We only give up entirely if it dies repeatedly without ever managing
   a run of good frames, which means the environment cannot do this at all. */
function moshDied(){
  moshFails++;
  if(moshGood > 30) moshFails = 1;        /* it was working; treat as a one-off */
  if(moshFails > 6){
    moshOff = true; moshNote = "decoder unavailable";
    moshStop();
    return;
  }
  try{ if(moshDec && moshDec.state !== "closed") moshDec.close(); }catch(e){}
  moshDec = null;
  moshReset();
}

async function moshBuild(w, h){
  if(moshBuilding || moshOff || !MOSH_SUPPORTED) return;
  moshBuilding = true;
  moshStop();
  /* even dimensions, and small enough that a software encoder keeps up */
  w = Math.max(64, w & ~1); h = Math.max(64, h & ~1);
  const CANDIDATES = [
    {codec:"avc1.42001f", extra:{avc:{format:"annexb"}}, dec:{}},
    {codec:"vp8",         extra:{},                      dec:{}},
    {codec:"vp09.00.10.08", extra:{},                    dec:{}},
  ];
  try{
    for(const c of CANDIDATES){
      const ecfg = Object.assign({codec:c.codec, width:w, height:h, framerate:30,
                                  bitrate:2_000_000, latencyMode:"realtime"}, c.extra);
      let ok = false;
      try{ ok = (await VideoEncoder.isConfigSupported(ecfg)).supported; }catch(e){ ok = false; }
      if(!ok) continue;
      const dcfg = Object.assign({codec:c.codec, codedWidth:w, codedHeight:h,
                                  optimizeForLatency:true}, c.dec);
      try{ if(!(await VideoDecoder.isConfigSupported(dcfg)).supported) continue; }catch(e){ continue; }
      const enc = new VideoEncoder({output:(chunk)=>moshChunk(chunk), error:()=>{ moshStop(); }});
      const dec = new VideoDecoder({output:(frame)=>{ moshGood++; moshUpload(frame); },
                                    error:()=>{ moshDied(); }});
      enc.configure(ecfg); dec.configure(dcfg);
      moshEnc = enc; moshDec = dec; moshW = w; moshH = h; moshCodec = c.codec;
      moshReset();
      moshNote = c.codec;
      break;
    }
    if(!moshEnc){ moshOff = true; moshNote = "no codec"; }
  }catch(e){
    moshOff = true; moshNote = "unavailable";
  }
  moshBuilding = false;
}

/* EncodedVideoChunk is immutable and single-use as far as timestamps go, so we
   keep our own copies: the bytes plus the type. Re-emitting means building a
   fresh chunk with the next stamp, which is what lets the same difference be
   applied more than once. */
function moshCopy(c){
  const b = new Uint8Array(c.byteLength);
  c.copyTo(b);
  return {type:c.type, data:b};
}
function moshEmit(rec){
  if(!moshDec || moshDec.state !== "configured") return;
  if(moshDec.decodeQueueSize > 6) return;        /* never build latency */
  moshStamp += 33333;
  try{
    moshDec.decode(new EncodedVideoChunk({type:rec.type, timestamp:moshStamp,
                                          duration:33333, data:rec.data}));
  }catch(e){ moshDied(); }
}

function moshChunk(chunk){
  if(!moshDec) return;
  const rec = moshCopy(chunk);
  const rate = mCur.moshRate;
  if(rec.type === "key"){
    /* the decoder needs exactly one whole picture to have something to damage */
    if(!moshSeen || moshNeedKey){ moshSeen = true; moshNeedKey = false; moshEmit(rec); return; }
    if(moshRnd() < mCur.moshKey) return;         /* the removal that makes the effect */
    moshEmit(rec);
    return;
  }
  moshRing.push(rec);
  if(moshRing.length > 90) moshRing.shift();
  moshLast = rec;
  if(!moshSeen) return;                          /* nothing to apply movement to yet */
  if(moshRnd() < mCur.moshSkip*rate) return;     /* the picture stalls */
  moshEmit(rec);
  if(moshRnd() < mCur.moshHold*rate){
    /* the same movement applied again, to a picture it was never measured from */
    const n = 1 + Math.floor(moshRnd()*mCur.moshHold*5);
    for(let i=0;i<n;i++) moshEmit(rec);
  }
  if(moshRnd() < mCur.moshShuffle*rate && moshRing.length > 10){
    moshEmit(moshRing[Math.floor(moshRnd()*(moshRing.length-6))]);
  }
}

function moshUpload(frame){
  try{
    if(!moshTex){
      moshTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, moshTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, moshTex);
    /* the decoded frame is top-down; everything else here is bottom-up */
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    moshHasFrame = true;
  }catch(e){ /* a frame we cannot upload is a frame we skip */ }
  try{ frame.close(); }catch(e){}
}

/* called once per rendered frame, with the finished picture on the canvas */
function moshPush(){
  if(moshOff || !MOSH_SUPPORTED) return;
  /* the offline render advances frames as fast as it can, and the codec pair is
     asynchronous, so feeding it there would queue without bound and land the
     wrong picture on the wrong frame. It is a realtime stage. */
  if(offline){ if(moshEnc) moshStop(); return; }
  if(mCur.moshAmt < 0.003){
    if(moshEnc) moshStop();
    return;
  }
  /* Keep the round trip cheap. A software encoder has to finish inside a frame
     or the queue grows without bound and the picture falls further behind every
     second, so this is capped well below the processing resolution. It also
     happens to be the right look: the artefact is the codec, not the detail. */
  const tw = Math.min(640, canvas.width), th = Math.round(tw * canvas.height / Math.max(1,canvas.width));
  if(!moshEnc || Math.abs(moshW - (tw & ~1)) > 1 || Math.abs(moshH - (th & ~1)) > 1){
    moshBuild(tw, th);
    return;
  }
  if(!moshDec){                               /* rebuilt after a death */
    try{
      moshDec = new VideoDecoder({output:(frame)=>{ moshGood++; moshUpload(frame); },
                                  error:()=>{ moshDied(); }});
      moshDec.configure({codec:moshCodec, codedWidth:moshW, codedHeight:moshH, optimizeForLatency:true});
      moshNeedKey = true; moshSeen = false;
    }catch(e){ moshDied(); return; }
  }
  if(moshEnc.state !== "configured") return;
  if(moshEnc.encodeQueueSize > 2) return;
  /* bitrate starve: the encoder spends what it has on movement and lets the
     detail go, which is where the blocking comes from */
  const q = mCur.moshQ;
  const want = Math.round(4_000_000 * Math.pow(0.02, q));
  if(Math.abs(want - (moshEnc.__br||0)) > want*0.25){
    try{ moshEnc.configure({codec:moshCodec, width:moshW, height:moshH, framerate:30,
                            bitrate:want, latencyMode:"realtime",
                            avc: moshCodec.indexOf("avc") === 0 ? {format:"annexb"} : undefined});
         moshEnc.__br = want; moshNeedKey = true; moshSeen = false; }catch(e){}
  }
  let vf = null;
  try{ vf = new VideoFrame(canvas, {timestamp: (moshCount++)*33333, duration:33333}); }
  catch(e){ return; }
  const period = Math.max(2, Math.round((1 - mCur.moshResync)*300) + 2);
  const wantKey = !moshSeen || moshNeedKey || (mCur.moshResync > 0.003 && (moshCount % period) === 0);
  try{ moshEnc.encode(vf, {keyFrame: wantKey}); }catch(e){ moshStop(); }
  try{ vf.close(); }catch(e){}
}

/* blend the decoded picture over the clean one, straight to the screen */
function moshDraw(){
  if(!moshHasFrame || !moshTex || mCur.moshAmt < 0.003) return;
  const a = Math.min(1, mCur.moshAmt);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0,0,canvas.width,canvas.height);
  gl.enable(gl.BLEND);
  gl.blendColor(0,0,0,a);
  gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
  gl.useProgram(progCOPY.prog);
  gl.uniform2f(U(progCOPY,"u_res"), canvas.width, canvas.height);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, moshTex);
  gl.uniform1i(U(progCOPY,"u_tex"), 0);
  draw();
  gl.disable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
}
function refreshMarksUI(){
  const mk = document.getElementById("perfMarks");
  if(!mk) return;
  mk.innerHTML = "";
  const o0 = document.createElement("option"); o0.value = ""; o0.textContent = perfRec.marks.length ? "JUMP TO MARK…" : "NO MARKS"; mk.appendChild(o0);
  perfRec.marks.forEach((m,i)=>{
    const o = document.createElement("option"); o.value = i;
    o.textContent = perfFmt(m.t)+"s  "+String(m.name || ("MARK "+(i+1))).toUpperCase().slice(0,40);
    mk.appendChild(o);
  });
}

/* Everything that carries on from frame to frame, back to the start: the
   modulators' phases, the beat clock, content analysis, every buffer the
   picture feeds back through, and the frame counter. A take rendered after
   this, with the same seed, is the same file every time. */
function engineReset(){
  beatPhase = 0; beatCount = 0;
  chaosState.cur = 0; chaosState.target = 0; chaosState.timer = 0;
  spikeV = 0;
  for(const m of mods){
    if(m.type === "lfo"){ m.phase = 0; m.snh = 0; m.lastPh = 0; m.d = 0; }
    else if(m.type === "env"){ m.level = 0; m.stage = "d"; m.prevGate = false; m.gate = false; m.avg = 0; m.beat = 0; }
  }
  if(typeof modVal !== "undefined") for(const k in modVal) modVal[k] = 0;
  anaPrev.fill(0); anaWasOn = false;
  if(typeof mdAvg !== "undefined") mdAvg = 0.02;
  if(typeof motionPeak !== "undefined") motionPeak = 0.05;
  if(typeof cutV !== "undefined") cutV = 0;
  flushBuffers();
  for(const ch of CHANNELS){ flushChannelState(ch); SRC[ch].patClock = 0; }
  if(typeof fieldPrev !== "undefined" && fieldPrev) clearRT(fieldPrev);
  if(typeof fieldOut !== "undefined" && fieldOut) clearRT(fieldOut);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  frameNo = 0; gradeHuePhase = 0;
}
