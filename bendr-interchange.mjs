/* BENDR interchange module, built from src/p19_interchange.js by build.py. MIT. */
/* ---------------- BENDR interchange ----------------
   The part of BENDR other programs share. It is pure: no DOM, no WebGL, no
   timers and no globals from the rest of the build, so the same file runs
   inside the instrument (concatenated first, like every other part) and on
   its own as bendr-interchange.mjs (build.py writes it), where another
   application, a test or a server can import it.

   What lives here is what both sides of a hand-off must agree on exactly:

     FORMATS        the patch and performance format versions and key grammar
     GRADE          the colour grade: its uniforms, worked out from parameters
     FRAME GUARD    frame protection and edge handling, as parameter rewrites
     TAKES          reading, sampling and editing performance takes
     MEDIA          content hashes and media references

   Anything here is a public contract: see docs/INTERCHANGE.md. A change that
   would make an older reader misread a file bumps the relevant version. */
const BENDR_INTERCHANGE = (function(){
  "use strict";

  /* ---- formats ---- */
  const FORMAT = {
    patch: 5,          /* {app:"bendr", v:5, ...}: every later field is optional */
    perf: 2,           /* perfV: 2 adds sources, switches, macros and marks */
    api: 1,            /* window.BENDR_API.api */
    module: 1          /* this file's own exports */
  };
  const CHANNELS = ["A","B","C","D"];

  /* ---- small helpers ---- */
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const num = (v, d) => (typeof v === "number" && isFinite(v)) ? v : d;
  function clone(o){ return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }

  /* ================================================================
     GRADE
     A colour grade drawn over the finished frame, after the display and
     the overlay and after anything that feeds the picture back, so a grade
     never compounds through a loop. The parameters are ordinary master
     parameters (section "grade"); this works out the shader uniforms from
     them. Every default is neutral, and a neutral grade draws nothing.
     ================================================================ */
  const GRADE_NEUTRAL = {
    gradeMix:1, gradeExposure:0, gradeBlack:0, gradeWhite:1, gradeContrast:1, gradeBright:0,
    gradeGamma:1, gradeSat:1, gradeVib:0, gradeHue:0, gradeR:1, gradeG:1, gradeB:1,
    gradeWarmth:0, gradeTint:0, gradeCycle:0,
    gradeSwap:0, gradeSwapOrder:1, gradeIso:0, gradeIsoCh:0, gradeFalse:0, gradeThresh:0,
    gradeSpot:0, gradeGradMap:0, gradeRestrict:0, gradeDither:0, gradeDitherKind:1,
    gradePal:0, gradePalMethod:1, gradePalSmooth:1
  };
  /* how each correction composes with the amount: toward its neutral value */
  const GRADE_CORRECT = ["gradeExposure","gradeBlack","gradeWhite","gradeContrast","gradeBright",
    "gradeGamma","gradeSat","gradeVib","gradeHue","gradeR","gradeG","gradeB","gradeWarmth","gradeTint"];
  const GRADE_DAMAGE = ["gradeSwap","gradeIso","gradeFalse","gradeThresh","gradeGradMap",
    "gradeRestrict","gradeDither","gradePal"];
  const PAL_METHODS = ["NONE","GUIDE","MAP","RESTRICT","DITHER","TINT"];
  const DITHER_KINDS = ["BAYER 2","BAYER 4","BAYER 8","NOISE"];
  const SWAP_ORDERS = ["RGB","RBG","GRB","GBR","BRG","BGR"];
  const ISO_CHANNELS = ["RED","GREEN","BLUE"];
  /* eight colours of a home computer, for restriction with no palette given */
  const DEFAULT_RESTRICT = ["#000000","#ffffff","#ff0055","#00e0ff","#ffe600","#2b00ff","#00c853","#ff7a00"];

  function hexToRgb(h){
    const s = String(h || "").replace("#","");
    const n = parseInt(s.length === 3 ? s.split("").map(c=>c+c).join("") : s.slice(0,6), 16);
    if(!isFinite(n)) return [0,0,0];
    return [((n>>16)&255)/255, ((n>>8)&255)/255, (n&255)/255];
  }
  function rgbToHex(c){
    return "#" + c.map(v=>Math.round(clamp01(v)*255).toString(16).padStart(2,"0")).join("");
  }
  /* OKLab to sRGB (0..1), for the spot colour */
  function oklabToRgb(lab){
    const L = lab[0], a = lab[1], b = lab[2];
    const l_ = L + 0.3963377774*a + 0.2158037573*b;
    const m_ = L - 0.1055613458*a - 0.0638541728*b;
    const s_ = L - 0.0894841775*a - 1.2914855480*b;
    const l = l_*l_*l_, m = m_*m_*m_, s = s_*s_*s_;
    const lin = [
      4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
      -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
      -0.0041960863*l - 0.7034186147*m + 1.7076147010*s
    ];
    return lin.map(v=>{
      const c = Math.max(0, Math.min(1, v));
      return c <= 0.0031308 ? 12.92*c : 1.055*Math.pow(c, 1/2.4) - 0.055;
    });
  }
  /* a strong colour at hue h: OKLCh, lightness 0.72, chroma 0.2 */
  function spotRgb(h){
    const a = h*2*Math.PI;
    return oklabToRgb([0.72, 0.2*Math.cos(a), 0.2*Math.sin(a)]);
  }
  function lumaOf(c){ return c[0]*0.3 + c[1]*0.59 + c[2]*0.11; }
  /* palettes travel as hex strings; the shader wants them sorted by lightness */
  function sortedPalette(cols){
    return (cols || []).slice(0, 32).map(hexToRgb).sort((a,b)=>lumaOf(a) - lumaOf(b));
  }
  function paletteString(cols){ return (cols || []).map(c=>String(c).toLowerCase()).join(","); }
  function paletteFrom(s){
    if(Array.isArray(s)) return s.filter(x=>/^#?[0-9a-f]{3,6}$/i.test(String(x))).map(x=>(x[0]==="#"?x:"#"+x).toLowerCase()).slice(0,32);
    if(typeof s !== "string" || !s) return [];
    return paletteFrom(s.split(/[\s,;]+/));
  }

  /* The grade's uniforms from its parameters: g(id) reads a parameter's
     current value, pal is the palette (hex strings), hueTurns is any hue
     already turned by HUE CYCLE. Returns null when the grade is neutral, in
     which case nothing is drawn at all. */
  function gradeUniforms(g, pal, hueTurns){
    const v = id => num(g(id), GRADE_NEUTRAL[id]);
    const a = clamp01(v("gradeMix"));
    if(a <= 0) return null;
    const c = id => { const n = GRADE_NEUTRAL[id]; return n + (v(id) - n)*a; };
    const d = id => Math.max(0, v(id))*a;
    const warm = c("gradeWarmth"), tint = c("gradeTint");
    const gain = [
      c("gradeR")*(1 + 0.22*warm)*(1 + 0.1*tint),
      c("gradeG")*(1 - 0.2*tint),
      c("gradeB")*(1 - 0.22*warm)*(1 + 0.1*tint)
    ];
    const cols = paletteFrom(pal);
    const palAmt0 = d("gradePal");
    const hasPal = cols.length > 0 && palAmt0 > 0;
    let palMethod = hasPal ? Math.max(1, Math.min(5, Math.round(v("gradePalMethod")))) : 0;
    let palAmt = hasPal ? clamp01(palAmt0) : 0;
    let use = hasPal ? cols : [];
    const restrict = d("gradeRestrict");
    if(restrict > 0 && palMethod !== 3 && palMethod !== 4){
      palMethod = d("gradeDither") > 0 ? 4 : 3;
      palAmt = restrict;
      if(!use.length) use = cols.length ? cols : DEFAULT_RESTRICT;
    }
    const sorted = sortedPalette(use);
    const flat = [];
    for(const s of sorted) flat.push(s[0], s[1], s[2]);
    const u = {
      exposure: c("gradeExposure"),
      gain,
      black: c("gradeBlack"),
      white: c("gradeWhite"),
      contrast: c("gradeContrast"),
      bright: c("gradeBright"),
      gamma: c("gradeGamma"),
      sat: c("gradeSat"),
      vib: c("gradeVib"),
      hue: c("gradeHue") + (hueTurns || 0),
      swap: Math.max(0, Math.min(5, Math.round(v("gradeSwapOrder")))),
      swapAmt: 0,
      iso: Math.max(0, Math.min(2, Math.round(v("gradeIsoCh")))),
      isoAmt: d("gradeIso"),
      falseCol: d("gradeFalse"),
      thresh: d("gradeThresh"),
      spot: spotRgb(v("gradeSpot")),
      gradMap: d("gradeGradMap"),
      palMethod,
      palAmt,
      palSmooth: v("gradePalSmooth"),
      ditherKind: Math.max(0, Math.min(3, Math.round(v("gradeDitherKind")))),
      ditherAmt: Math.max(d("gradeDither"), palMethod === 4 ? 1 : 0),
      pal: flat,
      palN: sorted.length
    };
    /* RGB is no swap at all, so it draws nothing rather than an identity pass */
    u.swapAmt = u.swap ? d("gradeSwap") : 0;
    return gradeIsNeutral(u) ? null : u;
  }
  function gradeIsNeutral(f){
    const e = 1e-5;
    return Math.abs(f.exposure) < e && Math.abs(f.gain[0]-1) < e && Math.abs(f.gain[1]-1) < e && Math.abs(f.gain[2]-1) < e &&
      Math.abs(f.black) < e && Math.abs(f.white-1) < e && Math.abs(f.contrast-1) < e && Math.abs(f.bright) < e &&
      Math.abs(f.gamma-1) < e && Math.abs(f.sat-1) < e && Math.abs(f.vib) < e && Math.abs(f.hue - Math.round(f.hue)) < e &&
      f.swapAmt < e && f.isoAmt < e && f.falseCol < e && f.thresh < e && f.gradMap < e &&
      (f.palMethod === 0 || f.palAmt < e) && f.ditherAmt < e;
  }

  /* ================================================================
     FRAME GUARD
     Keeps the picture a full-frame rectangle, or a clean boundary, while
     every effect inside it carries on. Each feature is a group of parameters
     that act on the OUTER boundary of the picture. One that is not allowed is
     held at the value where it does nothing; one that is allowed but moves
     the picture (rotation, position, shake, weave) is covered by the edge
     fill. FREE changes nothing, and FREE is the default.
     ================================================================ */
  const GUARD_MODES = ["free","protected","strict"];
  const GUARD_EDGES = ["overscan","mirror","wrap","clamp","black"];
  /* BENDR's own frame edge modes: 0 black, 1 tile, 2 mirror */
  const GUARD_EDGE_MODE = {black:0, overscan:0, clamp:0, mirror:2, wrap:1};
  const GUARD_FEATURES = [
    {id:"perspective", label:"PERSPECTIVE", ch:{scanPersp:0}, protected:false, strict:false,
     tip:"The scan processor drawing its raster in perspective: the picture becomes a plane floating on black."},
    {id:"rasterPerspective", label:"RASTER PERSPECTIVE", ch:{scanTiltX:0, scanTiltY:0}, protected:false, strict:false,
     tip:"Tilting the scan processor raster towards or away from the viewer."},
    {id:"scanTilt", label:"SCAN PROCESSOR TILT", ch:{scanSkew:0, scanCurve:0, scanWobAmt:0, scanLissa:0, scanCollapse:0}, protected:false, strict:false,
     tip:"Skew, S-curve, wobble, Lissajous and collapse of the scan processor raster, which pull its edges in. The line displacement itself stays."},
    {id:"frameRotation", label:"FRAME ROTATION", ch:{srcRot:0}, protected:true, strict:true, motion:true,
     tip:"Rotating the whole source frame. Rotation of the content inside the frame (kaleidoscope, feedback) is internal and always allowed."},
    {id:"frameSkew", label:"OUTER IMAGE SKEW", ch:{fbShearX:0, fbShearY:0}, protected:true, strict:false,
     tip:"Feedback shear applied to the whole frame when it pulls the picture off its edges."},
    {id:"framePosition", label:"FRAME POSITION", ch:{srcX:0, srcY:0}, protected:true, strict:true, motion:true,
     tip:"Moving the source frame, including footage framing offsets."},
    {id:"frameZoomOut", label:"FRAME ZOOM-OUT", protected:false, strict:false,
     tip:"Shrinking the source frame below full size, which shows blanking round it."},
    {id:"crtCurvature", label:"CRT CURVATURE", m:{curvature:0, hvSag:0}, protected:false, strict:false,
     tip:"Barrel curvature of the tube and high-voltage sag."},
    {id:"roundedCorners", label:"ROUNDED CORNERS", m:{cornerRound:0}, protected:false, strict:false,
     tip:"The rounded mask of the picture tube."},
    {id:"bezel", label:"BEZEL", m:{bezel:0}, protected:true, strict:false,
     tip:"The monitor bezel drawn round the picture."},
    {id:"glassReflections", label:"GLASS REFLECTIONS", m:{glassRefl:0, lensSmudge:0}, protected:true, strict:false,
     tip:"Reflections and smudges on the glass in front of the picture."},
    {id:"letterbox", label:"LETTERBOXING", m:{letterbox:0}, protected:false, strict:false,
     tip:"Black bars top and bottom."},
    {id:"pillarbox", label:"PILLARBOXING", m:{pillarbox:0}, protected:false, strict:false,
     tip:"Black bars left and right."},
    {id:"vignette", label:"VIGNETTE", m:{vignette:0}, protected:true, strict:false,
     tip:"Darkening towards the edges."},
    {id:"gateWeave", label:"GATE WEAVE", m:{gateWeave:0}, protected:true, strict:true, motion:true,
     tip:"Film gate weave: the whole frame drifting in the projector."},
    {id:"lensDistortion", label:"LENS DISTORTION", m:{lensDist:0}, protected:false, strict:false,
     tip:"Barrel or pincushion distortion of the lens, which pulls the corners in."},
    {id:"edgeMasking", label:"EDGE MASKING", ch:{edgeDmg:0}, protected:true, strict:false,
     tip:"Tape edge damage that darkens the top and bottom of the frame."},
    {id:"displayFurniture", label:"OVERSCAN / DISPLAY FURNITURE", m:{safeArea:0, osdShow:0}, protected:true, strict:false,
     tip:"Safe-area guides and the deck on-screen display drawn over the picture."},
    {id:"outerDisplacement", label:"OUTER FRAME DISPLACEMENT", protected:true, strict:true, motion:true,
     tip:"Shake: the whole frame jumping about."},
    {id:"rollingShutter", label:"ROLLING SHUTTER SKEW", m:{rollShutter:0}, protected:false, strict:false,
     tip:"Rows of the whole frame sliding sideways."}
  ];
  const GUARD_BY_ID = {};
  for(const f of GUARD_FEATURES) GUARD_BY_ID[f.id] = f;

  function guardDefault(mode){
    mode = GUARD_MODES.indexOf(mode) >= 0 ? mode : "free";
    return {mode, allow:{}, edge: mode === "free" ? "black" : "overscan"};
  }
  /* tidy anything read from a file: unknown values are dropped, never guessed */
  function guardNormalize(s){
    if(!s || typeof s !== "object") return guardDefault("free");
    const out = guardDefault(GUARD_MODES.indexOf(s.mode) >= 0 ? s.mode : "free");
    if(GUARD_EDGES.indexOf(s.edge) >= 0) out.edge = s.edge;
    else if(GUARD_EDGES.indexOf(s.edgeFill) >= 0) out.edge = s.edgeFill;
    const al = s.allow || {};
    for(const k in al) if(GUARD_BY_ID[k] && typeof al[k] === "boolean") out.allow[k] = al[k];
    return out;
  }
  function guardAllowed(s, f){
    if(!s || s.mode === "free") return true;
    const v = s.allow && s.allow[f];
    if(typeof v === "boolean") return v;
    const d = GUARD_BY_ID[f];
    if(!d) return true;
    return s.mode === "strict" ? d.strict : d.protected;
  }
  function guardEdgeMode(s){ return (!s || s.mode === "free") ? 0 : GUARD_EDGE_MODE[s.edge] || 0; }
  /* The frame stage, exactly: q = R(srcRot*pi)(uv-0.5)/8^srcZoom - 1.5(srcX,srcY) + shake,
     then the aspect fit scales one axis by source aspect / raster aspect. The
     raster is covered while |q| <= 0.5 on both axes. */
  function coverNeed(c){
    const a = c.rot*Math.PI;
    const k = 0.5*(Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
    const m = Math.pow(8, c.zoom);
    const sh = 0.09*Math.max(0, c.shake);
    const fx = c.aspect < 1 ? 1/c.aspect : 1;
    const fy = c.aspect > 1 ? c.aspect : 1;
    return {ex:(k/m + Math.abs(c.x)*1.5 + sh)*fx, ey:(k/m + Math.abs(c.y)*1.5 + sh)*fy};
  }
  function covers(c){ const n = coverNeed(c); return n.ex <= 0.5 + 1e-4 && n.ey <= 0.5 + 1e-4; }
  /* OVERSCAN: the smallest zoom at or above the given one that covers */
  function overscan(c){
    const out = Object.assign({}, c);
    const a = c.rot*Math.PI;
    const k = 0.5*(Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
    const sh = 0.09*Math.max(0, c.shake);
    const fx = c.aspect < 1 ? 1/c.aspect : 1;
    const fy = c.aspect > 1 ? c.aspect : 1;
    const room = f => 0.5/f;
    /* offsets leave room for at least a sliver of picture: 70% of the half frame */
    const lim = (o, f) => { const mx = Math.max(0, (room(f)*0.7 - sh)/1.5); return Math.max(-mx, Math.min(mx, o)); };
    out.x = lim(c.x, fx);
    out.y = lim(c.y, fy);
    const need = Math.max(k/Math.max(1e-3, room(fx) - Math.abs(out.x)*1.5 - sh), k/Math.max(1e-3, room(fy) - Math.abs(out.y)*1.5 - sh));
    out.zoom = Math.min(1, Math.max(c.zoom, Math.log(need)/Math.log(8)));
    return out;
  }
  /* CLAMP: keep the zoom (never below the size that fills) and scale movements back */
  function clampCover(c){
    const fx = c.aspect < 1 ? 1/c.aspect : 1;
    const fy = c.aspect > 1 ? c.aspect : 1;
    const zFill = Math.log(Math.max(fx, fy))/Math.log(8);
    const base = Object.assign({}, c, {zoom: Math.max(c.zoom, zFill, 0)});
    if(covers(base)) return base;
    let lo = 0, hi = 1;
    for(let i=0;i<24;i++){
      const mid = (lo+hi)/2;
      if(covers(Object.assign({}, base, {rot:c.rot*mid, x:c.x*mid, y:c.y*mid, shake:c.shake*mid}))) lo = mid; else hi = mid;
    }
    return Object.assign({}, base, {rot:c.rot*lo, x:c.x*lo, y:c.y*lo, shake:c.shake*lo});
  }
  /* Guard one channel's parameters in place. lim(id, v) clamps to the
     parameter's range; aspect is the source's aspect over the raster's (1 for
     anything generated). */
  function guardChannel(p, s, aspect, lim){
    if(!s || s.mode === "free") return;
    lim = lim || ((id, v) => v);
    for(const f of GUARD_FEATURES){
      if(!f.ch || guardAllowed(s, f.id)) continue;
      for(const k in f.ch) p[k] = f.ch[k];
    }
    if(!guardAllowed(s, "outerDisplacement")) p.shake = 0;
    if(!guardAllowed(s, "frameZoomOut") && (p.srcZoom || 0) < 0) p.srcZoom = 0;
    const c = {rot:p.srcRot || 0, zoom:p.srcZoom || 0, x:p.srcX || 0, y:p.srcY || 0, shake:p.shake || 0, aspect: aspect || 1};
    if(covers(c)) return;
    let out = null;
    if(s.edge === "overscan") out = overscan(c);
    else if(s.edge === "clamp") out = clampCover(c);
    if(!out) return;   /* black: as allowed; mirror and wrap: the edge mode fills it */
    p.srcRot = lim("srcRot", out.rot);
    p.srcZoom = lim("srcZoom", out.zoom);
    p.srcX = lim("srcX", out.x);
    p.srcY = lim("srcY", out.y);
    p.shake = lim("shake", out.shake);
  }
  function guardMaster(m, s){
    if(!s || s.mode === "free") return;
    for(const f of GUARD_FEATURES){
      if(!f.m || guardAllowed(s, f.id)) continue;
      for(const k in f.m) m[k] = f.m[k];
    }
    if(!guardAllowed(s, "lensDistortion") && (m.lensDist || 0) !== 0) m.lensDist = 0;
  }
  /* compact text form, for a performance key: "protected/overscan/frameRotation+,vignette-" */
  function guardString(s){
    if(!s) return "";
    const al = Object.keys(s.allow || {}).sort().map(k=>k + (s.allow[k] ? "+" : "-")).join(",");
    return s.mode + "/" + s.edge + (al ? "/" + al : "");
  }
  function guardParse(str){
    if(!str || typeof str !== "string") return null;
    const [mode, edge, al] = str.split("/");
    const s = guardNormalize({mode, edge});
    if(al) for(const t of al.split(",")){
      const k = t.slice(0, -1), on = t.slice(-1) === "+";
      if(GUARD_BY_ID[k]) s.allow[k] = on;
    }
    return s;
  }

  /* ================================================================
     PERFORMANCE TAKES
     A take is a list of keyframes {t, v, src?, reset?}: v holds only the
     controls that changed at time t. Keys:
       "A:id" .. "D:id"   a channel parameter          "M:id"  a master one
       "#name"            a switch (see SWITCHES)        "@id"   a macro value
     A keyframe's src maps channels to an index in the patch's perfSources,
     and reset lists channels whose temporal state starts again there.
     Version 1 takes are the same list without src, reset, macros or the
     version 2 switches, and play exactly as before.
     ================================================================ */
  /* "#name" keys. The six bends (sync, roll, rainbow, drop, melt, kill) are
     switches too, held or not, and keep their own names: nothing here may
     reuse one of them. */
  const BENDS = ["sync","roll","rainbow","drop","melt","kill"];
  const SWITCHES = {
    /* version 1 */
    mix:"mixMode", mix2:"mixMode2", mixM:"mixModeM", wrap:"fbWrap", nl:"fbNL", blend:"fbBlend",
    mir:"fbMirror", ff:"flowField", fe:"flowEdge", model:"outModel", field:"fieldSrc",
    /* version 2 */
    mixB:"mixBlend", mixB2:"mixBlend2", mixBM:"mixBlendM", mixK:"mixKey", mixK2:"mixKey2", mixKM:"mixKeyM",
    inv:"wipeInv", inv2:"wipeInv2", invM:"wipeInvM", meltMd:"meltMode", meltMd2:"meltMode2", meltMdM:"meltModeM",
    edge:"edgeMode", fbinv:"fbInvert", flip:"fbFlip", il:"ilMode", osd:"osdMode", kc:"keyChroma",
    topo:"mixTopo", act:"activeChan", b1a:"busSrc.b1.0", b1b:"busSrc.b1.1", b2a:"busSrc.b2.0", b2b:"busSrc.b2.1",
    pal:"gradePalette", fg:"frameGuard"
  };
  function parseKey(k){
    const c0 = k.charAt(0);
    if(c0 === "#"){
      const n = k.slice(1), i = n.indexOf(":");
      if(i >= 0) return {kind:"switch", name:n.slice(0,i), ch:n.slice(i+1)};
      return {kind:"switch", name:n};
    }
    if(c0 === "@") return {kind:"macro", id:k.slice(1)};
    const i = k.indexOf(":");
    if(i < 0) return {kind:"unknown"};
    const ch = k.slice(0,i), id = k.slice(i+1);
    return ch === "M" ? {kind:"master", id} : {kind:"channel", ch, id};
  }
  function takeVersion(patch){
    if(!patch || !Array.isArray(patch.perfTake)) return 0;
    return patch.perfV === 2 ? 2 : 1;
  }
  /* tidy a take from a file: drop anything that is not a keyframe, sort by time */
  function takeNormalize(take){
    if(!Array.isArray(take)) return [];
    const out = [];
    for(const f of take){
      if(!f || typeof f !== "object" || !isFinite(+f.t)) continue;
      const k = {t: Math.max(0, +f.t), v: (f.v && typeof f.v === "object") ? f.v : {}};
      if(f.src && typeof f.src === "object") k.src = f.src;
      if(Array.isArray(f.reset) && f.reset.length) k.reset = f.reset.filter(c=>CHANNELS.indexOf(c) >= 0);
      out.push(k);
    }
    out.sort((a,b)=>a.t - b.t);
    return out;
  }
  function takeLength(take, len){
    let t = num(len, 0);
    for(const f of take || []) if(f.t > t) t = f.t;
    return t;
  }
  /* Everything in a take at time t, without replaying it frame by frame: the
     value of every key, the source on each channel and when it arrived, and
     when each channel was last reset. An index keeps full checkpoints so a
     long take samples in a few steps. */
  function takeIndex(take, every){
    take = take || [];
    every = every || 64;
    const marks = [];
    let state = {v:{}, src:{}, srcAt:{}, resetAt:{}};
    for(let i=0;i<take.length;i++){
      if(i % every === 0) marks.push({i, t: take[i].t, state: cloneState(state)});
      applyFrame(state, take[i]);
    }
    return {take, marks, every};
  }
  function cloneState(s){
    return {v:Object.assign({}, s.v), src:Object.assign({}, s.src), srcAt:Object.assign({}, s.srcAt), resetAt:Object.assign({}, s.resetAt)};
  }
  function applyFrame(s, f){
    for(const k in f.v) s.v[k] = f.v[k];
    if(f.src) for(const ch in f.src){ s.src[ch] = f.src[ch]; s.srcAt[ch] = f.t; }
    if(f.reset) for(const ch of f.reset) s.resetAt[ch] = f.t;
  }
  /* the state at t, including keyframes at exactly t */
  function takeSample(index, t){
    const take = index.take, marks = index.marks;
    let lo = 0, hi = marks.length - 1, m = -1;
    while(lo <= hi){
      const mid = (lo+hi) >> 1;
      if(marks[mid].t <= t){ m = mid; lo = mid+1; } else hi = mid-1;
    }
    /* several checkpoints can share a time; step back to the first of them */
    while(m > 0 && marks[m-1].t === marks[m].t && marks[m].t > t) m--;
    const s = m >= 0 ? cloneState(marks[m].state) : {v:{}, src:{}, srcAt:{}, resetAt:{}};
    for(let i = m >= 0 ? marks[m].i : 0; i < take.length && take[i].t <= t + 1e-9; i++) applyFrame(s, take[i]);
    return s;
  }
  /* the first index with t > time */
  function takeCursor(take, time){
    let lo = 0, hi = take.length;
    while(lo < hi){ const m = (lo+hi) >> 1; if(take[m].t <= time + 1e-9) lo = m+1; else hi = m; }
    return lo;
  }
  /* the keys a take moves, and how often */
  function takeKeys(take){
    const n = {};
    for(const f of take || []) for(const k in f.v) n[k] = (n[k] || 0) + 1;
    return n;
  }
  /* changed keys between two flat states */
  function takeDiff(prev, now){
    const d = {};
    let n = 0;
    for(const k in now){
      const a = prev[k], b = now[k];
      if(a !== b && !(typeof a === "number" && typeof b === "number" && Math.abs(a-b) < 1e-12)){ d[k] = b; n++; }
    }
    return n ? d : null;
  }
  /* one key's movement as [[t, v], ...] */
  function takeLane(take, key){
    const out = [];
    for(const f of take || []) if(key in f.v) out.push([f.t, f.v[key]]);
    return out;
  }
  /* rebuild a take with one key's movement replaced; frames left empty go */
  function takeSetLane(take, key, lane){
    const map = new Map();
    const out = [];
    for(const f of take){
      const g = {t:f.t, v:Object.assign({}, f.v)};
      if(f.src) g.src = f.src;
      if(f.reset) g.reset = f.reset;
      delete g.v[key];
      out.push(g); map.set(f.t, g);
    }
    for(const [t, v] of lane){
      let g = map.get(t);
      if(!g){ g = {t, v:{}}; out.push(g); map.set(t, g); }
      g.v[key] = v;
    }
    out.sort((a,b)=>a.t - b.t);
    /* the opening keyframe always carries every key, so a take restarts clean */
    return out.filter((f, i)=> i === 0 || Object.keys(f.v).length || f.src || f.reset);
  }
  /* CLEAR: the key holds one value for the whole take */
  function takeClearKey(take, key, value){
    if(!take.length) return take;
    const v = value !== undefined ? value : (take[0].v[key] !== undefined ? take[0].v[key] : undefined);
    return takeSetLane(take, key, v === undefined ? [] : [[take[0].t, v]]);
  }
  /* RESTORE: put one key's movement back from another take (the original) */
  function takeRestoreKey(take, orig, key){ return takeSetLane(take, key, takeLane(orig, key)); }
  /* OVERDUB: between t0 and t1 the recorded points replace the key's movement;
     after t1 the take carries on from where its own movement had got to */
  function takeOverdub(take, key, points, t0, t1){
    const lane = takeLane(take, key);
    const before = lane.filter(p=>p[0] < t0);
    const after = lane.filter(p=>p[0] > t1);
    let resume = null;
    for(const p of lane) if(p[0] <= t1) resume = p[1];
    const mid = points.filter(p=>p[0] >= t0 && p[0] <= t1);
    const next = before.concat(mid);
    if(resume !== null && (!after.length || after[0][0] > t1 + 1e-6)) next.push([t1 + 1e-4, resume]);
    return takeSetLane(take, key, next.concat(after));
  }
  /* keep only the part of a take between a and b, moved to start at zero */
  function takeSlice(take, a, b){
    const idx = takeIndex(take);
    const s = takeSample(idx, a);
    const f0 = {t:0, v:Object.assign({}, s.v)};
    if(Object.keys(s.src).length) f0.src = Object.assign({}, s.src);
    const out = [f0];
    for(const f of take) if(f.t > a && f.t <= b){
      const g = {t: Math.round((f.t - a)*1e4)/1e4, v:Object.assign({}, f.v)};
      if(f.src) g.src = f.src;
      if(f.reset) g.reset = f.reset;
      out.push(g);
    }
    return out;
  }

  /* ---- sources ----
     A source spec describes what a channel is looking at, in terms another
     program can produce and BENDR can load:
       {kind:"pattern", pattern}             {kind:"synth", gen:{shape,wave,col}}
       {kind:"text", text:{...}}             {kind:"glsl", code, f0, f2}
       {kind:"feed", feed}                   {kind:"file", media, in, speed, still, loop}
       {kind:"none"}
     clock (optional) starts the source's own clock there. */
  const SOURCE_KINDS = ["pattern","synth","text","glsl","feed","file","none"];
  function sourceNormalize(s){
    if(!s || typeof s !== "object" || SOURCE_KINDS.indexOf(s.kind) < 0) return null;
    const o = {kind: s.kind};
    if(s.kind === "pattern") o.pattern = String(s.pattern || "bars");
    if(s.kind === "synth"){ const g = s.gen || {}; o.gen = {shape: g.shape|0, wave: g.wave|0, col: (g.col === undefined ? 1 : g.col|0)}; }
    if(s.kind === "text") o.text = Object.assign({}, s.text || {});
    if(s.kind === "glsl"){ o.code = String(s.code || ""); o.f0 = s.f0 || "none"; o.f2 = s.f2 || "none"; }
    if(s.kind === "feed") o.feed = String(s.feed || "PGM");
    if(s.kind === "file"){
      o.media = String(s.media || "");
      o.in = num(s.in, 0); o.speed = num(s.speed, 1);
      if(s.still) o.still = true;
      if(s.animated) o.animated = true;
      if(s.loop === false) o.loop = false;
    }
    if(isFinite(+s.clock)) o.clock = +s.clock;
    return o;
  }
  /* a key for "the same source", so a table holds each one once */
  function sourceKey(s){ return JSON.stringify(sourceNormalize(s)); }

  /* ================================================================
     MEDIA
     Footage and stills are referred to, never embedded: {id, name, hash,
     mime, bytes, kind}. The hash is the content's identity: SHA-256 of the
     whole file up to 64 MB, and above that SHA-256 of the size and three
     2 MB slices (start, middle, end), prefixed "s". A file that has been seen
     once in a session is found again by its hash, whatever it is called.
     ================================================================ */
  const HASH_FULL_LIMIT = 64*1024*1024;
  const HASH_SLICE = 2*1024*1024;
  function hexOf(buf){
    const b = new Uint8Array(buf);
    let s = "";
    for(let i=0;i<b.length;i++) s += b[i].toString(16).padStart(2,"0");
    return s;
  }
  /* works on a Blob (or File) wherever crypto.subtle exists */
  async function contentHash(blob){
    const subtle = (typeof crypto !== "undefined" && crypto.subtle) ? crypto.subtle : null;
    if(!subtle) throw new Error("content hashing needs crypto.subtle");
    if(blob.size <= HASH_FULL_LIMIT) return {hash: hexOf(await subtle.digest("SHA-256", await blob.arrayBuffer())), mode:"full"};
    const enc = new TextEncoder().encode("cutr-sampled:" + blob.size + ":");
    const parts = [enc];
    for(const at of [0, Math.floor(blob.size/2 - HASH_SLICE/2), blob.size - HASH_SLICE]) parts.push(new Uint8Array(await blob.slice(at, at + HASH_SLICE).arrayBuffer()));
    let n = 0; for(const p of parts) n += p.length;
    const all = new Uint8Array(n); let o = 0;
    for(const p of parts){ all.set(p, o); o += p.length; }
    return {hash: "s" + hexOf(await subtle.digest("SHA-256", all)), mode:"sampled"};
  }
  function mediaKindOf(name, mime){
    if(/^image\//.test(mime || "") || /\.(jpe?g|png|gif|webp|bmp|avif|apng|svg)$/i.test(name || "")) return "image";
    if(/^audio\//.test(mime || "") || /\.(wav|mp3|ogg|flac|m4a|aac|aiff?)$/i.test(name || "")) return "audio";
    if(/^video\//.test(mime || "") || /\.(mp4|mov|webm|m4v|mkv)$/i.test(name || "")) return "video";
    return "other";
  }
  function mediaRefNormalize(m){
    if(!m || typeof m !== "object") return null;
    const o = {id: String(m.id || m.hash || ""), name: String(m.name || "media"), hash: String(m.hash || "")};
    if(!o.id) return null;
    o.mime = String(m.mime || "");
    o.bytes = num(m.bytes, 0);
    o.kind = ["video","image","audio","other"].indexOf(m.kind) >= 0 ? m.kind : mediaKindOf(o.name, o.mime);
    if(m.animated) o.animated = true;
    return o;
  }

  /* ================================================================
     PATCHES
     ================================================================ */
  /* Is this object a BENDR patch? Same test BENDR's LOAD has always used. */
  function isPatch(o){ return !!o && typeof o === "object" && (o.app === "bendr" || !!o.chan || !!o.bases); }
  /* What a patch asks for that is not in it: the media its sources name. */
  function patchMedia(p){
    const refs = (Array.isArray(p && p.media) ? p.media : []).map(mediaRefNormalize).filter(Boolean);
    const used = new Set();
    for(const s of (p && p.perfSources) || []) if(s && s.kind === "file" && s.media) used.add(s.media);
    if(p && p.srcFile) for(const ch in p.srcFile){ const s = p.srcFile[ch]; if(s && s.media) used.add(s.media); }
    if(p && p.perfAudio && p.perfAudio.media) used.add(p.perfAudio.media);
    return {refs, used: Array.from(used)};
  }
  /* A summary another program can show before loading a patch. */
  function describePatch(p){
    const take = takeNormalize(p && p.perfTake);
    const keys = takeKeys(take);
    const m = patchMedia(p);
    return {
      app: p && p.app, v: p && p.v, perfV: takeVersion(p),
      frames: take.length, seconds: takeLength(take, p && p.perfLen), keys: Object.keys(keys).length,
      sources: ((p && p.perfSources) || []).length, marks: ((p && p.perfMarks) || []).length,
      media: m.refs.length, audio: !!(p && p.perfAudio),
      grade: !!(p && p.master && Object.keys(p.master).some(k=>k.indexOf("grade") === 0)) || !!(p && p.gradePalette && p.gradePalette.length),
      guard: !!(p && p.frameGuard && p.frameGuard.mode && p.frameGuard.mode !== "free"),
      ext: p && p.ext ? Object.keys(p.ext) : []
    };
  }

  return {
    FORMAT, CHANNELS, clone,
    /* grade */
    GRADE_NEUTRAL, GRADE_CORRECT, GRADE_DAMAGE, PAL_METHODS, DITHER_KINDS, SWAP_ORDERS, ISO_CHANNELS,
    DEFAULT_RESTRICT, hexToRgb, rgbToHex, oklabToRgb, spotRgb, sortedPalette, paletteString, paletteFrom,
    gradeUniforms, gradeIsNeutral,
    /* frame guard */
    GUARD_MODES, GUARD_EDGES, GUARD_EDGE_MODE, GUARD_FEATURES, GUARD_BY_ID,
    guardDefault, guardNormalize, guardAllowed, guardEdgeMode, covers, overscan, clampCover,
    guardChannel, guardMaster, guardString, guardParse,
    /* takes */
    BENDS, SWITCHES, parseKey, takeVersion, takeNormalize, takeLength, takeIndex, takeSample, takeCursor,
    takeKeys, takeDiff, takeLane, takeSetLane, takeClearKey, takeRestoreKey, takeOverdub, takeSlice,
    SOURCE_KINDS, sourceNormalize, sourceKey,
    /* media */
    HASH_FULL_LIMIT, HASH_SLICE, contentHash, mediaKindOf, mediaRefNormalize,
    /* patches */
    isPatch, patchMedia, describePatch
  };
})();

export default BENDR_INTERCHANGE;
export { BENDR_INTERCHANGE };
