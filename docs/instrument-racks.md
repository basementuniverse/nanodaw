# Instrument racks: layers, splits and macros

An investigation, December 2026, and the plan that came out of it.

> **Status: option 2 is built** (version 0.2.0): song-level macros
> (`Song.macros`, `player.setMacro`) and `stack` patches with key and
> velocity zones, in the runtime and the DAW. The answers to the open
> questions at the end are what it follows. The format stays at
> `SONG_VERSION` 1, since nothing has been released: the first release
> will be 1.0.0. Differences from the sketch below:
>
> - control edges are drawn in the macro colour (purple), not dashed;
> - a value with an automation lane can't join a macro (the DAW refuses,
>   and the validator warns that the lane is ignored), rather than the
>   macro silently winning;
> - zone gain and pan are automatable (`v1.pad.gain`), as well as the
>   zone's patch values;
> - New → Stack moves the track's patch automation and macro targets
>   onto the new zone (`v1.filter.cutoff` → `v1.lead.filter.cutoff`), so
>   nothing changes in the sound.
>
> Step 4 of the plan (macros inside stacks, zone outputs into the graph,
> crossfades, starter stacks) isn't done.

The question: how could minidaw do what Reason's Combinator does? That is:

- **Layers:** one key plays several instruments at once.
- **Splits:** different instruments on different key ranges, or velocity
  ranges.
- **Macros:** one knob drives several parameters, each over its own
  range (minimum to maximum).

Two ideas were raised. The first is to move everything into the Routing
graph: oscillators, filters, envelopes and LFOs as separate nodes, with
MIDI and Track nodes, typed edges, and knobs drawn on the nodes. The
second is something in between: keep the Patch tab, and add layering
and macros some other way.

**In short:** the full modular graph is possible, but it would mean
rewriting the synth, the format and both editors. It also brings
problems (polyphony, units, Web Audio's feedback limits, CPU cost and
the canvas UI) that layers and macros don't need solved. The three
features separate cleanly, and each fits the current design with a
small change:

- macros as a song-level control that plugs into the param paths the
  runtime already has;
- layers and splits as a new patch type, a **stack**, which plays other
  patches over key and velocity zones.

This is close to how Ableton's Instrument Rack (chains, zones, macros)
and the Combinator itself work: fixed devices in a container, rather
than a modular synth. The rest of this document explains why, then
sketches the design.

> **Naming.** minidaw already uses *layer* for a stem the game fades
> (`track.layer`, `player.setLayer`). So this document calls the
> Combinator's layers **zones**, and the container a **stack**. A zone
> that covers every key and velocity is a layer in the Combinator's
> sense.

## How minidaw works today

These are the parts the new features touch.

### Tracks, patches and instruments

- A track has notes and **one** patch (`Track.patch`, a key into
  `Song.patches`). See [types.ts](../packages/song-runtime/src/format/types.ts).
- `buildSong` makes one `Instrument` per track. Its output goes through
  the track's fader, pan, layer gain and mute, and then into the
  routing edges. See [build.ts](../packages/song-runtime/src/graph/build.ts).
- The scheduler and live input talk to an instrument through a small
  interface: `noteOn`, `noteOff`, `releaseAll`, `allOff` and `setPatch`.
  See [scheduler.ts](../packages/song-runtime/src/engine/scheduler.ts) and
  `SongPlayer.noteOn`.
- An instrument is a **fixed voice**: source, then an optional filter,
  then the VCA, then the tremolo and pan LFOs. Only the source differs
  between patch types (subtractive, FM, wavetable). See
  [instrument.ts](../packages/song-runtime/src/synth/instrument.ts). The
  voice is built node by node at each note-on. That code holds many
  small details that keep it cheap and musical:
  - filter modulation goes into `detune`, in cents, so it moves in
    octaves;
  - modulated params run at k-rate;
  - the tremolo is `1 + amount·(lfo − 1)/2`;
  - pulse width is scaled by the period;
  - glide and legato keep their own state.

### Param paths: the common currency

- Every continuous value is registered in the `ParamRegistry` under a
  path: `v1.filter.cutoff`, `v1.lfo1.rate`, `reverb.mix`, `v1>reverb`
  (a send), `master.gain`. See
  [params.ts](../packages/song-runtime/src/engine/params.ts).
- An entry drives a **list** of `AudioParam`s, in natural units (Hz,
  cents, linear gain).
- Patch values are per-track `ConstantSourceNode` controls that every
  voice connects to. So a change reaches notes that are already
  sounding.
- Automation lanes, MIDI learn, `SongPlayer.update` and the DAW's
  knobs all address values by path. See
  [view/params.ts](../packages/daw/src/view/params.ts) and
  [midi-learn.ts](../packages/daw/src/audio/midi-learn.ts).
- MIDI learn maps one CC to one path, through the knob's own scale.

This is the most useful thing the design already has. A macro is just a
new kind of thing that drives paths.

### Routing

- `Song.nodes` and `Song.edges` form an audio-only graph: tracks and
  effects go to master. Edges are post-fader and cycles are refused.
- The Routing tab draws it with graph-builder, and the inspector on the
  right holds the knobs. See [routing.ts](../packages/daw/src/ui/routing.ts)
  and [inspector.ts](../packages/daw/src/ui/inspector.ts).
- graph-builder draws to a canvas. It supports several typed ports per
  node, data on ports and edges, `canConnectPorts` validation and
  custom drawing callbacks. It has **no widgets inside nodes**: knobs
  on a node would be drawn and hit-tested by hand, or laid over the
  canvas as HTML that follows the camera. Only one graph-builder can
  run on a page. It also refuses a second edge between the same two
  ports.

### Live edits and rebuilds

- `SongPlayer.update` compares the old and new song's *shape*: tempo,
  effect structure, track ids and patch types, and edges. If the shape
  is the same, it applies values in place, without a gap. If not, it
  rebuilds the song, which cuts reverb and delay tails.
- Most patch edits are values, so they're smooth. Only LFO structure
  rebuilds part of a voice.

### The game

- The runtime is what games ship. It's about 17 KB gzipped, with no
  dependencies, and songs are a few kilobytes. Every feature added to
  the format is a feature the runtime must carry.

## Option 1: everything in the graph (modular)

### How it would work

The Patch tab would go away. Each track's sound would be built from
module nodes in the Routing graph:

```
[Track: Viola] ─notes─┬─► [Osc] ─audio─► [Filter] ─audio─► [VCA] ─► [Voices] ─► [Chorus] ─► [Master]
                      ├─► [ADSR] ─────────────ctrl──────────► VCA.gain
                      └─► [ADSR] ──ctrl──► Filter.cutoff
[Macro 1] ─ctrl─► Filter.cutoff, Chorus.mix
[MIDI in] ─notes─► [Track: Viola]
```

- **Node types:**
  - note sources (Track, MIDI input);
  - per-note modules (oscillator, FM operator, wavetable, filter, VCA,
    envelope, per-note LFO);
  - a voice mixer, where the per-note signals become one signal;
  - shared modules (free LFO, macro);
  - the effects and master that exist now.
- **Edge types:** notes (events: pitch, velocity, gate), audio, and
  control (modulation into a parameter). Each type would be drawn in
  its own colour, and `canConnectPorts` would refuse mismatched ones.
- **Layering:** one Track feeds two voice chains.
- **Splits:** a note edge with a key range.
- **Macros:** a Macro node with control edges to any parameter.
- The knobs would sit on the nodes.

It's a good fit for layering and macros, because both fall out of the
wiring. But the cost is in everything else.

### Problems

1. **Polyphony splits the graph in two.** Oscillators, filters and
   envelopes must exist once per note: `Instrument.build` makes them at
   each note-on. Effects exist once per track. A modular graph mixes
   both kinds, so it needs a voice boundary. Everything upstream of the
   voice mixer is copied for every note, and everything downstream
   exists once. The editor has to show where that boundary is and
   refuse wiring that crosses it the wrong way. For example, a
   per-note envelope can't drive the chorus, because there are eight
   of it. Modular systems handle this with polyphonic cables or
   mono/poly modes. It's workable, but it's a concept every patch has
   to get right, and today nobody has to think about it.

2. **Control edges need units.** An LFO outputs −1 to 1. The thing it
   drives might be in cents (pitch), octaves (cutoff), Q, gain, an FM
   index, or a pulse width scaled by the period. Today those
   conversions are hand-written in `instrument.ts`, `subtractive.ts` and
   `fm.ts`. In a modular graph, every control edge needs an amount and
   a unit, or there need to be adapter nodes. This is the modulation
   matrix problem (see [future-ideas.md](future-ideas.md)) spread
   across the canvas.

3. **Web Audio can't do tight feedback.** A loop needs at least one
   128-sample block of delay. A patching UI invites loops that can't
   work, such as FM feedback or Karplus-Strong. The validator must
   refuse cycles except through a delay, which is what we do now, but
   now with many more ways to make one.

4. **CPU.** Per-node overhead is already most of the cost (see
   *Known limitations* in the [README](../README.md)). A wavetable
   voice can take up to 9 ms to build. A generic interpreter can't
   apply the hand-tuned savings: k-rate params, shared controls, one
   filter stage with Q. And free-form patches tend to grow.

5. **The runtime and the format grow.** The game would ship a graph
   interpreter and its validation. Patches would go from about twenty
   numbers to lists of nodes and edges. Existing songs and starter
   patches would need converting to a version 2 format. The converter
   is doable, but every existing sound would be rebuilt in the new
   engine and would need re-checking by ear.

6. **The UI.** One subtractive patch has about 50 knobs. As modules on
   a canvas, with knobs drawn on them, that's a lot of zooming and
   panning to change a filter. Knobs on nodes need:
   - drawing and hit-testing in graph-builder, or HTML overlays kept in
     step with the camera;
   - the right-click menu (automate, MIDI learn), the orange
     "automated" state and fine drags with Shift;
   - redoing everything [controls.ts](../packages/daw/src/ui/controls.ts)
     and the cells already do.

   And since only one graph-builder can run on a page, a track's voice
   graph and the song's routing graph can't be open side by side. In
   practice you'd want "open this track's voice", which ends up as a
   Patch tab again.

7. **More rebuilds.** Rewiring is structural. More edits would rebuild
   the voice or the song, which can click and cuts tails.

8. **Workflow.** Most of the time, the job is to make a soft pad
   brighter. Fixed panels are quicker for that than wiring modules.

### Verdict

It's not impossible, but it's a large job (several weeks: L+) that
replaces the synth, the format, the Patch tab and the Routing tab
together. Most of that work goes on problems that layers and macros
don't have.

If a modular synth is wanted later, for sound design, the safer form
is a fourth patch type, `modular`. That would be a per-note graph only,
with a fixed note input and audio output, so the polyphony boundary
never shows. It would be one more kind of device, as Bitwig's Grid
sits inside an ordinary track. It doesn't need to be the structure of
the whole DAW.

## Option 2: stacks and macros (recommended)

Keep the fixed voices as the *devices*. Add the two missing pieces
alongside them:

- **macros** drive param paths, so they work with everything that
  already has a path;
- **stack patches** let one track play several patches, by zone.

Reason's own rack works on the same principle. It has fixed devices
with audio cables and CV cables between them, and the Combinator wraps
devices. It doesn't break a synth into modules.

### 2a. Macros

A macro is a named value from 0 to 1. It sets a list of targets, each
over its own range:

```jsonc
"macros": [
  {
    "id": "brightness",
    "value": 0.4,
    "to": [
      ["lead.filter.cutoff", 400, 6000, "exp"],
      ["pad.filter.cutoff", 800, 3000, "exp"],
      ["reverb.mix", 0.5, 0.2],
      ["lead.lfo1.pitch", 0, 15]
    ]
  }
]
```

- **A target** is a param path, then the value at 0 and the value at
  1. `min` may be larger than `max`, so a macro can turn one thing up
  and another down. The curve is `lin` (the default) or `exp`, for
  Hz-like values. The DAW picks the curve from the knob's own scale
  (log scales get `exp`).
- **Semantics:** *replace*, as in the Combinator. While a value is a
  target, the macro sets it, and its own knob shows the result. The
  other choice is *offset*: the macro adds to the knob's own value, as
  modulation does in Bitwig. That's more flexible, but it's harder to
  read, and the ranges depend on where the knob was left. Replace is
  the simpler model.
- **One driver per value:** a value is set by its knob, by its
  automation lane, or by one macro. Validation warns when a target has
  a lane too, and the DAW doesn't offer it.
- **Path:** `macro.<id>`. That makes a macro automatable,
  MIDI-learnable and recordable with no new code in those features.
  One CC can then drive many values, through the existing one-to-one
  MIDI learn. The id `macro` is reserved, like `master`.

#### In the runtime

Each macro is a `ConstantSourceNode` (its value, registered as
`macro.<id>`, so automation and `update` move it). For each target:

```
macro ─► WaveShaper (curve: 0…1 → min…max, lin or exp) ─► every AudioParam of the target's entry
```

- The target's own base value is set to 0, and the entry is marked as
  driven, so `update` and automation leave it alone.
- This works because every registered value is an `AudioParam` in
  natural units, and signals connected into it add to its value. Patch
  values are already controls, and effect mixes are controls too (see
  `wetDry` in [fx/common.ts](../packages/song-runtime/src/fx/common.ts)).
- A wave shaper maps a signal through any curve. The wavetable voice
  already uses this to turn the position into frame weights. So `exp`
  ranges, and later any curve, cost one node per target, and
  automating a macro moves its targets smoothly at audio rate.
- **Value-level alternative:** compute the target values in JavaScript
  and write them as if they were automation. It needs no new nodes.
  But an automated macro would then have to be turned into ramps on
  every target: a `lin` macro lane through an `exp` mapping is an
  exponential ramp, which works exactly, but other combinations need
  sampling. The signal route is simpler and smoother.
- **Limits:**
  - Only values with paths can be targets. Switches and structure
    (wave shapes, filter type, an LFO's on/off) can't. The Combinator's
    buttons can toggle those, but that would mean a rebuild, so leave
    it out.
  - A tempo-synced value (a delay time written as `1/8.`) stops being
    synced while a macro drives it, as with automation now.
- **Edits:** changing a macro's value, or a target's min, max or curve,
  happens live. Adding or removing a target is part of the song's
  shape, so it rebuilds. It could be reconnected live later if that
  matters.

#### For the game

The same control is the *parameters, not just layers* idea in
[future-ideas.md](future-ideas.md):

```ts
player.setMacro('tension', 0.8, { fade: 2 });
```

The composer maps `tension` onto filter cutoffs, the reverb mix and a
layer's level. The game only sets one number. That would cost the
runtime one method.

#### In the DAW

- **In the Routing graph:** a macro is a node with a control output.
  Each node it drives gets a control input (a small port on its top
  edge). The control edges are drawn dashed, in another colour, and
  `canConnectPorts` keeps them apart from audio. They're stored in
  `song.macros`, not `song.edges`, so the audio graph and its cycle
  check don't change.
  - Because graph-builder refuses a second edge between the same two
    ports, there's one edge per macro and node, carrying all the
    targets on that node. "Brightness → Lead" might carry
    `filter.cutoff` and `lfo1.pitch`.
  - You can see at a glance what a macro touches.
- **The inspector,** for a selected macro, shows:
  - its knob;
  - its targets, grouped by node, each with a min knob, a max knob, a
    curve and a remove button;
  - **+ Target**, a picker grouped like the automation lane picker
    (`songParams`).
- **Mapping from any knob:** right-click any knob, then choose
  *Add to macro ▸ Brightness* or *New macro…*. The target starts with
  both ends at the knob's current value. Then:
  - **Set min** and **Set max** take the knob's current value. Turn the
    macro to 0, set the knob where you want it, and press *Set min*.
    Then do the same at 1 for *Set max*.
- **Driven knobs** show the macro's value (min + range × the curve
  of the macro value) with a ring in the macro colour, as automated
  knobs turn orange now. Dragging one does nothing, or offers to edit
  its range.
- **A Macros strip:** the macros' knobs could also sit in the
  arrangement's corner, like the Layers preview. Then they're in reach
  from every tab, and the Launchkey's knobs can be learned to them.

### 2b. Stack patches (zones)

A new patch type plays other patches, each over a zone:

```jsonc
"patches": {
  "pad": { "type": "subtractive", ... },
  "bell": { "type": "fm", ... },
  "bass": { "type": "subtractive", ... },
  "split-keys": {
    "type": "stack",
    "zones": [
      { "id": "bass", "patch": "bass", "keys": [0, 54], "transpose": -12 },
      { "id": "pad",  "patch": "pad",  "keys": [55, 127], "gain": 0.7 },
      { "id": "bell", "patch": "bell", "keys": [55, 127], "velocity": [90, 127], "gain": 0.4, "pan": 0.3 }
    ]
  }
}
```

- **A zone** plays a patch for notes whose key is in `keys` and whose
  velocity is in `velocity` (both inclusive, all of them by default).
  It can transpose the notes, and it has a level, a pan and a mute.
- **Layering:** zones that overlap. **Splits:** zones side by side.
- **Zones refer to other patches by name.** So the zones' patches are
  ordinary patches: they're edited with the existing panels and can be
  used on their own. A stack can't contain another stack.
- **Ids:** zone ids are unique within the stack, and they become part
  of param paths.

#### In the runtime

- **One instrument per zone.** A track whose patch is a stack gets a
  `StackInstrument` with the same interface as `Instrument` (`noteOn`,
  `noteOff`, `releaseAll`, `allOff`, `setPatch`, `dispose`, `output`).
  So the scheduler, `SongPlayer.noteOn` and live input don't change.
- **Notes:** its `noteOn` passes the note to every zone that matches,
  with the zone's transpose. It returns one handle holding each zone's
  voice.
- **Outputs:** each zone's instrument goes through the zone's level
  and pan, and they sum into the track's fader. So the routing graph
  doesn't change: a stack track is still one node.
- **Params:** each zone's instrument is created with the id
  `<track>.<zone>`. Its params are then `lead.pad.filter.cutoff`, and
  its random seeds differ from the other zones'. Zone level and pan
  are `lead.pad.gain` and `lead.pad.pan`. All of them can be
  automated, MIDI-learned and driven by macros.
- **Live edits:**
  - Changes to zone keys, velocity, transpose, level and pan apply
    live.
  - So do value edits in a zone's patch. `SongPlayer.update` must look
    at the patches a stack refers to, not just the stack object.
  - Adding or removing a zone, or changing a zone's patch type, is
    part of the shape, so it rebuilds.
- **CPU:** a note that sounds in three zones costs three voices. Each
  zone has its own polyphony, glide and LFOs.

#### In the DAW

- **New ▾** gets *Stack*: a stack with one zone playing the track's
  current patch, so nothing changes until you add a zone.
- **The Patch tab** for a stack shows a rack at the top:
  - A keyboard ruler with a bar for each zone across its key range.
    Drag the ends to set the range, and Shift+drag to set the velocity
    range in a second, smaller bar.
  - A strip for each zone: its patch (a select, with New and Duplicate
    as now), level, pan, transpose and mute. Alt+click it to hear only
    that zone.
  - Click a zone to edit its patch with the existing panels below the
    rack. The panels need one change: the prefix their knobs' param
    paths use (`lead.pad.` rather than `lead.`).
- **Live input and recording** play the selected track, so they play
  the whole stack. That's the Combinator experience on the Launchkey,
  with nothing to change.
- **Patch management** must follow stack references:
  - `renamePatch` updates the zones that use the patch;
  - `deletePatch` refuses a patch that a stack uses;
  - `patchUsers` counts zones as users;
  - the game export keeps patches that a stack uses (today it drops
    every patch no *track* plays; see
    [export.ts](../packages/song-tools/src/export.ts)).
- **Orphaned lanes:** switching a track from a plain patch to a stack
  moves its params, from `lead.filter.cutoff` to
  `lead.<zone>.filter.cutoff`. That orphans automation lanes and macro
  targets. This already happens today when a track changes patch type
  (an FM track's `op2.level` lane). It could be fixed for both:
  - when a track's patch becomes a stack, its lanes move to the zone
    that plays the old patch;
  - the automation tab lists lanes with no target, so they can be
    deleted.

#### Later, if wanted

- **Macros in the stack itself:** targets relative to the stack
  (`pad.filter.cutoff`), so a stack is a complete, reusable instrument
  with its own knobs, as a Combinator patch is. They'd use the same
  machinery, created per track as `lead.macro.<id>`. Song-level macros
  cover more ground first: they reach effects and other tracks, and
  the game can use them.
- **Zone outputs in the routing graph:** the track node gets one output
  per zone (`lead/bell`), so a zone can have its own effects. Until
  then, a zone that needs its own effects can be a separate track with
  the same notes.
- **Key crossfades** between zones (a `fade` in semitones), as
  samplers do.
- **Round robin or random zones,** for variation in repeated notes.
  That links to *generative variation* in
  [future-ideas.md](future-ideas.md).
- **Starter stacks** (piano and bell, strings and pad), and MIDI import
  suggesting them.

## Option 3: zones as note routing in the graph

This option sits closer to the original graph idea. It splits a track
into its **notes** and its **instruments**, and draws both in the
Routing graph:

```
[Track: Viola] ─notes (C2–B3)──► [Instrument: bass] ─audio─► [Chorus] ─► [Master]
               └notes (C4–G9)──► [Instrument: pad]  ─audio─► [Reverb] ─► [Master]
```

- A track node only holds notes. Instrument nodes hold a patch, a
  fader and a pan.
- Note edges carry the key and velocity ranges and a transpose.
- Every instrument is a full routing node, so each zone gets its own
  effects and sends.

Compared with the stack:

| | Stack patch (2b) | Note routing (3) |
| --- | --- | --- |
| Effects per zone | Later, with zone outputs | Yes, from the start |
| A reusable instrument | Yes: it's a patch | No: it's song structure |
| Where you edit it | The Patch tab | The Routing tab and inspector |
| Format change | A new patch type | Tracks lose `patch`, plus instrument nodes and note edges (a version 2 migration) |
| Runtime change | A small wrapper instrument | The scheduler and mutes become per instrument, and edges get two types |
| Mixer, solo and the game's layers | Per track, as now | Per instrument? Needs deciding |
| Graph clutter | None | One more node per zone |

Option 3 is the more flexible routing, but it touches the format and
the mixer model much more. It also loses the "a stack is a patch"
reuse. And the stack can grow towards it later (zone outputs) without
reworking anything. So the recommendation is 2b, unless effects per
zone turn out to be the main thing you want.

## Comparison

| | Size | Layers and splits | Macros | Effects per layer | Reuse | Risk to what works now |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Modular graph | L+ | Yes | Yes | Yes | Patches become graphs | High: the synth, format and editors are rewritten |
| 2a. Macros | M | No | Yes, plus the game | n/a | Song-level | Low: additive |
| 2b. Stack patches | M | Yes | With 2a | Later | Yes | Low: additive |
| 3. Note routing | M–L | Yes | With 2a | Yes | No | Medium: format v2 and the mixer model |

## Recommended plan

Each step is useful by itself and can ship by itself.

1. **Macros (M).**
   - Runtime:
     - the format (`Song.macros`) and validation;
     - `buildSong` wiring each macro through a wave shaper;
     - a "driven" flag on registry entries;
     - `shape` and `liveValues` in `SongPlayer`;
     - `player.setMacro`.
   - DAW:
     - macro nodes and control edges in Routing;
     - the macro inspector;
     - *Add to macro* in the param menu;
     - driven knobs;
     - cleaning up targets when a track or effect is deleted.
   - Tests:
     - validation and edits (unit);
     - a render test: a song with a macro at 0.3 sounds the same as the
       same song with each target set to its mapped value.
2. **Stack patches (M).**
   - Runtime:
     - the `stack` type and validation;
     - `StackInstrument` (a new `synth/stack.ts`);
     - `buildSong`, plus `update` following zone patches;
     - `shape`;
     - the export keeping patches that stacks use.
   - DAW:
     - the rack view in the Patch tab;
     - the param-path prefix for the panels;
     - stack-aware patch rename, delete and users.
   - Tests:
     - a render test: a two-zone stack sounds the same as two tracks
       playing the same notes with those patches;
     - zone filtering by key and velocity.
3. **Format version.** (Not done: unreleased, so it stays at 1; see the
   status note at the top.) Old runtimes would refuse a `stack` patch, but
   they would silently ignore `macros` and play the song wrongly. So
   bump `SONG_VERSION` to 2 when either lands. `migrateSong` from 1 is
   the identity, and an old runtime then refuses a new song clearly. A
   game updates its runtime to play new songs.
4. **Afterwards, as needed:** macros inside stacks, zone outputs into
   the routing graph, crossfades and starter stacks. If you still want
   a modular synth after that, add it as a `modular` patch type, not as
   the DAW's structure.

The runtime cost of steps 1 and 2 should be small: a wrapper
instrument, and a loop that wires macros. As a rough guess, that's a
few hundred lines, all of it additive.

## Open questions

1. **Zones:** in the patch (a stack, in the Patch tab; recommended) or
   in the routing graph (option 3)? It comes down to how much you want
   effects per zone straight away.
   Answer: in the patch (recommended).
2. **Macro scope:** song-level first (recommended; it reaches effects
   and other tracks, and the game can use it), stack-level first, or
   both together?
   Answer: song-level first (recommended).
3. **Macro semantics:** replace (the Combinator's model; recommended)
   or offset (modulation on top of the knob)?
   Answer: replace (recommended).
4. **Should games see macros** (`player.setMacro`)? Recommended, since
   it's the *parameters* idea from [future-ideas.md](future-ideas.md)
   at almost no cost.
   Answer: yes (recommended).
5. **How many macros:** any number, named (recommended), or a fixed
   bank of 4 or 8 to match the Launchkey's knobs?
   Answer: any number, named (recommended).
6. **Where macro knobs live in the DAW:** only in the Routing graph and
   inspector, or also as a strip in reach from every tab?
   Answer: also as a strip in reach from every tab.
7. **Version bump:** go to version 2 when these land (recommended), or
   stay on 1?
   Answer: the project hasn't been released or pushed to a remote yet, so
   this change could be 0.2.0, and I'll bump to 1.0.0 for the first release.