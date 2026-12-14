/* BENDR itself, in a real browser: the built index.html, driven through its
   own functions and BENDR_API. Needs Playwright with Chromium; skipped
   without it. Run with node --test after python3 build.py. */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch (e) {}
const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX = "file://" + path.resolve(HERE, "..", "index.html");
const skip = chromium ? false : "playwright is not installed";

async function open(browser, opts){
  const page = await browser.newPage({viewport:{width:1500, height:940}, acceptDownloads:true});
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  page.on("console", m=>{ if(m.type() === "error") errors.push(m.text()); });
  /* frames are drawn by the test, one at a time, never by the browser's clock */
  if(!opts || opts.manual !== false) await page.addInitScript(()=>{ window.requestAnimationFrame = ()=>0; });
  await page.goto(INDEX);
  await page.waitForFunction(()=>window.BENDR_API && document.getElementById("selGuardMode"));
  return {page, errors};
}
const frames = (page, n)=>page.evaluate(n=>{ for(let i=0;i<n;i++){ window.__ft = (window.__ft || 1000) + 1/30; renderFrame(window.__ft, 1/30); } }, n);

let browser;
test.before(async ()=>{ if(chromium) browser = await chromium.launch({args:["--use-gl=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist","--autoplay-policy=no-user-gesture-required"]}); });
test.after(async ()=>{ if(browser) await browser.close(); });

test("boots cleanly and describes itself", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  await frames(page, 3);
  const d = await page.evaluate(()=>BENDR_API.describe());
  assert.equal(d.api, 1);
  for(const id of ["gradeMix","gradeExposure","gradePal","gradeRestrict","gradeDither"]) assert.ok(d.params.some(p=>p.id === id && p.master), id);
  assert.ok(d.sections.some(s=>s.id === "grade" && s.master));
  assert.ok(d.sections.some(s=>s.id === "guard" && s.master));
  assert.deepEqual(errors, []);
  await page.close();
});

test("SAVE writes everything the patch holds, and it all comes back", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  await page.evaluate(()=>{
    midiMap["cc:1:7"] = {id:"hue", ch:"A"};
    applyExtras({audioTaps:[{id:"tap7", name:"KICK", chan:1, lo:40, hi:120, gain:1.5, resp:0.3}],
                 stems:[{id:"stem3", name:"DRUMS", level:0.7}, {id:"stem4", name:"BASS", level:0.4}],
                 stemLoop:true, stemResp:0.65});
    scanRevH = true; scanRevV = true; syncLatch = true; fbNoServo = true; ilMode = 2; ilOrder = true; moshRecycle = true;
    meltMode = 1; meltMode2 = 2; meltModeM = 0; showKeyMatte = true;
    snapSlots[2] = snapCapture(); snapGlide = 2.5;
    mBase.gradeSat = 0.4; setGradePalette(["#102030","#ffeedd"]);
    setFrameGuard({mode:"protected", edge:"mirror", allow:{vignette:false}, chan:{C:{mode:"strict"}}});
    chanBase.B.hue = 0.37;
    setProcRes(360, procAR);
  });
  const want = await page.evaluate(()=>serializePatch());
  const dl = page.waitForEvent("download");
  await page.evaluate(()=>document.getElementById("btnSave").click());
  const file = await (await dl).path();
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  for(const k of ["midiMap","audioTaps","stems","stemLoop","stemResp","procAR","procRes","scanRevH","scanRevV","syncLatch",
                  "fbNoServo","ilMode","ilOrder","moshRecycle","meltMode","meltMode2","meltModeM","showKeyMatte",
                  "snapSlots","snapGlide","gradePalette","frameGuard","mods","routes","chan","master"]){
    assert.ok(k in saved, "SAVE kept "+k);
    assert.deepEqual(saved[k], want[k], k);
  }
  /* into a fresh BENDR, through LOAD */
  const b = await open(browser);
  const tmp = path.join(os.tmpdir(), "bendr-roundtrip-"+Date.now()+".json");
  fs.writeFileSync(tmp, JSON.stringify(saved));
  await b.page.setInputFiles("#fileIn", tmp);
  await b.page.waitForFunction(()=>stems.length === 2);
  const back = await b.page.evaluate(()=>serializePatch());
  for(const k of ["midiMap","audioTaps","stems","stemLoop","stemResp","procRes","scanRevH","syncLatch","fbNoServo","ilMode","ilOrder",
                  "moshRecycle","meltMode","showKeyMatte","snapSlots","snapGlide","gradePalette","frameGuard"]) assert.deepEqual(back[k], saved[k], k);
  assert.equal(back.chan.B.hue, 0.37);
  assert.equal(back.master.gradeSat, 0.4);
  fs.unlinkSync(tmp);
  assert.deepEqual(errors, []); assert.deepEqual(b.errors, []);
  await page.close(); await b.page.close();
});

test("a copy of the live state never carries the take by the back door", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  const r = await page.evaluate(()=>{
    perfStart(); for(let i=0;i<10;i++){ chanBase.A.hue = i/10; updatePerf(1/24); } perfStop();
    const copy = {app:"bendr", v:5, ...captureState()};
    const json = JSON.parse(JSON.stringify(captureState()));
    const withTake = {app:"bendr", v:5, ...captureState(), perfTake:[{t:0, v:{"A:hue":0.5}}], perfLen:2};
    perfClear();
    restoreState(withTake);
    return {spread: "_take" in copy, json: "_take" in json, loaded: perfRec.data.length, len: perfRec.len};
  });
  assert.deepEqual(r, {spread:false, json:false, loaded:1, len:2});
  assert.deepEqual(errors, []);
  await page.close();
});

test("a patch from before GRADE and FRAME GUARD looks exactly as it did", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  /* the shape SAVE wrote in v38: no grade, no guard, a version 1 take */
  const legacy = {app:"bendr", v:5, chan:{A:{hue:0.2, srcRot:0.25}}, master:{vignette:0.4}, routes:[], audioCfg:{},
    mixMode:2, edgeMode:1, perfTake:[{t:0, v:{"A:hue":0.2, "#mix":2}}, {t:0.5, v:{"A:hue":0.7, "#melt":1}}], perfLen:1};
  await page.evaluate(p=>BENDR_API.loadPatch(p), legacy);
  await frames(page, 2);
  const s = await page.evaluate(()=>({grade:gradeLast, guard:frameGuard.mode, rot:chanCur.A.srcRot, vig:mCur.vignette, edge:guardEdgeFor("A"), v:perfRec.v}));
  assert.equal(s.grade, null, "no grade pass");
  assert.equal(s.guard, "free");
  assert.equal(s.rot, 0.25); assert.equal(s.vig, 0.4); assert.equal(s.edge, 1);
  assert.equal(s.v, 1);
  await page.evaluate(()=>{ perfPlay(0); for(let i=0;i<20;i++) updatePerf(1/30); });
  const p = await page.evaluate(()=>({hue:chanBase.A.hue, melt:bendHeld.melt}));
  assert.equal(p.hue, 0.7); assert.equal(p.melt, true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("GRADE: neutral is free, it changes the picture, bypass and RESET undo it, RANDOMIZE ALL leaves it", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  const px = ()=>page.evaluate(()=>{ renderFrame((window.__ft = (window.__ft||1000) + 1/30), 1/30); const b = new Uint8Array(4); gl.readPixels(Math.floor(canvas.width/2), Math.floor(canvas.height/2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return [b[0], b[1], b[2]]; });
  await page.evaluate(()=>{ applySourceSpec("A", {kind:"pattern", pattern:"ramp"}); });
  await frames(page, 2);
  assert.equal(await page.evaluate(()=>gradeLast), null);
  await page.evaluate(()=>{ BENDR_API.setParam("gradeIsoCh", 0); BENDR_API.setParam("gradeIso", 1); });
  const iso = await px();
  assert.equal(iso[1], 0); assert.equal(iso[2], 0);
  await page.evaluate(()=>{ secBypass.grade = true; secBypassOn = true; bumpParams(); });
  await px();
  assert.equal(await page.evaluate(()=>gradeLast), null, "bypassed");
  await page.evaluate(()=>{ secBypass.grade = false; secBypassOn = false; bumpParams(); });
  const before = await page.evaluate(()=>Object.fromEntries(Object.keys(BI.GRADE_NEUTRAL).map(k=>[k, mBase[k]])));
  for(let i=0;i<20;i++) await page.evaluate(()=>randomizeAll());
  assert.ok(await page.evaluate(()=>!routes.some(r=>P[r.dst] && P[r.dst].sec === "grade")), "no reroll patches a modulator to GRADE");
  const after = await page.evaluate(()=>Object.fromEntries(Object.keys(BI.GRADE_NEUTRAL).map(k=>[k, mBase[k]])));
  assert.deepEqual(after, before);
  await page.evaluate(()=>randomizeSection("grade"));
  const rolled = await page.evaluate(()=>Object.keys(BI.GRADE_NEUTRAL).filter(k=>mBase[k] !== BI.GRADE_NEUTRAL[k]).length);
  assert.ok(rolled > 3);
  await page.evaluate(()=>resetSection("grade"));
  await px();
  assert.equal(await page.evaluate(()=>gradeLast), null, "reset");
  assert.deepEqual(errors, []);
  await page.close();
});

test("GRADE parameters modulate, learn and record like any other", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  await page.evaluate(()=>{ const m = mkLfo({rate:2, shape:"sine"}); mods.push(m); rebuildMODSRC(); routes.push({src:m.id, dst:"gradeHue", amt:0.8, ch:"A"}); });
  await frames(page, 6);
  const cur = await page.evaluate(()=>[mBase.gradeHue, mCur.gradeHue]);
  assert.equal(cur[0], 0); assert.notEqual(cur[1], 0);
  await page.evaluate(()=>{ perfStart(); for(let i=0;i<24;i++){ mBase.gradeContrast = 1 + i/24; updatePerf(1/24); } perfStop(); });
  assert.ok(await page.evaluate(()=>BI.takeLane(perfRec.data, "M:gradeContrast").length > 10));
  assert.deepEqual(errors, []);
  await page.close();
});

test("FRAME GUARD holds what the mode says, per channel, after modulation", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  await page.evaluate(()=>{
    chanBase.A.scanPersp = 0.6; chanBase.B.scanPersp = 0.6; mBase.vignette = 0.5;
    const m = mkLfo({rate:1, shape:"sine"}); mods.push(m); rebuildMODSRC(); routes.push({src:m.id, dst:"srcRot", amt:0.5, ch:"A"});
    setFrameGuard({mode:"protected", chan:{B:{mode:"free"}}});
  });
  await frames(page, 3);
  let s = await page.evaluate(()=>({a:chanCur.A.scanPersp, b:chanCur.B.scanPersp, vig:mCur.vignette, base:chanBase.A.scanPersp}));
  assert.equal(s.a, 0); assert.equal(s.b, 0.6); assert.equal(s.vig, 0.5); assert.equal(s.base, 0.6, "the base value is untouched");
  const cov = await page.evaluate(()=>BI.covers({rot:chanCur.A.srcRot, zoom:chanCur.A.srcZoom, x:chanCur.A.srcX, y:chanCur.A.srcY, shake:chanCur.A.shake, aspect:1}));
  assert.ok(cov, "a modulated rotation is covered");
  await page.evaluate(()=>{ setFrameGuard({mode:"strict"}); });
  await frames(page, 1);
  assert.equal(await page.evaluate(()=>mCur.vignette), 0);
  await page.evaluate(()=>{ secBypass.guard = true; secBypassOn = true; bumpParams(); });
  await frames(page, 1);
  assert.equal(await page.evaluate(()=>mCur.vignette), 0.5, "bypassed guard holds nothing");
  assert.deepEqual(errors, []);
  await page.close();
});

test("takes: sources, macros, overdub, release, clear, restore, loop, undo, save", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  await page.evaluate(()=>{
    const m = mkMacro(); mods.push(m); rebuildMODSRC(); window.__mac = m.id;
    perfStart();
    for(let i=0;i<60;i++){
      chanBase.A.hue = i/60; modById(window.__mac).val = i/60;
      if(i === 30){ applySourceSpec("A", {kind:"synth", gen:{shape:1, wave:2, col:1}}); mixMode = 3; setGradePalette(["#000000","#ffffff"]); }
      updatePerf(1/30);
    }
    perfStop();
  });
  const rec = await page.evaluate(()=>({len:perfRec.len, srcs:perfRec.sources.length, mac:perfRec.data.some(f=>("@"+window.__mac) in f.v), pal:perfRec.data.some(f=>f.t > 0 && "#pal" in f.v)}));
  assert.ok(Math.abs(rec.len - 2) < 1e-6); assert.equal(rec.srcs, 2); assert.ok(rec.mac); assert.ok(rec.pal);
  await page.evaluate(()=>{ applySourceSpec("A", {kind:"pattern", pattern:"bars"}); perfSeek(1.5); });
  assert.deepEqual(await page.evaluate(()=>[SRC.A.mode, mixMode, gradePalette.length]), ["synth", 3, 2]);
  await page.evaluate(()=>perfSeek(0.2));
  assert.deepEqual(await page.evaluate(()=>[SRC.A.mode, gradePalette.length]), ["pattern", 0]);
  /* take over one control, overdub it, release */
  await page.evaluate(()=>{ perfPlay(0); perfRec.dub = true; for(let i=0;i<12;i++) updatePerf(1/30); chanBase.A.hue = 0.95; for(let i=0;i<12;i++) updatePerf(1/30); });
  assert.deepEqual(await page.evaluate(()=>[...perfRec.held]), ["A:hue"]);
  assert.equal(await page.evaluate(()=>chanBase.A.hue), 0.95, "the take leaves a held control alone");
  await page.evaluate(()=>perfRelease("A:hue"));
  const lane = await page.evaluate(()=>BI.takeLane(perfRec.data, "A:hue"));
  assert.ok(lane.some(p=>p[1] === 0.95), "overdub written");
  assert.equal(await page.evaluate(()=>BI.takeSample(BI.takeIndex(perfRec.data), 1.9).v["A:hue"]), await page.evaluate(()=>BI.takeSample(BI.takeIndex(perfRec.orig), 1.9).v["A:hue"]), "the rest of the take is as it was");
  await page.evaluate(()=>perfRestoreKey("A:hue"));
  assert.ok(await page.evaluate(()=>JSON.stringify(BI.takeLane(perfRec.data, "A:hue")) === JSON.stringify(BI.takeLane(perfRec.orig, "A:hue"))));
  await page.evaluate(()=>perfClearKey("A:hue"));
  assert.equal(await page.evaluate(()=>BI.takeLane(perfRec.data, "A:hue").length), 1);
  await page.evaluate(()=>undo());
  assert.ok(await page.evaluate(()=>BI.takeLane(perfRec.data, "A:hue").length > 10), "undo brings the movement back");
  /* loop a passage */
  await page.evaluate(()=>{ perfStop(); perfRec.loop = true; perfRec.range = [0.5, 1.0]; perfPlay(); for(let i=0;i<40;i++) updatePerf(1/30); });
  const t = await page.evaluate(()=>perfRec.t);
  assert.ok(t >= 0.5 && t <= 1.0, "stays in the passage: "+t);
  /* and it all survives a save */
  await page.evaluate(()=>perfStop());
  const p = await page.evaluate(()=>serializePatch());
  assert.equal(p.perfV, 2); assert.equal(p.perfSources.length, 2); assert.deepEqual(p.perfLoop, {a:0.5, b:1, on:true}); assert.ok(p.perfOrig);
  await page.evaluate(p=>{ perfClear(); BENDR_API.loadPatch(p); }, p);
  assert.deepEqual(await page.evaluate(()=>[perfRec.data.length > 10, perfRec.sources.length, perfRec.range]), [true, 2, [0.5, 1]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("media bin: content identity, no duplicates, relink by content", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  const png = fs.readFileSync(path.resolve(HERE, "fixtures", "still.png"));
  const hash = createHash("sha256").update(png).digest("hex");
  const b64 = png.toString("base64");
  const r = await page.evaluate(async ([b64, hash])=>{
    const bytes = Uint8Array.from(atob(b64), c=>c.charCodeAt(0));
    const blob = new Blob([bytes], {type:"image/png"});
    /* a patch that wants it, before it is here */
    BENDR_API.loadPatch({app:"bendr", v:5, chan:{}, master:{}, srcFile:{B:{kind:"file", media:hash, still:true}},
                         media:[{id:hash, name:"still.png", hash, bytes:bytes.length, mime:"image/png"}]});
    const missing = BENDR_API.media.missing().map(x=>x.id);
    const waitingBefore = SRC.B.mode;
    const ref = BENDR_API.media.add(blob, {id:hash, hash, name:"renamed.png", mime:"image/png"});
    const again = BENDR_API.media.add(new Blob([bytes]), {id:hash, hash, name:"other.png"});
    await new Promise(r=>setTimeout(r, 300));
    return {missing, waitingBefore, ref, again, mode:SRC.B.mode, still:SRC.B.still, n:BENDR_API.media.list().length, hasIt:BENDR_API.media.has([hash, "nope"])};
  }, [b64, hash]);
  assert.deepEqual(r.missing, [hash]);
  assert.equal(r.ref.id, hash); assert.equal(r.again.id, hash);
  assert.equal(r.mode, "file"); assert.equal(r.still, true);
  assert.equal(r.n, 1);
  assert.deepEqual(r.hasIt, [hash]);
  /* the same picture dropped again, under another name, is the same media */
  const h2 = await page.evaluate(async b64=>{
    const f = new File([Uint8Array.from(atob(b64), c=>c.charCodeAt(0))], "x.png", {type:"image/png"});
    handleFile(f, "C", {quiet:true});
    await mediaSettle();
    return [SRC.C.mediaId, new Set(mediaBin.values()).size];
  }, b64);
  assert.deepEqual(h2, [hash, 1]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a take renders offline, with its source changes, the same twice", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  const ok = await page.evaluate(async ()=>{
    for(const c of ["vp09.00.10.08","avc1.42003e"]){
      try{ if((await VideoEncoder.isConfigSupported({codec:c, width:320, height:180, bitrate:1e6, framerate:30})).supported) return true; }catch(e){}
    }
    return false;
  });
  if(!ok){ await page.close(); return; }
  await page.evaluate(()=>{
    setProcRes(180, procAR);
    BENDR_API.loadPatch({app:"bendr", v:5, chan:{A:{hue:0}}, master:{gradeSat:0.5}, perfV:2,
      perfSources:[{kind:"pattern", pattern:"bars"}, {kind:"synth", gen:{shape:2, wave:1, col:1}}],
      perfTake:[{t:0, v:{"A:hue":0}, src:{A:0}}, {t:0.5, v:{"A:hue":0.5}, src:{A:1}, reset:["A"]}], perfLen:1});
  });
  const runs = [];
  for(let i=0;i<2;i++){
    runs.push(await page.evaluate(async ()=>{
      const sums = [], px = new Uint8Array(4*64);
      const b = await BENDR_API.render({take:true, returnBlob:true, seed:7, onFrame:()=>{
        let s = 0;
        for(let y=0;y<4;y++){ gl.readPixels(0, Math.floor(canvas.height*(y+0.5)/4), 64, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); for(const v of px) s = (s*31 + v) >>> 0; }
        sums.push(s);
      }});
      return {size: b ? b.size : 0, sums};
    }));
  }
  assert.ok(runs[0].size > 1000, "a file came back");
  assert.equal(runs[0].sums.length, 30);
  assert.deepEqual(runs[1].sums, runs[0].sums, "the same take and seed draw the same frames");
  assert.notEqual(runs[0].sums[5], runs[0].sums[25], "the source change is in the render");
  assert.deepEqual(errors, []);
  await page.close();
});

test("while linked, RETURN is in view in the header as well as under PATCH", {skip}, async ()=>{
  const {page, errors} = await open(browser);
  const seen = ()=>page.evaluate(()=>["btnLinkHdr","btnLinkReturn"].map(id=>{ const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.height > 0; }));
  assert.deepEqual(await seen(), [false, false]);
  await page.evaluate(()=>{ link.state = "on"; link.app = "cutr"; refreshLinkUI(); });
  assert.deepEqual(await seen(), [true, false]);   /* the menu one shows when PATCH is open */
  assert.equal(await page.locator("#btnLinkHdr").textContent(), "↩ CUTR");
  await page.evaluate(()=>{ link.state = "off"; refreshLinkUI(); });
  assert.deepEqual(await seen(), [false, false]);
  assert.deepEqual(errors, []);
  await page.close();
});
