import { barBeatAt, barToTick, SongPlayer, type Song } from '../src/index';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const songUrls = import.meta.glob('../../../songs/*.song.json', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

let ctx: AudioContext | null = null;
let player: SongPlayer | null = null;
let song: Song | null = null;
let keyTrack: string | null = null;
let octave = 0;

const select = $<HTMLSelectElement>('songs');
for (const [path, url] of Object.entries(songUrls)) {
  const option = document.createElement('option');
  option.value = url;
  option.textContent = path.split('/').pop()!.replace('.song.json', '');
  select.append(option);
}

function audio(): SongPlayer {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    player = new SongPlayer(ctx);
    player.onEnd = () => ($<HTMLButtonElement>('play').textContent = 'Play');
  }
  return player!;
}

async function load(data: unknown) {
  $('error').textContent = '';
  try {
    audio().load(data);
    song = player!.song;
    keyTrack = song!.tracks[0]?.id ?? null;
    showTracks();
  } catch (e) {
    $('error').textContent = (e as Error).message;
  }
}

function showTracks() {
  const body = $('tracks');
  body.innerHTML = '';
  for (const t of song!.tracks) {
    const row = document.createElement('tr');
    row.innerHTML = `<td>${t.name}</td><td>${t.patch}</td><td>${t.layer ?? ''}</td>
      <td><input type="checkbox" data-mute="${t.id}" ${t.mute ? 'checked' : ''}></td>
      <td><input type="radio" name="keys" data-keys="${t.id}" ${t.id === keyTrack ? 'checked' : ''}></td>`;
    body.append(row);
  }
  body.querySelectorAll<HTMLInputElement>('[data-mute]').forEach(box => (box.onchange = () => player!.setMute(box.dataset.mute!, box.checked)));
  body.querySelectorAll<HTMLInputElement>('[data-keys]').forEach(radio => (radio.onchange = () => (keyTrack = radio.dataset.keys!)));

  const layers = [...new Set(song!.tracks.map(t => t.layer).filter(Boolean))] as string[];
  $('layers').innerHTML = '';
  for (const layer of layers) {
    const label = document.createElement('label');
    label.style.display = 'block';
    label.innerHTML = `<input type="range" min="0" max="1" step="0.01" value="1" style="width:240px;vertical-align:middle"> ${layer}`;
    label.querySelector('input')!.oninput = e => player!.setLayer(layer, Number((e.target as HTMLInputElement).value), { fade: 0.5 });
    $('layers').append(label);
  }
}

function applyLoop() {
  if (!song || !player) return;
  const on = $<HTMLInputElement>('loop').checked;
  const from = barToTick(Number($<HTMLInputElement>('loopFrom').value) - 1, song.ppq, song.meter);
  const to = barToTick(Number($<HTMLInputElement>('loopTo').value) - 1, song.ppq, song.meter);
  player.setLoop(on && to > from ? [from, to] : null);
}

select.onchange = async () => load(await (await fetch(select.value)).json());
$<HTMLInputElement>('file').onchange = async e => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) await load(JSON.parse(await file.text()));
};
$('play').onclick = () => {
  if (!song) return;
  applyLoop();
  audio().play({ from: player!.playing ? player!.position : 0 });
  $('play').textContent = 'Restart';
};
$('stop').onclick = () => {
  player?.stop();
  $('play').textContent = 'Play';
};
for (const id of ['loop', 'loopFrom', 'loopTo']) $(id).onchange = applyLoop;

function frame() {
  if (song && player) {
    const tick = player.position;
    const { bar, beat } = barBeatAt(tick, song.ppq, song.meter);
    const end = song.end ?? 1;
    $('position').textContent = player.playing
      ? `bar ${bar + 1} beat ${beat + 1} · ${(player.ctx.currentTime).toFixed(1)} s · ${(player.ctx.outputLatency * 1000 || player.ctx.baseLatency * 1000).toFixed(0)} ms latency`
      : '';
    $<HTMLProgressElement>('progress').value = tick / end;
  }
  requestAnimationFrame(frame);
}
frame();

// The computer keyboard plays the chosen track
const KEYS: Record<string, number> = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
const down = new Set<string>();
window.addEventListener('keydown', e => {
  if (e.repeat || !keyTrack || (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'number') return;
  const k = e.key.toLowerCase();
  if (k === 'z') octave--;
  if (k === 'x') octave++;
  if (k in KEYS && !down.has(k)) {
    down.add(k);
    audio().noteOn(keyTrack, 60 + KEYS[k] + octave * 12, 100);
  }
});
window.addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  if (k in KEYS && down.delete(k) && keyTrack) player?.noteOff(keyTrack, 60 + KEYS[k] + octave * 12);
});

if (select.options.length) {
  select.value = [...select.options].find(o => o.textContent?.startsWith('brandenburg-6'))?.value ?? select.options[0].value;
  void select.onchange?.(new Event('change'));
}
