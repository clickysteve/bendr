# BENDR for other apps

BENDR can be driven by other programs in three ways, all speaking the same formats:

| route | what it is | when to use it |
|---|---|---|
| **Patch file** | a `.json` file: SAVE writes one, LOAD or a drop opens one | always works; no link, no network, no shared anything |
| **`BENDR_API`** | a JavaScript object on BENDR's `window` | code in the same page: tests, scripts in the console, an app that embeds BENDR |
| **Live link** | `postMessage` between two windows | another app opens BENDR in its own window and the two pass patches and footage back and forth |

The formats and the maths are defined once, in `BENDR_INTERCHANGE` (`src/p19_interchange.js`). BENDR uses it internally, and the build also writes it out as **`bendr-interchange.mjs`**, an ES module with no dependencies and no DOM, so another app reads and writes patches, takes, grades and frame-guard settings with exactly the code BENDR does.

```js
import BI from "https://bendr.allmyfriendsaresynths.com/bendr-interchange.mjs"; // or a vendored copy
BI.FORMAT              // {patch:5, perf:2, api:1, module:1}
BI.describePatch(p)    // what a patch holds, before loading it
```

Nothing in this document assumes any particular app on the other side.

## Compatibility

- **Within a version, things are only added.** A new parameter, field, switch, message or capability can appear in any release; none is renamed or removed without a new version number.
- **Unknown fields are ignored, never refused.** A reader skips what it does not recognise. BENDR keeps another app's data in a patch under `ext` untouched, and writes it back out on SAVE.
- **Old files keep working.** Every patch BENDR has ever written still loads and looks as it did. A patch from before GRADE and FRAME GUARD loads with GRADE neutral (it draws nothing) and the guard FREE (it holds nothing). A version 1 take plays as it always did.
- **A breaking change gets a new version** (`FORMAT.patch`, `FORMAT.perf`, `BENDR_API.version`, the link protocol name), and BENDR keeps reading the previous one for at least a release.
- **Capabilities, not version sniffing.** Ask `capabilities()` (or read the link handshake) for what a build supports.

## Parameter discovery

```js
const d = BENDR_API.describe();
d.params      // [{id, name, sec, min, max, def, master}] - every control, in panel order
d.sections    // [{id, name, master}]
d.switches    // the "#name" keys a take can carry (see below)
d.bends       // the six held bends
d.grade       // GRADE's neutral values and the names of its choices
d.guard       // FRAME GUARD's modes, edge fills and features
d.presets     // preset names
d.capabilities
```

A `master` parameter has one value for the whole output; any other has one per channel (`A` `B` `C` `D`). Values are plain numbers inside `[min, max]`; `def` is the default. Integer-valued controls (GRADE's SWAP ORDER, PALETTE METHOD and so on) are still numbers and are rounded where they are used, so they modulate and record like everything else.

## Capabilities

```js
BENDR_API.capabilities()
// {
//   api: 1, formats: {patch:5, perf:2, api:1, module:1},
//   take: {version:2, hz:24, maxSeconds:900, sources, macros, marks, loop, overdub, audioLock},
//   grade: true,
//   guard: {modes:["free","protected","strict"], edges:[...], perChannel:true},
//   media: {hash:"sha256", fullLimit:67108864, slice:2097152, kinds:["video","image"]},
//   sources: ["pattern","synth","text","glsl","feed","file","none"],
//   render: {offline:true, take:true},
//   link: {protocol:"bendr-link/1", messages:[...]}
// }
```

## The API

| call | what it does |
|---|---|
| `version`, `build`, `app` | `1`, `"v39.0"`, `"bendr"` |
| `interchange` | `BENDR_INTERCHANGE` itself |
| `describe()`, `capabilities()` | above |
| `getPatch(opts)` | the patch, exactly as SAVE writes it. `{take:false}` leaves the take out; `{orig:false}` leaves out the take's original |
| `loadPatch(patch, opts)` | loads a patch (undoable unless `{undoable:false}`). Returns `{missing}`: media it refers to that is not in the bin |
| `describePatch(patch)` | summary without loading |
| `getParam(id, ch)`, `setParam(id, v, ch)` | the base value of a control (what the panel shows). `ch` is ignored for master controls |
| `currentParam(id, ch)` | the value being drawn this frame: after modulation, bends, morph and the frame guard |
| `setSource(ch, spec)`, `getSource(ch)` | what a channel is looking at (source specs, below) |
| `media.has(hashes)` | which of these content hashes are already here |
| `media.add(blob, ref)` | adds footage, returns its reference; anything waiting for it loads |
| `media.list()`, `media.missing()` | what is here, what a loaded patch is still waiting for |
| `media.hash(blob)` | the content hash, as BENDR computes it |
| `transport.play(from)`, `.stop()`, `.seek(t)`, `.record()` | the take |
| `transport.loop(on, a, b)` | loop the whole take, or the passage `a`..`b` seconds |
| `transport.state()` | `{mode, t, len, loop, range, held, dub}` |
| `take.info()`, `take.keys()`, `take.lane(key)`, `take.marks()` | read the take |
| `take.clearKey(key)`, `take.restoreKey(key)` | hold one control still for the whole take; put back its original movement |
| `take.takeOver(key)`, `take.release(key?)`, `take.overdub(on)` | take a control away from the take, hand it back (all of them with no key) |
| `render(opts)` | offline render, a promise. `{take:true}` renders the take; `{range:[a,b]}` a passage; `{preroll:s}` runs that many seconds first without recording; `{seed:n}` makes chance repeatable; `{returnBlob:true}` resolves with the MP4 instead of downloading it; `{onFrame(i, t, total)}` is called after each frame is drawn |
| `on(event, fn)`, `off(event, fn)` | `"ready"`, `"patch"`, `"transport"`, `"take"`, `"link"` |

## Patch format (version 5)

A patch is one JSON object. Everything is optional except that it must look like a patch: `app:"bendr"`, or a `chan` or `bases` field (the same test LOAD has always used).

| field | holds |
|---|---|
| `app`, `v`, `bendr` | `"bendr"`, `5`, the build that wrote it |
| `chan` | `{A:{id:value,...}, B:..., C:..., D:...}` channel controls; missing ones take their default |
| `master` | `{id:value}` master controls, GRADE's among them |
| `routes` | `[{src, dst, amt, ch, inv, curve, ac, off}]` modulation patching |
| `mods` | modulators: LFOs, envelopes, macros (`{id, type:"macro", name, val}`) |
| `audioCfg`, `audioTaps`, `stems`, `stemLoop`, `stemResp` | audio analysis, per-input taps, the stem set (names and levels; the audio itself is never in a patch) |
| `midiMap` | learned controllers |
| `procAR`, `procRes` | the frame's shape and the processing resolution |
| `mixMode`.., `fbWrap`.., `chainOrder`, `stageEnabled`, `secBypass`, `busSrc`, `mixTopo`, `laySrc`.. | the mode switches, the chain and the routing |
| `srcMode`, `srcText` | generated sources (pattern, synth, text, shader, re-entry) |
| `srcFile` | `{ch: sourceSpec}` the clip or still on a channel, by media id |
| `gradePalette` | `["#rrggbb", ...]` at most 32 |
| `frameGuard` | frame guard settings (below), with `chan:{ch: settings}` for channels that have their own |
| `snapSlots`, `snapGlide` | the snapshot bank |
| `perfTake`, `perfLen`, `perfV` | the take (below) |
| `perfSources`, `perfMarks`, `perfLoop`, `perfAudio`, `perfOrig` | the take's tables |
| `media` | `[mediaRef]` the footage the patch refers to |
| `ext` | `{appName: anything}` other apps' data, carried and never read |

## Performance format (take version 2)

A take is a list of keyframes, sampled 24 times a second, each holding only what changed:

```js
{t: 1.25, v: {"A:hue": 0.4, "M:abMix": 0.7, "#mix": 3, "@mac2": 0.5},
 src: {B: 2},        // channel B switches to perfSources[2] at this moment
 reset: ["B"]}       // channel B's memory (feedback, delay, sync model) starts again from nothing
```

The first keyframe is at `t:0` and carries every key, so a take always starts from a known rig.

| key | is |
|---|---|
| `A:id` .. `D:id` | a channel control |
| `M:id` | a master control |
| `@id` | a macro's value: one knob driving several routes |
| `#sync` `#roll` `#rainbow` `#drop` `#melt` `#kill` | the bends, held (1) or not (0) |
| `#mix` `#mix2` `#mixM` `#wrap` `#nl` `#blend` `#mir` `#ff` `#fe` `#model` `#field` | version 1 switches |
| `#mixB` `#mixK` `#inv` `#meltMd` (and `2`, `M` variants), `#edge` `#fbinv` `#flip` `#il` `#osd` `#kc` `#topo` `#b1a` `#b1b` `#b2a` `#b2b` | version 2 switches: blends, keys, wipe direction, melt mode, frame edge, feedback, interlace, display, chroma key, topology, bus routing |
| `#pal` | GRADE's palette as `"#rrggbb,#rrggbb"` |
| `#fg`, `#fg:A`.. | the frame guard as text (`"protected/overscan/vignette-,frameRotation+"`); a channel's is `""` when it follows the master |

The tables beside it:

- `perfSources`: source specs; a keyframe's `src` indexes into it.
- `perfMarks`: `[{t, name}]` named places (another app's shot boundaries, say).
- `perfLoop`: `{a, b, on}` a looped passage.
- `perfAudio`: `{media, offset, name}` the soundtrack the take was made against; playback and the offline render start it at `offset + t`.
- `perfOrig`: the take as first recorded or imported, which RESTORE draws on.

A **version 1** take is the same list without `src`, `reset`, macros or the version 2 switches. `perfV` is absent; BI.takeVersion says which.

`BENDR_INTERCHANGE` has the operations: `takeIndex`/`takeSample` (the whole state at any time, quickly, with checkpoints), `takeCursor`, `takeKeys`, `takeLane`, `takeSetLane`, `takeOverdub`, `takeClearKey`, `takeRestoreKey`, `takeSlice`.

## Source changes

A source spec says what a channel is looking at:

```js
{kind:"pattern", pattern:"bars"}
{kind:"synth", gen:{shape, wave, col}}
{kind:"text", text:{body, font, size, ink, bg, ...}}
{kind:"glsl", code, f0, f2}
{kind:"feed", feed:"PGM"}
{kind:"file", media:"<hash>", in:12.5, speed:1, still:false, loop:true}
{kind:"none"}
```

`clock` (optional) starts a generated source's own clock there; `in` is where a clip starts when the source arrives. In a take, a source change at time `t` puts the clip at `in + (now - t) * speed`, live and in the offline render.

## Media references

Footage and stills are referred to, never embedded:

```js
{id, name, hash, mime, bytes, kind:"video"|"image"|"audio"|"other"}
```

`hash` is the content's identity: SHA-256 of the whole file up to 64 MB; above that `"s"` + SHA-256 of `"cutr-sampled:" + size + ":"` followed by three 2 MB slices (start, middle, end). `BI.contentHash(blob)` computes it. `id` is the hash once it is known.

BENDR keeps every file loaded in a session in its **media bin**, by hash. A file already there is never read, decoded or sent again, whatever it is called. A patch that names media the bin does not hold lists it as missing (PERFORM tab, MEDIA); dropping the files on the window relinks them by content, so a renamed copy is found too, and whatever was waiting loads.

## GRADE

A colour grade over the finished picture, after everything that feeds the frame back, so it never compounds. Its 30 controls are ordinary master parameters (`grade*`) and its palette is `gradePalette`. `BI.gradeUniforms(get, palette, hueTurns)` turns them into the shader's uniforms, or `null` when the grade is neutral, in which case nothing is drawn: an app that grades the BENDR way calls the same function and gets the same numbers.

## FRAME GUARD

```js
{mode:"free"|"protected"|"strict", edge:"overscan"|"mirror"|"wrap"|"clamp"|"black", allow:{featureId:true|false}}
```

FREE holds nothing. PROTECTED keeps the frame a full rectangle: the features that pull the picture off its edges are held at the value where they do nothing, and allowed movements are covered by the edge fill. STRICT also takes off the vignette, bezel, glass and display furniture. `allow` overrides the mode one feature at a time (`BI.GUARD_FEATURES` lists them, with what each holds). The guard works on values after modulation, bends and morph. `BI.guardChannel` / `BI.guardMaster` apply it to a set of values.

## Transport

`transport.play(from)` plays the take from a time (the loop passage's start by default), `seek(t)` puts every control and every channel's source where the take had them at `t`, and `loop(on, a, b)` sets the passage. A seek starts every channel's memory again, because what it held came from frames that were never drawn; render with `preroll` to fill it first.

While a take plays, touching a control takes it over: the take stops writing that control and leaves the rest running. With overdub on, what you do with it is written in when you release it, over the stretch you held it, and the take carries on from there unchanged. CLEAR and RESTORE (right-click a control, or `take.clearKey` / `take.restoreKey`) work on one control without touching anything else. All of these are undoable.

## Rendering

```js
const blob = await BENDR_API.render({take:true, range:[8, 16], preroll:2, seed:1, returnBlob:true});
```

A take render plays the take once from its start (or the passage), resets every modulator, buffer and frame counter first, seeds chance, and seeks each channel's clip to where the take had it. Two renders of the same take with the same seed draw the same frames. `preroll` runs the take for that long before the first recorded frame so feedback, trails and delays are already full, as they were when the passage was played in place.

## The live link

Another app opens BENDR in a window and the two exchange messages with `postMessage`, and nothing else: no shared storage, no cookies, no server, nothing uploaded. Footage passes from one window to the other inside the browser, and only files BENDR does not already hold.

### Handshake

1. The app makes a random session id (16 to 128 characters from `A-Z a-z 0-9 _ -`) and opens
   `https://bendr.allmyfriendsaresynths.com/#link=SESSION&from=ORIGIN`
   where `ORIGIN` is its own origin. The fragment never leaves the browser, and BENDR removes it from the address bar at once.
2. BENDR answers only if `ORIGIN` is on its list and it has an opener. It posts `hello` to `window.opener` **addressed to `ORIGIN`**, so the browser delivers it only if the opener really is at that origin.
3. The app checks the message's origin is BENDR's, that it came from the window it opened, and that the session matches, then replies `welcome`, addressed to BENDR's origin.
4. BENDR checks the origin, that the message came from `window.opener` itself, and the session. The link is up.

Every message after that is checked the same three ways, on both sides: origin, source window, session. A message failing any of them is dropped without a reply.

Both sides list their capabilities (`hello.caps`, `welcome.caps`) and use only what both understand.

### Messages

All carry `{proto:"bendr-link/1", session, type, ...}`.

| type | from | body |
|---|---|---|
| `hello` | BENDR | `{app, build, caps}` |
| `welcome` | app | `{app, caps}` |
| `media-want` | app | `{ask, hashes}`: which of these do you have? |
| `media-have` | BENDR | `{ask, have}` |
| `media-put` | app | `{ref, blob}`: a file BENDR does not have |
| `patch-load` | app | `{patch, label, ref, play}` |
| `patch-return` | BENDR | `{patch, ref}`: RETURN was pressed; `ref` echoes the app's |
| `status` | BENDR | `{got}` or `{error}` |
| `bye` | either | the window is closing or the link is ending |

### Origins

| origin | app |
|---|---|
| `https://bendr.allmyfriendsaresynths.com` | BENDR (`clickysteve.github.io/bendr/` redirects here) |
| `https://clickysteve.github.io` | apps served as GitHub Pages project sites, CUTR at `/cutr/` today |
| `https://cutr.allmyfriendsaresynths.com` | CUTR's own domain, once it is served there |
| `http://localhost:*`, `http://127.0.0.1:*` | development builds, accepted only by a development build |

`clickysteve.github.io` is **one origin shared by every project page under it**: the origin alone cannot tell two of those apps apart, and any page there is same-origin with any other. On that origin the source-window check and the session id are what tie a link to the window that asked for it. A custom domain is its own origin and does not have this weakness; serving each app from its own domain is the stronger arrangement.

The file route works with or without a link, always.

## Examples

**Load a patch and play it, from a script in the same page**

```js
const res = BENDR_API.loadPatch(patch);
if (res.missing.length) console.log("waiting for", res.missing.map(m => m.name));
BENDR_API.transport.play(0);
```

**Send footage only if it is not there**

```js
const ref = {id: hash, hash, name: file.name, mime: file.type, bytes: file.size, kind: "video"};
if (!BENDR_API.media.has([hash]).length) BENDR_API.media.add(file, ref);
```

**Drive BENDR from another window**

```js
const session = crypto.randomUUID().replace(/-/g, "");
const bendr = window.open(`https://bendr.allmyfriendsaresynths.com/#link=${session}&from=${encodeURIComponent(location.origin)}`, "bendr");
const BENDR_ORIGIN = "https://bendr.allmyfriendsaresynths.com";
const send = (type, body) => bendr.postMessage({proto: "bendr-link/1", session, type, ...body}, BENDR_ORIGIN);
addEventListener("message", e => {
  const d = e.data;
  if (e.origin !== BENDR_ORIGIN || e.source !== bendr || !d || d.proto !== "bendr-link/1" || d.session !== session) return;
  if (d.type === "hello") { send("welcome", {app: "myapp", caps: {}}); send("media-want", {ask: 1, hashes: [hash]}); }
  if (d.type === "media-have" && !d.have.includes(hash)) send("media-put", {ref, blob: file});
  if (d.type === "media-have") send("patch-load", {patch, label: "Passage 3"});
  if (d.type === "patch-return") useTheEdit(d.patch);
});
```
