import type {
  Patch,
  Song,
  StackPatch,
  Zone,
} from "@basementuniverse/song-runtime";
import { STARTER_PATCHES } from "@basementuniverse/song-tools/starter-patches";
import {
  addPatch,
  addZone,
  BASIC_PATCHES,
  freePatchName,
  patchUsers,
  removeZone,
  setZone,
} from "../state/edits";
import type { Store } from "../state/store";
import { signed } from "../view/format";
import { keyName } from "../view/grid";
import { knobCell, type Cell } from "./cells";
import { faderGain, formatDb, formatPan, linear } from "./controls";
import { drag, el } from "./dom";
import { contextMenu, type MenuEntry } from "./menu";

// A stack's rack, at the top of the Patch tab: one row per zone, with the
// patch it plays, its key range drawn across the keyboard (drag the ends,
// or the middle to move it), its velocity range, transpose, level and pan.
// Click a zone to edit its patch in the panels below. Overlapping zones
// layer; zones side by side split the keyboard.

const KEYS = 128;
const TYPE_TAGS: Record<Patch["type"], string> = {
  subtractive: "",
  fm: " · FM",
  wavetable: " · Wavetable",
};

export interface StackRack {
  element: HTMLElement;
  update(song: Song): void;
}

export interface StackRackOptions {
  trackId: string;
  stackName: string;
  /** The zone whose patch the panels below edit */
  selected: string;
  select(zoneId: string): void;
  onError(e: unknown): void;
}

/** What decides which controls the rack has; when it changes, the rack is rebuilt */
export function rackShape(song: Song, stack: StackPatch): string {
  return JSON.stringify([
    stack.zones.map((z) => [z.id, z.patch]),
    Object.entries(song.patches).map(([n, p]) => [n, p.type]),
  ]);
}

export function createStackRack(store: Store, o: StackRackOptions): StackRack {
  const stackOf = (song: Song): StackPatch | null => {
    const p = song.patches[o.stackName];
    return p?.type === "stack" ? p : null;
  };
  const zoneOf = (song: Song, id: string): Zone | undefined =>
    stackOf(song)?.zones.find((z) => z.id === id);
  const edit = (
    label: string,
    id: string,
    change: Partial<Omit<Zone, "id">>,
    merge?: string,
  ) =>
    store.edit(
      label,
      (s) => setZone(s, o.stackName, id, change),
      merge ? { merge } : {},
    );

  const updates: ((song: Song) => void)[] = [];
  const stack = stackOf(store.song)!;

  // The keyboard ruler, lined up with the zones' lanes
  const ruler = el("div", { class: "zone-ruler" });
  for (let key = 12; key < KEYS; key += 12) {
    ruler.append(
      el("span", {
        class: "zone-octave",
        text: keyName(key),
        style: `left: ${(key / KEYS) * 100}%`,
      }),
    );
  }

  // + Zone: another patch from the song, a new one, or a starter patch
  const addButton = el("button", {
    class: "tool text",
    text: "+ Zone ▾",
    title: "Add a zone: another patch, played by the same notes",
  }) as HTMLButtonElement;
  const add = (
    label: string,
    recipe: (s: Song) => { song: Song; id: string | null },
  ) => {
    let id: string | null = null;
    store.edit(label, (s) => {
      const result = recipe(s);
      id = result.id;
      return result.song;
    });
    if (id) o.select(id);
  };
  const giveNew = (base: string, patch: Patch) => (s: Song) => {
    const name = freePatchName(s, base);
    return addZone(
      addPatch(s, name, structuredClone(patch)),
      o.stackName,
      name,
    );
  };
  // A floating menu: a drop-down here would be clipped by the scrolling panel
  const addEntries = (): MenuEntry[] => {
    const synths = Object.entries(store.song.patches).filter(
      (e): e is [string, Patch] => e[1].type !== "stack",
    );
    return [
      { heading: "Play a patch from this song" },
      ...synths.map(([name, p]) => ({
        label: `${name}${TYPE_TAGS[p.type]}`,
        run: () => add("Add zone", (s) => addZone(s, o.stackName, name)),
      })),
      { heading: "New patch" },
      ...(Object.keys(BASIC_PATCHES) as Patch["type"][]).map((type) => ({
        label: { subtractive: "Subtractive", fm: "FM", wavetable: "Wavetable" }[
          type
        ],
        run: () =>
          add(
            "Add zone",
            giveNew(
              type === "subtractive" ? "patch" : type,
              BASIC_PATCHES[type],
            ),
          ),
      })),
      { heading: "Starter patches" },
      ...Object.entries(STARTER_PATCHES).map(([name, p]) => ({
        label: `${name}${TYPE_TAGS[p.type]}`,
        run: () => add("Add zone", giveNew(name, p)),
      })),
    ];
  };
  addButton.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = addButton.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, addEntries(), o.onError);
  });
  const addMenu = addButton;

  const head = el(
    "div",
    { class: "zone-head" },
    el("span", { class: "patch-label", text: "Zones" }),
    addMenu,
    el("span", {
      class: "zone-hint",
      text: "Overlapping zones layer; zones side by side split the keyboard. Drag a range’s ends, or its middle to move it.",
    }),
  );

  const rows = stack.zones.map((zone) => zoneRow(zone.id));

  function zoneRow(id: string): HTMLElement {
    const song = store.song;
    const zone = zoneOf(song, id)!;
    const synths = Object.entries(song.patches).filter(
      ([, p]) => p.type !== "stack",
    );

    // The patch it plays
    const select = el("select", {
      class: "patch-select",
      title: "The patch this zone plays",
    }) as HTMLSelectElement;
    for (const [name, p] of synths)
      select.append(
        el("option", {
          text: `${name}${TYPE_TAGS[(p as Patch).type]}`,
          attrs: { value: name },
        }),
      );
    select.value = zone.patch;
    select.addEventListener("change", () => {
      select.blur();
      edit("Change zone patch", id, { patch: select.value });
    });
    const mute = el("button", {
      class: "tool small zone-mute",
      text: "M",
      title: "Mute this zone",
      on: {
        click: () =>
          edit("Mute zone", id, { mute: !zoneOf(store.song, id)?.mute }),
      },
    });
    const remove = el("button", {
      class: "remove",
      text: "×",
      title: "Remove this zone",
      on: {
        click: () =>
          store.edit("Remove zone", (s) => removeZone(s, o.stackName, id)),
      },
    }) as HTMLButtonElement;

    // The key range, across the keyboard
    const lane = el("div", { class: "zone-lane" });
    const bar = el(
      "div",
      { class: "zone-bar" },
      el("span", { class: "zone-range" }),
    );
    lane.append(bar);
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      o.select(id);
      const rect = lane.getBoundingClientRect();
      const keyAt = (x: number) =>
        Math.round(((x - rect.left) / rect.width) * KEYS);
      const [low, high] = zoneOf(store.song, id)?.keys ?? [0, 127];
      const barRect = bar.getBoundingClientRect();
      const edge = 7;
      const mode =
        e.clientX - barRect.left < edge
          ? "low"
          : barRect.right - e.clientX < edge
            ? "high"
            : "move";
      const start = keyAt(e.clientX);
      drag(
        e,
        (m) => {
          const at = keyAt(m.clientX);
          let keys: [number, number];
          if (mode === "low") keys = [Math.max(0, Math.min(high, at)), high];
          else if (mode === "high")
            keys = [low, Math.min(127, Math.max(low, at - 1))];
          else {
            const by = Math.max(-low, Math.min(127 - high, at - start));
            keys = [low + by, high + by];
          }
          edit("Zone keys", id, { keys }, `zone:${o.stackName}:${id}:keys`);
        },
        () => store.seal(),
      );
    });
    lane.addEventListener("pointerdown", () => o.select(id));

    // Knobs: level and pan (automatable), transpose and velocity range
    const at = `${o.trackId}.${id}`;
    const cells: Cell[] = [
      knobCell(store, {
        label: "Level",
        range: { scale: faderGain, default: 1, format: formatDb },
        read: (s) => zoneOf(s, id)?.gain ?? 1,
        write: (s, v) =>
          setZone(s, o.stackName, id, { gain: Math.round(v * 10000) / 10000 }),
        undo: "Zone level",
        param: `${at}.gain`,
      }),
      knobCell(store, {
        label: "Pan",
        range: {
          scale: linear(-1, 1),
          default: 0,
          format: formatPan,
          bipolar: true,
        },
        read: (s) => zoneOf(s, id)?.pan ?? 0,
        write: (s, v) =>
          setZone(s, o.stackName, id, { pan: Math.round(v * 100) / 100 }),
        undo: "Zone pan",
        param: `${at}.pan`,
      }),
      knobCell(store, {
        label: "Transpose",
        range: {
          scale: linear(-24, 24),
          default: 0,
          step: 1,
          format: (v) => signed(v, 0, " st"),
          bipolar: true,
        },
        read: (s) => zoneOf(s, id)?.transpose ?? 0,
        write: (s, v) => setZone(s, o.stackName, id, { transpose: v }),
        undo: "Zone transpose",
        title: "Semitones: the zone plays its notes this much higher or lower",
      }),
      knobCell(store, {
        label: "Vel from",
        range: {
          scale: linear(0, 127),
          default: 0,
          step: 1,
          format: (v) => String(v),
        },
        read: (s) => zoneOf(s, id)?.velocity?.[0] ?? 0,
        write: (s, v) => {
          const [, hard] = zoneOf(s, id)?.velocity ?? [0, 127];
          return setZone(s, o.stackName, id, {
            velocity: [Math.min(v, hard), hard],
          });
        },
        undo: "Zone velocity",
        title: "The softest note this zone plays",
      }),
      knobCell(store, {
        label: "Vel to",
        range: {
          scale: linear(0, 127),
          default: 127,
          step: 1,
          format: (v) => String(v),
        },
        read: (s) => zoneOf(s, id)?.velocity?.[1] ?? 127,
        write: (s, v) => {
          const [soft] = zoneOf(s, id)?.velocity ?? [0, 127];
          return setZone(s, o.stackName, id, {
            velocity: [soft, Math.max(v, soft)],
          });
        },
        undo: "Zone velocity",
        title: "The hardest note this zone plays",
      }),
    ];

    const row = el(
      "div",
      { class: "zone-row", on: { pointerdown: () => o.select(id) } },
      el("div", { class: "zone-name" }, select, mute, remove),
      lane,
      el("div", { class: "zone-knobs" }, ...cells.map((c) => c.element)),
    );

    updates.push((s) => {
      const z = zoneOf(s, id);
      if (!z) return;
      const [low, high] = z.keys ?? [0, 127];
      bar.style.left = `${(low / KEYS) * 100}%`;
      bar.style.width = `${((high - low + 1) / KEYS) * 100}%`;
      const [soft, hard] = z.velocity ?? [0, 127];
      const velocity = soft > 0 || hard < 127 ? ` · vel ${soft}–${hard}` : "";
      const transpose = z.transpose
        ? ` · ${signed(z.transpose, 0, " st")}`
        : "";
      (bar.firstChild as HTMLElement).textContent =
        `${keyName(low)}–${keyName(high)}${velocity}${transpose}`;
      bar.title = `${z.patch}: keys ${keyName(low)} to ${keyName(high)}${velocity}${transpose}`;
      row.classList.toggle("selected", id === o.selected);
      row.classList.toggle("muted", !!z.mute);
      mute.classList.toggle("on", !!z.mute);
      remove.disabled = (stackOf(s)?.zones.length ?? 0) <= 1;
      remove.title = remove.disabled
        ? "A stack keeps at least one zone"
        : "Remove this zone";
      const others = patchUsers(s, z.patch).filter((t) => t.id !== o.trackId);
      select.title = others.length
        ? `The patch this zone plays (also played by ${others.map((t) => t.name).join(", ")})`
        : "The patch this zone plays";
      for (const c of cells) c.update(s);
    });
    return row;
  }

  const element = el(
    "div",
    { class: "stack-rack" },
    head,
    el(
      "div",
      { class: "zone-rows" },
      el(
        "div",
        { class: "zone-row ruler-row" },
        el("div", { class: "zone-name" }),
        ruler,
        el("div", { class: "zone-knobs" }),
      ),
      ...rows,
    ),
  );

  const update = (song: Song) => {
    for (const u of updates) u(song);
  };
  update(store.song);
  return {
    element,
    update(song) {
      update(song);
    },
  };
}
