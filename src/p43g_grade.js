/* ---------------- GRADE and FRAME GUARD ----------------
   The last two things that happen to the picture.

   GRADE is a colour grade over the finished frame. It runs after the display
   pass, the codec round trip and the phosphor and rescan stores have all read
   the frame, so nothing downstream of it feeds back: a grade never compounds
   through a loop. Its controls are ordinary parameters (they modulate, record,
   learn, snapshot, morph and render offline like any other) and the maths that
   turns them into shader uniforms lives in BENDR_INTERCHANGE, so any app that
   grades a picture the BENDR way computes exactly the same numbers. At its
   defaults the grade is neutral and draws nothing at all, so a patch that never
   touches it looks exactly as it did before GRADE existed.

   FRAME GUARD keeps the picture a full-frame rectangle while everything inside
   it carries on. It is a set of switches rather than sliders, because the
   question it answers ("may the frame leave its edges?") is a yes or a no, and
   it works on the values AFTER modulation, bends and morph, so nothing can
   bring the edges back. Each channel can follow the master setting or carry
   its own. FREE, the default, changes nothing. */

let gradePalette = [];                 /* hex strings, at most 32 */
let gradeHuePhase = 0;                 /* the HUE CYCLE's running turn */
let frameGuard = BI.guardDefault("free");
const frameGuardCh = {};               /* ch -> its own settings; absent follows the master */
const GRADE_PAL_MAX = 32;

/* a few palettes to start from; anything can be edited swatch by swatch */
const GRADE_PALETTES = [
  ["8-COLOUR HOME MICRO", ["#000000","#0000d7","#d70000","#d700d7","#00d700","#00d7d7","#d7d700","#d7d7d7"]],
  ["4-TONE GREEN LCD", ["#0f380f","#306230","#8bac0f","#9bbc0f"]],
  ["CYAN MAGENTA DUO", ["#000000","#55ffff","#ff55ff","#ffffff"]],
  ["AMBER TERMINAL", ["#120800","#5a2a00","#c46a00","#ffb000"]],
  ["SEPIA PRINT", ["#1b120b","#4a3424","#8a6a4a","#d8c3a0","#f4ead8"]],
  ["SODIUM NIGHT", ["#05040a","#2a1a3a","#8a3a1a","#e07a1a","#ffd27a"]],
  ["RISO PINK BLUE", ["#1a1a3a","#0078bf","#ff48b0","#f4f0e6"]],
  ["THERMAL", ["#000010","#3a0a6a","#b0105a","#f05a10","#ffd030","#ffffe0"]]
];

function guardFor(ch){ return frameGuardCh[ch] || frameGuard; }
function guardActive(){
  if(frameGuard.mode !== "free") return true;
  for(const ch of CHANNELS) if(frameGuardCh[ch] && frameGuardCh[ch].mode !== "free") return true;
  return false;
}
/* the frame stage's edge mode for a channel: its own EDGE switch while the
   guard is FREE, the guard's EDGE FILL otherwise */
function guardEdgeFor(ch){
  if(secBypass.guard) return edgeMode;
  const s = guardFor(ch);
  return s.mode === "free" ? edgeMode : BI.guardEdgeMode(s);
}
const GUARD_CH_IDS = (()=>{
  const ids = new Set(["srcRot","srcZoom","srcX","srcY","shake"]);
  for(const f of BI.GUARD_FEATURES) if(f.ch) for(const k in f.ch) ids.add(k);
  return [...ids].filter(id=>P[id] && !P[id].master);
})();
const GUARD_M_IDS = (()=>{
  const ids = new Set(["lensDist"]);
  for(const f of BI.GUARD_FEATURES) if(f.m) for(const k in f.m) ids.add(k);
  return [...ids].filter(id=>P[id] && P[id].master);
})();
function guardLim(id, v){ const p = P[id]; return p ? Math.min(p.max, Math.max(p.min, v)) : v; }
/* called at the very end of applyParams, on the current values */
function guardApplyParams(){
  if(!guardActive()) return;
  const rAsp = procW/procH;
  for(const ch of CHANNELS){
    const s = guardFor(ch);
    if(s.mode === "free") continue;
    const cc = chanCur[ch], before = {};
    for(const id of GUARD_CH_IDS) before[id] = cc[id];
    const S = SRC[ch];
    const asp = (S && S.aspect > 0) ? S.aspect/rAsp : 1;
    BI.guardChannel(cc, s, asp, guardLim);
    for(const id of GUARD_CH_IDS) if(cc[id] !== before[id]) curTouched.add(ch+":"+id);
  }
  if(frameGuard.mode !== "free"){
    const before = {};
    for(const id of GUARD_M_IDS) before[id] = mCur[id];
    BI.guardMaster(mCur, frameGuard);
    for(const id of GUARD_M_IDS) if(mCur[id] !== before[id]) curTouched.add("M:"+id);
  }
}

/* ---- the grade pass ---- */
const FS_GRADE = COMMON +
"uniform sampler2D u_src;\n" +
"uniform float u_exposure,u_black,u_white,u_contrast,u_bright,u_gamma,u_sat,u_vib,u_hue;\n" +
"uniform vec3 u_gain,u_spot;\n" +
"uniform float u_swap,u_swapAmt,u_iso,u_isoAmt,u_falseCol,u_thresh,u_gradMap;\n" +
"uniform float u_palMethod,u_palAmt,u_palSmooth,u_ditherKind,u_ditherAmt,u_palN;\n" +
"uniform vec3 u_pal[32];\n" +
"float bayer(vec2 p, float k){\n" +
"  vec2 a=mod(floor(p),2.0), b=mod(floor(p*0.5),2.0), c=mod(floor(p*0.25),2.0);\n" +
"  if(k<0.5) return (2.0*a.x+3.0*a.y-4.0*a.x*a.y+0.5)/4.0;\n" +
"  float v4=(2.0*a.x+3.0*a.y-4.0*a.x*a.y)*4.0+(2.0*b.x+3.0*b.y-4.0*b.x*b.y);\n" +
"  if(k<1.5) return (v4+0.5)/16.0;\n" +
"  float v8=v4*4.0+(2.0*c.x+3.0*c.y-4.0*c.x*c.y);\n" +
"  if(k<2.5) return (v8+0.5)/64.0;\n" +
"  return h21(floor(p)*0.0137+0.31);\n" +
"}\n" +
"vec3 palAt(int i){ return u_pal[clamp(i,0,31)]; }\n" +
"vec3 nearestPal(vec3 c){\n" +
"  vec3 best=palAt(0); float bd=1e9;\n" +
"  for(int i=0;i<32;i++){ if(float(i)>=u_palN) break; vec3 d=c-u_pal[i]; d*=vec3(0.30,0.59,0.11)*3.0+0.2; float e=dot(d,d); if(e<bd){bd=e;best=u_pal[i];} }\n" +
"  return best;\n" +
"}\n" +
"vec3 gradPal(float y, float smooth_){\n" +
"  float p=clamp(y,0.0,1.0)*(u_palN-1.0); float n0=floor(p); float fr=p-n0;\n" +
"  if(smooth_<0.5) fr=step(0.5,fr);\n" +
"  return mix(palAt(int(n0)), palAt(int(min(n0+1.0,u_palN-1.0))), fr);\n" +
"}\n" +
"vec3 heat(float y){ return clamp(vec3(1.5-abs(4.0*y-3.0), 1.5-abs(4.0*y-2.0), 1.5-abs(4.0*y-1.0)),0.0,1.0); }\n" +
"vec3 swapc(vec3 c, float m){\n" +
"  if(m<0.5) return c; if(m<1.5) return c.rbg; if(m<2.5) return c.grb; if(m<3.5) return c.gbr; if(m<4.5) return c.brg; return c.bgr;\n" +
"}\n" +
"void main(){\n" +
"  vec2 uv=gl_FragCoord.xy/u_res;\n" +
"  vec3 c=texture(u_src,uv).rgb;\n" +
"  c*=exp2(u_exposure)*u_gain;\n" +
"  c=(c-u_black)/max(1e-3,u_white-u_black);\n" +
"  c=(c-0.5)*u_contrast+0.5+u_bright;\n" +
"  c=pow(max(c,0.0),vec3(1.0/max(0.05,u_gamma)));\n" +
"  vec3 y=rgb2yiq(c);\n" +
"  float a=u_hue*6.2831853; float ca=cos(a), sa=sin(a);\n" +
"  y.yz=vec2(y.y*ca-y.z*sa, y.y*sa+y.z*ca);\n" +
"  float chromaN=min(1.0,length(y.yz)/0.5);\n" +
"  y.yz*=u_sat*(1.0+u_vib*(1.0-chromaN));\n" +
"  c=clamp(yiq2rgb(y),0.0,1.0);\n" +
"  if(u_swapAmt>0.0) c=mix(c,swapc(c,u_swap),clamp(u_swapAmt,0.0,1.0));\n" +
"  if(u_isoAmt>0.0){ float v=u_iso<0.5?c.r:(u_iso<1.5?c.g:c.b); vec3 iso=u_iso<0.5?vec3(v,0.0,0.0):(u_iso<1.5?vec3(0.0,v,0.0):vec3(0.0,0.0,v)); c=mix(c,iso,clamp(u_isoAmt,0.0,1.0)); }\n" +
"  float L=dot(c,vec3(0.299,0.587,0.114));\n" +
"  if(u_falseCol>0.0) c=mix(c,heat(L),u_falseCol);\n" +
"  if(u_gradMap>0.0){ vec3 g = u_palN>1.5 ? gradPal(L,1.0) : mix(vec3(0.0), u_spot, smoothstep(0.0,1.0,L)) + vec3(smoothstep(0.75,1.0,L)); c=mix(c,g,u_gradMap); }\n" +
"  float dth = u_ditherAmt>0.0 ? (bayer(gl_FragCoord.xy, u_ditherKind)-0.5)*u_ditherAmt : 0.0;\n" +
"  if(u_thresh>0.0){ L=dot(c,vec3(0.299,0.587,0.114)); vec3 t = (L+dth*0.5)>0.5 ? u_spot : vec3(0.0); c=mix(c,t,u_thresh); }\n" +
"  if(u_palN>0.5 && u_palAmt>0.0){\n" +
"    L=dot(c,vec3(0.299,0.587,0.114));\n" +
"    vec3 p;\n" +
"    if(u_palMethod<1.5){ vec3 n=nearestPal(c); vec3 ny=rgb2yiq(n), cy=rgb2yiq(c); p=yiq2rgb(vec3(cy.x, mix(cy.yz, ny.yz, 0.85))); }\n" +
"    else if(u_palMethod<2.5){ p=gradPal(L, u_palSmooth); }\n" +
"    else if(u_palMethod<3.5){ p=nearestPal(c); }\n" +
"    else if(u_palMethod<4.5){ p=nearestPal(clamp(c+vec3(dth==0.0?(bayer(gl_FragCoord.xy,u_ditherKind)-0.5)*0.35:dth*0.35),0.0,1.0)); }\n" +
"    else { vec3 avg=vec3(0.0); for(int i=0;i<32;i++){ if(float(i)>=u_palN) break; avg+=u_pal[i]; } avg/=max(1.0,u_palN); p=clamp(L*avg/max(0.15,dot(avg,vec3(0.299,0.587,0.114))),0.0,1.0); }\n" +
"    c=mix(c,clamp(p,0.0,1.0),u_palAmt);\n" +
"  } else if(u_ditherAmt>0.0){ c=floor(c*4.0+0.5+dth*1.0)/4.0; }\n" +
"  O=vec4(clamp(c,0.0,1.0),1.0);\n" +
"}\n";
const progGRADE = makeProg(FS_GRADE);
let gradeTex = null, gradeW = 0, gradeH = 0;
const gradePalBuf = new Float32Array(96);
/* the uniforms this frame, or null for none: the shared maths, on the
   current (modulated, recorded, morphed) values */
function gradeNow(){
  return BI.gradeUniforms(id=>mCur[id], gradePalette, gradeHuePhase);
}
function gradeAdvance(dt){
  const cyc = mCur.gradeCycle || 0;
  if(cyc === 0) return;
  /* turns per eight bars, which is thirty-two beats */
  gradeHuePhase += dt*cyc*Math.max(0, Math.min(1, mCur.gradeMix))*(bpm/60)/32;
  gradeHuePhase -= Math.floor(gradeHuePhase);
}
let gradeLast = null;
function gradePass(dt){
  gradeAdvance(dt);
  const f = gradeNow();
  gradeLast = f;
  if(!f || ctxLost) return;
  const w = canvas.width, h = canvas.height;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.activeTexture(gl.TEXTURE0);
  if(!gradeTex || gradeW !== w || gradeH !== h){
    if(gradeTex) gl.deleteTexture(gradeTex);
    gradeTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, gradeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gradeW = w; gradeH = h;
  } else gl.bindTexture(gl.TEXTURE_2D, gradeTex);
  gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
  const blend = gl.isEnabled(gl.BLEND);
  if(blend) gl.disable(gl.BLEND);
  gl.viewport(0, 0, w, h);
  const pr = progGRADE;
  gl.useProgram(pr.prog);
  gl.uniform2f(U(pr,"u_res"), w, h);
  gl.uniform1i(U(pr,"u_src"), 0);
  gl.uniform1f(U(pr,"u_exposure"), f.exposure); gl.uniform3f(U(pr,"u_gain"), f.gain[0], f.gain[1], f.gain[2]);
  gl.uniform1f(U(pr,"u_black"), f.black); gl.uniform1f(U(pr,"u_white"), f.white);
  gl.uniform1f(U(pr,"u_contrast"), f.contrast); gl.uniform1f(U(pr,"u_bright"), f.bright); gl.uniform1f(U(pr,"u_gamma"), f.gamma);
  gl.uniform1f(U(pr,"u_sat"), f.sat); gl.uniform1f(U(pr,"u_vib"), f.vib); gl.uniform1f(U(pr,"u_hue"), f.hue);
  gl.uniform1f(U(pr,"u_swap"), f.swap); gl.uniform1f(U(pr,"u_swapAmt"), f.swapAmt);
  gl.uniform1f(U(pr,"u_iso"), f.iso); gl.uniform1f(U(pr,"u_isoAmt"), f.isoAmt);
  gl.uniform1f(U(pr,"u_falseCol"), f.falseCol); gl.uniform1f(U(pr,"u_thresh"), f.thresh);
  gl.uniform3f(U(pr,"u_spot"), f.spot[0], f.spot[1], f.spot[2]);
  gl.uniform1f(U(pr,"u_gradMap"), f.gradMap);
  gl.uniform1f(U(pr,"u_palMethod"), f.palMethod); gl.uniform1f(U(pr,"u_palAmt"), f.palAmt); gl.uniform1f(U(pr,"u_palSmooth"), f.palSmooth);
  gl.uniform1f(U(pr,"u_ditherKind"), f.ditherKind); gl.uniform1f(U(pr,"u_ditherAmt"), f.ditherAmt);
  gl.uniform1f(U(pr,"u_palN"), f.palN);
  gradePalBuf.fill(0);
  for(let i=0;i<Math.min(96, f.pal.length);i++) gradePalBuf[i] = f.pal[i];
  gl.uniform3fv(U(pr,"u_pal[0]"), gradePalBuf);
  draw();
  if(blend) gl.enable(gl.BLEND);
}

/* ---- state helpers for save, snapshots and takes ---- */
function gradeGuardState(){
  const ch = {};
  for(const c of CHANNELS) if(frameGuardCh[c]) ch[c] = BI.clone(frameGuardCh[c]);
  return {gradePalette: gradePalette.slice(), frameGuard: Object.assign(BI.clone(frameGuard), Object.keys(ch).length ? {chan: ch} : {})};
}
function setGradePalette(list){
  gradePalette = BI.paletteFrom(list || []).map(h=>h.length === 4 ? "#"+h[1]+h[1]+h[2]+h[2]+h[3]+h[3] : h).slice(0, GRADE_PAL_MAX);
  refreshGradeUI();
}
function setFrameGuard(s){
  const n = BI.guardNormalize(s);
  frameGuard = n;
  for(const c of CHANNELS) delete frameGuardCh[c];
  if(s && s.chan) for(const c of CHANNELS) if(s.chan[c]) frameGuardCh[c] = BI.guardNormalize(s.chan[c]);
  refreshGuardUI();
}
function setFrameGuardChannel(ch, s){
  if(!s) delete frameGuardCh[ch];
  else frameGuardCh[ch] = BI.guardNormalize(s);
  refreshGuardUI();
}
function resetGradeGuard(){
  gradePalette = []; gradeHuePhase = 0;
  frameGuard = BI.guardDefault("free");
  for(const c of CHANNELS) delete frameGuardCh[c];
  refreshGradeUI(); refreshGuardUI();
}
function applyGradeGuardState(st){
  if(!st) return;
  if(st.gradePalette !== undefined) setGradePalette(st.gradePalette);
  if(st.frameGuard !== undefined) setFrameGuard(st.frameGuard);
}

/* A GRADE roll that looks like a grade: corrections near neutral, one or two
   creative processes, and a palette now and then. A uniform roll of every row
   gives exposure at +4 stops and white level at a quarter, which is not a
   look, it is a fault. */
function rollGrade(){
  const r = Math.random, pick = a=>a[Math.floor(r()*a.length)];
  const v = {};
  for(const id in BI.GRADE_NEUTRAL) v[id] = BI.GRADE_NEUTRAL[id];
  v.gradeExposure = (r()*2-1)*0.5;
  v.gradeBlack = (r()*2-1)*0.06;
  v.gradeWhite = 1 + (r()*2-1)*0.12;
  v.gradeContrast = 0.85 + r()*0.6;
  v.gradeGamma = 0.8 + r()*0.45;
  v.gradeSat = r() < 0.15 ? r()*0.3 : 0.6 + r()*1.1;
  v.gradeVib = (r()*2-1)*0.5;
  v.gradeWarmth = (r()*2-1)*0.45;
  v.gradeTint = (r()*2-1)*0.25;
  if(r() < 0.35) v.gradeHue = (r()*2-1)*0.5;
  const creative = Math.floor(r()*3);
  const procs = ["swap","iso","false","thresh","grad","pal","dither"];
  for(let i=0;i<creative;i++){
    const p = pick(procs);
    if(p === "swap"){ v.gradeSwapOrder = 1 + Math.floor(r()*5); v.gradeSwap = 0.4 + r()*0.6; }
    if(p === "iso"){ v.gradeIsoCh = Math.floor(r()*3); v.gradeIso = 0.3 + r()*0.7; }
    if(p === "false") v.gradeFalse = 0.3 + r()*0.7;
    if(p === "thresh"){ v.gradeThresh = 0.5 + r()*0.5; v.gradeSpot = r(); }
    if(p === "grad"){ v.gradeGradMap = 0.4 + r()*0.6; v.gradeSpot = r(); }
    if(p === "pal"){ v.gradePal = 0.4 + r()*0.6; v.gradePalMethod = 1 + Math.floor(r()*5); v.gradePalSmooth = r() < 0.5 ? 0 : 1;
      if(!gradePalette.length) setGradePalette(pick(GRADE_PALETTES)[1]); }
    if(p === "dither"){ v.gradeDither = 0.3 + r()*0.7; v.gradeDitherKind = Math.floor(r()*4); }
  }
  for(const id in v) if(P[id]){
    v[id] = Math.min(P[id].max, Math.max(P[id].min, v[id]));
    mBase[id] = v[id]; morphOverride.add("M:"+id);
  }
}

/* ---- panel ---- */
let gradeUI = null, guardUI = null, guardScope = "M";
function gradeExtras(d){
  const box = document.createElement("div"); box.className = "gradepal";
  const head = document.createElement("div"); head.className = "trow";
  const sel = document.createElement("select"); sel.id = "selGradePal";
  attachTip(sel, "PALETTE", "The colours PALETTE, RESTRICT and GRADIENT MAP work with. Pick a starting palette here and then edit it swatch by swatch: click a swatch to change it, right-click to take it out.",
    "An empty palette restricts to an eight-colour home computer set and maps to a duotone on the SPOT HUE.");
  const o0 = document.createElement("option"); o0.value = ""; o0.textContent = "PALETTE…"; sel.appendChild(o0);
  GRADE_PALETTES.forEach((p,i)=>{ const o = document.createElement("option"); o.value = i; o.textContent = p[0]; sel.appendChild(o); });
  sel.onchange = ()=>{
    if(sel.value === "") return;
    pushHistory(); setGradePalette(GRADE_PALETTES[+sel.value][1]); sel.value = "";
  };
  const add = document.createElement("button"); add.textContent = "+ COLOUR";
  attachTip(add, "ADD A COLOUR", "Adds a swatch to the palette (up to "+GRADE_PAL_MAX+").");
  add.onclick = ()=>{
    if(gradePalette.length >= GRADE_PAL_MAX) return;
    pushHistory(); setGradePalette(gradePalette.concat([gradePalette.length ? gradePalette[gradePalette.length-1] : "#808080"]));
  };
  const clr = document.createElement("button"); clr.textContent = "CLEAR";
  attachTip(clr, "CLEAR PALETTE", "Empties the palette. The palette controls fall back to their built-in colours.");
  clr.onclick = ()=>{ pushHistory(); setGradePalette([]); };
  head.appendChild(sel); head.appendChild(add); head.appendChild(clr);
  const sw = document.createElement("div"); sw.className = "palsw";
  box.appendChild(head); box.appendChild(sw);
  d.appendChild(box);
  gradeUI = {sw};
  refreshGradeUI();
}
function refreshGradeUI(){
  if(!gradeUI) return;
  const sw = gradeUI.sw;
  sw.innerHTML = "";
  if(!gradePalette.length){
    const e = document.createElement("span"); e.className = "paldim"; e.textContent = "NO PALETTE";
    sw.appendChild(e);
  }
  gradePalette.forEach((hex, i)=>{
    const s = document.createElement("input"); s.type = "color"; s.value = hex; s.className = "palcell";
    s.title = hex + " · right-click to remove";
    s.addEventListener("pointerdown", ()=>pushHistory());
    s.oninput = ()=>{ gradePalette[i] = s.value; };
    s.oncontextmenu = e=>{ e.preventDefault(); pushHistory(); const n = gradePalette.slice(); n.splice(i,1); setGradePalette(n); };
    sw.appendChild(s);
  });
}
function guardExtras(d){
  const box = document.createElement("div"); box.className = "guardbox";
  const r1 = document.createElement("div"); r1.className = "trow";
  const scope = document.createElement("select"); scope.id = "selGuardScope";
  attachTip(scope, "WHICH FRAME", "The guard for the master output and every channel that follows it, or one channel's own setting.",
    "A channel set to FOLLOW takes the master's guard. A channel with its own guard keeps it whatever the master does.");
  [["M","ALL CHANNELS"]].concat(CHANNELS.map(c=>[c,"CHANNEL "+c])).forEach(([v,t])=>{
    const o = document.createElement("option"); o.value = v; o.textContent = t; scope.appendChild(o);
  });
  scope.value = guardScope;
  scope.onchange = ()=>{ guardScope = scope.value; refreshGuardUI(); };
  const mode = document.createElement("select"); mode.id = "selGuardMode";
  attachTip(mode, "GUARD MODE",
    "FREE: nothing is held, the default. PROTECTED: the frame stays a full rectangle; effects that pull it off its edges are held at zero and movements are covered by the EDGE FILL. STRICT: PROTECTED, and the vignette, bezel, glass and display furniture come off too.",
    "Each switch below can be set by hand, which overrides the mode for that one thing.");
  const own = document.createElement("option"); own.value = "follow"; own.textContent = "FOLLOW ALL CHANNELS"; mode.appendChild(own);
  BI.GUARD_MODES.forEach(m=>{ const o = document.createElement("option"); o.value = m; o.textContent = m.toUpperCase(); mode.appendChild(o); });
  mode.onchange = ()=>{
    pushHistory();
    if(guardScope === "M"){ const s = BI.clone(frameGuard); s.mode = mode.value === "follow" ? "free" : mode.value; if(s.mode === "free") s.allow = {}; frameGuard = BI.guardNormalize(s); }
    else if(mode.value === "follow") delete frameGuardCh[guardScope];
    else { const s = BI.clone(guardFor(guardScope)); s.mode = mode.value; frameGuardCh[guardScope] = BI.guardNormalize(s); }
    bumpParams(); refreshGuardUI();
  };
  const edge = document.createElement("select"); edge.id = "selGuardEdge";
  attachTip(edge, "EDGE FILL", "What covers the frame when an allowed movement would show its edge. OVERSCAN zooms in just enough; MIRROR and WRAP fill with the picture folded or tiled; CLAMP scales the movement back; BLACK shows the edge.");
  BI.GUARD_EDGES.forEach(e=>{ const o = document.createElement("option"); o.value = e; o.textContent = "EDGE: "+e.toUpperCase(); edge.appendChild(o); });
  edge.onchange = ()=>{
    pushHistory();
    const s = BI.clone(guardScope === "M" ? frameGuard : guardFor(guardScope));
    s.edge = edge.value;
    if(guardScope === "M") frameGuard = BI.guardNormalize(s); else frameGuardCh[guardScope] = BI.guardNormalize(s);
    bumpParams(); refreshGuardUI();
  };
  r1.appendChild(scope); r1.appendChild(mode); r1.appendChild(edge);
  box.appendChild(r1);
  const grid = document.createElement("div"); grid.className = "guardgrid";
  const cells = {};
  for(const f of BI.GUARD_FEATURES){
    const b = document.createElement("button"); b.className = "guardcell";
    attachTip(b, f.label, f.tip, "Click to cycle: as the mode says · always allowed · always held");
    b.onclick = ()=>{
      const target = guardScope === "M" ? frameGuard : frameGuardCh[guardScope];
      if(!target || target.mode === "free") return;
      pushHistory();
      const cur = target.allow[f.id];
      if(cur === undefined) target.allow[f.id] = true;
      else if(cur === true) target.allow[f.id] = false;
      else delete target.allow[f.id];
      bumpParams(); refreshGuardUI();
    };
    grid.appendChild(b); cells[f.id] = b;
  }
  box.appendChild(grid);
  const note = document.createElement("div"); note.className = "guardnote";
  box.appendChild(note);
  d.appendChild(box);
  guardUI = {scope, mode, edge, cells, note};
  refreshGuardUI();
}
function refreshGuardUI(){
  if(!guardUI) return;
  const u = guardUI;
  u.scope.value = guardScope;
  const isCh = guardScope !== "M";
  const followOpt = u.mode.querySelector("option[value=follow]");
  if(followOpt) followOpt.hidden = !isCh;
  const s = isCh ? (frameGuardCh[guardScope] || null) : frameGuard;
  const eff = isCh ? guardFor(guardScope) : frameGuard;
  u.mode.value = isCh && !s ? "follow" : eff.mode;
  u.edge.value = eff.edge;
  u.edge.disabled = eff.mode === "free" || (isCh && !s);
  for(const f of BI.GUARD_FEATURES){
    const b = u.cells[f.id];
    const ok = BI.guardAllowed(eff, f.id);
    const manual = eff.allow && typeof eff.allow[f.id] === "boolean";
    b.textContent = (ok ? "○ " : "● ") + f.label;
    b.classList.toggle("held", !ok);
    b.classList.toggle("manual", manual);
    b.disabled = eff.mode === "free" || (isCh && !s);
  }
  const owned = CHANNELS.filter(c=>frameGuardCh[c]);
  u.note.textContent = (eff.mode === "free" ? "FREE: nothing is held." : "● held · ○ allowed · underlined = set by hand.")
    + (owned.length ? "  Own guard: " + owned.join(" ") + "." : "");
  const led = secEls.guard && secEls.guard.querySelector(".led");
  if(led) led.classList.toggle("on", guardActive());
}
