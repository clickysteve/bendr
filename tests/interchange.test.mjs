/* The shared module, on its own: no browser, no BENDR. Run with node --test. */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import BI from "../bendr-interchange.mjs";

const neutral = id => BI.GRADE_NEUTRAL[id];

test("a neutral grade draws nothing", () => {
  assert.equal(BI.gradeUniforms(neutral, [], 0), null);
  /* the swap amount alone, with the order at RGB, is still nothing */
  const g = id => id === "gradeSwapOrder" ? 0 : id === "gradeSwap" ? 1 : neutral(id);
  assert.equal(BI.gradeUniforms(g, [], 0), null);
  /* a palette with no amount is nothing */
  assert.equal(BI.gradeUniforms(neutral, ["#ff0000"], 0), null);
  /* a whole turn of hue is nothing */
  assert.equal(BI.gradeUniforms(neutral, [], 1), null);
});

test("AMOUNT pulls every correction to neutral and scales every process", () => {
  const vals = {gradeMix:0.5, gradeExposure:2, gradeSat:0, gradeFalse:0.8};
  const g = id => id in vals ? vals[id] : neutral(id);
  const u = BI.gradeUniforms(g, [], 0);
  assert.equal(u.exposure, 1);
  assert.equal(u.sat, 0.5);
  assert.ok(Math.abs(u.falseCol - 0.4) < 1e-12);
  const off = id => id === "gradeMix" ? 0 : g(id);
  assert.equal(BI.gradeUniforms(off, [], 0), null);
});

test("RESTRICT with no palette falls back to the eight-colour set, dithered when asked", () => {
  const vals = {gradeRestrict:1, gradeDither:0.5};
  const u = BI.gradeUniforms(id => id in vals ? vals[id] : neutral(id), [], 0);
  assert.equal(u.palMethod, 4);
  assert.equal(u.palN, BI.DEFAULT_RESTRICT.length);
  assert.equal(u.ditherAmt, 1);
});

test("frame guard: FREE changes nothing, PROTECTED covers, STRICT holds", () => {
  const p0 = {srcRot:0.3, srcZoom:0, srcX:0.2, srcY:0, shake:0, scanPersp:0.5, fbShearX:0.2};
  const p = {...p0};
  BI.guardChannel(p, BI.guardDefault("free"), 1);
  assert.deepEqual(p, p0);
  const q = {...p0};
  BI.guardChannel(q, BI.guardDefault("protected"), 1);
  assert.equal(q.scanPersp, 0, "perspective is held in PROTECTED");
  assert.equal(q.srcRot, 0.3, "rotation is allowed in PROTECTED");
  assert.ok(BI.covers({rot:q.srcRot, zoom:q.srcZoom, x:q.srcX, y:q.srcY, shake:q.shake, aspect:1}), "and covered by overscan");
  const s = {...p0};
  BI.guardChannel(s, BI.guardDefault("strict"), 1);
  assert.equal(s.fbShearX, 0);
  const m = {vignette:0.5, bezel:0.4, curvature:0.3};
  BI.guardMaster(m, BI.guardDefault("strict"));
  assert.equal(m.vignette, 0); assert.equal(m.bezel, 0); assert.equal(m.curvature, 0);
  /* one permission set by hand overrides the mode */
  const m2 = {vignette:0.5};
  BI.guardMaster(m2, BI.guardNormalize({mode:"strict", allow:{vignette:true}}));
  assert.equal(m2.vignette, 0.5);
});

test("frame guard settings survive their text form", () => {
  const s = BI.guardNormalize({mode:"protected", edge:"mirror", allow:{vignette:false, frameRotation:true, nonsense:true}});
  assert.equal(s.allow.nonsense, undefined);
  assert.deepEqual(BI.guardParse(BI.guardString(s)), s);
  assert.deepEqual(BI.guardNormalize(null), BI.guardDefault("free"));
});

test("takes: sample, overdub, clear, restore, slice", () => {
  const take = BI.takeNormalize([
    {t:0, v:{"A:hue":0, "M:abMix":0}, src:{A:0}},
    {t:1, v:{"A:hue":0.5}},
    {t:2, v:{"A:hue":1, "M:abMix":1}, src:{A:1}, reset:["A"]},
    {t:3, v:{"A:hue":0.2}}
  ]);
  const idx = BI.takeIndex(take, 2);
  const s = BI.takeSample(idx, 2.5);
  assert.equal(s.v["A:hue"], 1);
  assert.equal(s.src.A, 1);
  assert.equal(s.srcAt.A, 2);
  assert.equal(s.resetAt.A, 2);
  const d = BI.takeOverdub(take, "A:hue", [[0.5, 0.9], [1.5, 0.8]], 0.5, 1.5);
  const lane = BI.takeLane(d, "A:hue");
  assert.deepEqual(lane.filter(p=>p[0] <= 1.5).map(p=>p[1]), [0, 0.9, 0.8]);
  /* after the overdub the take carries on from where its own movement was */
  assert.equal(BI.takeSample(BI.takeIndex(d), 1.6).v["A:hue"], 0.5);
  assert.equal(BI.takeSample(BI.takeIndex(d), 2.5).v["A:hue"], 1);
  /* abMix untouched */
  assert.deepEqual(BI.takeLane(d, "M:abMix"), BI.takeLane(take, "M:abMix"));
  const c = BI.takeClearKey(d, "A:hue", 0.33);
  assert.deepEqual(BI.takeLane(c, "A:hue"), [[0, 0.33]]);
  assert.equal(c.find(f=>f.t === 2).src.A, 1, "clearing a lane keeps source changes");
  const r = BI.takeRestoreKey(c, take, "A:hue");
  assert.deepEqual(BI.takeLane(r, "A:hue"), BI.takeLane(take, "A:hue"));
  const sl = BI.takeSlice(take, 1.5, 3);
  assert.equal(sl[0].t, 0);
  assert.equal(sl[0].v["A:hue"], 0.5);
  assert.equal(sl[0].src.A, 0);
  assert.equal(sl.find(f=>f.t === 0.5).src.A, 1);
});

test("version 1 takes are version 1, and the bends keep their names", () => {
  assert.equal(BI.takeVersion({perfTake:[{t:0, v:{}}]}), 1);
  assert.equal(BI.takeVersion({perfTake:[], perfV:2}), 2);
  for(const b of BI.BENDS) assert.equal(BI.SWITCHES[b], undefined, b+" is a bend, not a switch");
});

test("source specs are tidied and compared by content", () => {
  assert.equal(BI.sourceNormalize({kind:"nope"}), null);
  const a = BI.sourceKey({kind:"file", media:"abc", in:0, speed:1, extra:1});
  const b = BI.sourceKey({kind:"file", media:"abc"});
  assert.equal(a, b);
});

test("content hash: SHA-256 of the file, or of size and three slices above 64 MB", async () => {
  const small = new Blob([new Uint8Array([1,2,3,4,5])]);
  const h = await BI.contentHash(small);
  assert.equal(h.mode, "full");
  assert.equal(h.hash, createHash("sha256").update(Buffer.from([1,2,3,4,5])).digest("hex"));
  /* a large file, sampled: build the expected digest the long way */
  const size = BI.HASH_FULL_LIMIT + 12345;
  const big = new Uint8Array(size);
  for(let i=0;i<size;i+=4096) big[i] = (i/4096) & 255;
  const r = await BI.contentHash(new Blob([big]));
  const sl = BI.HASH_SLICE;
  const H = createHash("sha256");
  H.update("cutr-sampled:" + size + ":");
  for(const at of [0, Math.floor(size/2 - sl/2), size - sl]) H.update(big.subarray(at, at + sl));
  assert.equal(r.mode, "sampled");
  assert.equal(r.hash, "s" + H.digest("hex"));
});

test("patches: media they need and what they hold", () => {
  const p = {app:"bendr", v:5, perfV:2, perfTake:[{t:0, v:{}}], perfLen:4,
    perfSources:[{kind:"file", media:"h1"}, {kind:"pattern", pattern:"bars"}],
    srcFile:{B:{kind:"file", media:"h2"}}, media:[{id:"h1", name:"a.mp4", hash:"h1"}],
    gradePalette:["#000000"], frameGuard:{mode:"protected"}, ext:{cutr:{x:1}}};
  const m = BI.patchMedia(p);
  assert.deepEqual(m.used.sort(), ["h1","h2"]);
  const d = BI.describePatch(p);
  assert.equal(d.perfV, 2); assert.equal(d.seconds, 4); assert.equal(d.grade, true); assert.equal(d.guard, true);
  assert.deepEqual(d.ext, ["cutr"]);
  assert.equal(BI.isPatch({}), false);
  assert.equal(BI.isPatch({bases:{}}), true);
});
