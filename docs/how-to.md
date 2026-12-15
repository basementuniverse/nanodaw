# How to build, run and release

Step-by-step instructions for the everyday jobs: running the DAW, testing,
putting songs into a game, and publishing the runtime. Every command runs
from the repository root (`nanodaw/`) unless a step says otherwise.

- [Setting up](#setting-up)
- [Running the DAW](#running-the-daw)
- [Checking your work](#checking-your-work)
- [Building](#building)
- [Songs from the command line](#songs-from-the-command-line)
- [Putting songs into a game](#putting-songs-into-a-game)
- [Using the runtime in a new game](#using-the-runtime-in-a-new-game)
- [Publishing the runtime to npm](#publishing-the-runtime-to-npm)
- [Hosting the DAW](#hosting-the-daw)
- [Putting the repository on GitHub](#putting-the-repository-on-github)
- [Troubleshooting](#troubleshooting)

## Setting up

You need:

- **Node 24** and **npm 11** (or newer);
- **Google Chrome**, for the DAW and for the tests and renders that run
  in a real browser.

Install the dependencies once, and again whenever `package.json` changes:

```bash
npm install
```

This installs all three packages (npm workspaces) and links them to each
other, so the DAW uses the runtime's source directly.

## Running the DAW

```bash
npm run daw
```

Open <http://localhost:5181>. Edits to the DAW or the runtime reload the
page, and the DAW keeps your song between reloads.

- **MIDI keyboards** need Chrome's permission, the first time you click
  **MIDI** in the DAW.
- **Latency:** play live through wired headphones or the laptop's
  speakers. Bluetooth headphones add well over 100 ms.
- **Demo songs:** the Song menu's Demo list comes from the repository's
  `songs/` folder.

There's also a bare runtime playground, without the DAW, at
<http://localhost:5180>:

```bash
npm run playground
```

Stop either one with **Ctrl+C**.

## Checking your work

Run all of these before committing anything you'd release.

1. Type-check all three packages:

   ```bash
   npm run typecheck
   ```

2. Run the tests. Logic tests run in Node; anything that makes sound runs
   in headless Chrome (`*.browser.test.ts`):

   ```bash
   npm test
   ```

   While you're working, `npm run test:watch` reruns the tests on every
   save. To run one file:

   ```bash
   npx vitest run packages/song-runtime/test/time.test.ts
   ```

3. Build, which also catches problems the type check doesn't:

   ```bash
   npm run build
   ```

## Building

```bash
npm run build
```

This builds the runtime, then the DAW.

- **The runtime** goes to `packages/song-runtime/dist/`: an ES module
  (`song-runtime.js`), a CommonJS build (`song-runtime.cjs`), source maps,
  and typings for both (`types/` and `types-cjs/`).
- **The DAW** goes to `packages/daw/dist/`: a static site.

To build only the runtime:

```bash
npm run build -w @basementuniverse/song-runtime
```

Games installed from the local folder (see below) use the runtime's
`dist/`, so **rebuild the runtime after changing it**, or the game keeps
playing the old one.

## Songs from the command line

**Render a song to WAV**, in headless Chrome, so the file is exactly what
Chrome plays. It goes to `out/` unless you pass `--out`:

```bash
npm run render -- songs/minuet-in-g.song.json
```

Options: `--out out/x.wav`, `--from` and `--to` (in ticks), `--tail 4`
(seconds), `--rate 48000`, `--bits 16` or `24`.

**Export songs for a game:** compact files without the DAW's own state or
unused patches. Each keeps its file name, and the command prints each
file's size, raw and gzipped:

```bash
npm run export -- songs/*.song.json --out ../portal-game/web/music
```

**Convert the Portal game's old scores** (in
`../portal-game/resources/audio/scores`) back into song files in `songs/`.
You'd only need this if the arrangements in
`packages/song-tools/fixtures` change:

```bash
npm run convert
```

## Putting songs into a game

Using the Portal game as the example.

1. Open the song in the DAW and check it plays as it should.
2. If the game should react to it, check the song has what the game
   expects:
   - each track's **layer** (the tag under the track's name), such as
     `melody`, `counter`, `harmony`, `bass` and `pad`. Use the **Layers**
     button to hear the game's fades;
   - any **markers** the game jumps to, named exactly as the game's code
     names them.
3. Choose **Song → Export for the game…** and save into the game's music
   folder (`portal-game/web/music/`). Chrome remembers this folder
   separately from where you save songs. The file name is the song's
   title, lower-case with dashes, ending in `.song.json`.
4. If it's a new piece, add its file name, without `.song.json`, to
   `PLAYLIST` in `portal-game/web/src/audio/Music.ts`.
5. Build and run the game:

   ```bash
   cd ../portal-game/web
   ```

   ```bash
   npm run build
   ```

   ```bash
   npm start
   ```

   `npm start` opens the game at <http://localhost:8080>. The Sound
   panel shows what's playing.
6. Commit the new or changed `.song.json` files in the game's
   repository. Also keep the DAW's own song file (the one you edit), for
   example in nanodaw's `songs/` folder: the exported file doesn't
   contain the DAW's view state.

The game's service worker fetches from the network first, so players get
the new songs on their next visit without any cache changes.

## Using the runtime in a new game

1. Install the runtime, in the game's folder.
   - **Before it's published**, from this repository (a link to the
     folder; this only works on this machine):

     ```bash
     npm install ../nanodaw/packages/song-runtime
     ```

     Adjust the path to where nanodaw is relative to the game. Build the
     runtime first (`npm run build` in nanodaw).
   - **Once it's published:**

     ```bash
     npm install @basementuniverse/song-runtime
     ```

2. Play a song. The README's "Using the runtime in a game" section has
   the full API; the short version:

   ```ts
   import { SongPlayer } from '@basementuniverse/song-runtime';

   const ctx = new AudioContext();
   const player = new SongPlayer(ctx, { destination: ctx.destination });
   player.load(await (await fetch('music/theme.song.json')).json());

   // Browsers only start audio after a click or key press
   addEventListener('pointerdown', () => { ctx.resume(); player.play(); }, { once: true });

   player.setLayer('melody', 0, { fade: 2 });   // reactive music
   player.jump('Chorus');                        // on the next bar line
   ```

3. Copy exported songs into the game's static files (step 3 of the
   previous section).

The runtime works with ES modules and CommonJS, and with TypeScript 4.9
or newer.

## Publishing the runtime to npm

Only `@basementuniverse/song-runtime` is published. The DAW and
song-tools are marked private, so npm refuses to publish them by
accident.

### Before the first release

These only need doing once.

1. **Check the package's README** (`packages/song-runtime/README.md`).
   It's what npm shows on the package's page; the repository root's
   README isn't included. Keep it in step with the API when that changes.
2. **Sign in to npm**, as the account that owns the `@basementuniverse`
   scope:

   ```bash
   npm login
   ```

   Check with:

   ```bash
   npm whoami
   ```

### Each release

1. **Start from a clean, committed tree** on `main`:

   ```bash
   git status
   ```

2. **Check everything** ([Checking your work](#checking-your-work)):

   ```bash
   npm run typecheck && npm test && npm run build
   ```

3. **Choose the new version.** While the version starts with `0.`, use a
   minor bump (`0.1.0` → `0.2.0`) for anything that changes the API or
   the song format, and a patch bump (`0.1.0` → `0.1.1`) for fixes.

4. **Point the DAW at the new version first.** The DAW depends on the
   runtime as `^0.1.0`, which doesn't match `0.2.0`. If you bump the
   runtime first, npm looks for a `0.1.x` on the registry and fails. For
   a minor bump to `0.2.0`:

   ```bash
   npm pkg set "dependencies.@basementuniverse/song-runtime=^0.2.0" -w @basementuniverse/mini-daw
   ```

   For a patch bump you can skip this step: `^0.1.0` already matches
   `0.1.1`.

5. **Bump the runtime's version.** This updates its `package.json` and
   the lock file; in a workspace it doesn't commit or tag anything:

   ```bash
   npm version minor -w @basementuniverse/song-runtime
   ```

   Use `patch` instead of `minor` for a fix.

6. **Rebuild**, so `dist/` is the new version:

   ```bash
   npm run build -w @basementuniverse/song-runtime
   ```

7. **Look at what will be published.** Expect about 70 files, all under
   `dist/` apart from `package.json`, `README.md` and `LICENSE`; about
   180 kB packed, most of it source maps:

   ```bash
   npm pack --dry-run -w @basementuniverse/song-runtime
   ```

8. **Publish.** `--access public` is needed because scoped packages are
   private by default; it does no harm on later releases. If your npm
   account uses two-factor authentication, npm asks for a code:

   ```bash
   npm publish -w @basementuniverse/song-runtime --access public
   ```

9. **Commit and tag the release:**

   ```bash
   git commit -am "song-runtime 0.2.0"
   ```

   ```bash
   git tag song-runtime-v0.2.0
   ```

   If the repository is on GitHub, push both:

   ```bash
   git push && git push --tags
   ```

10. **Check it installed properly**, from a scratch folder:

    ```bash
    cd "$(mktemp -d)" && npm init -y && npm install @basementuniverse/song-runtime && node -e "import('@basementuniverse/song-runtime').then(m => console.log(Object.keys(m).length, 'exports'))"
    ```

### Switching a game to the published runtime

In the game's folder (`portal-game/web`):

```bash
npm install @basementuniverse/song-runtime@^0.2.0
```

This replaces the `file:` link in its `package.json`. Then build and test
the game as usual (`npm run build`, `npm test`), and commit
`package.json` and `package-lock.json`.

### If something goes wrong

- **Published a broken version:** publish a fixed patch version, then
  mark the broken one as deprecated so npm warns anyone who installs it.
  npm only lets you unpublish within 72 hours, and a version number can
  never be reused, so a new version is usually simpler:

  ```bash
  npm deprecate @basementuniverse/song-runtime@0.2.0 "Broken; use 0.2.1"
  ```

- **`npm publish` says 403 or 404:** you're not signed in as the scope's
  owner (`npm whoami`), or the version already exists.

## Hosting the DAW

The DAW is a static site, so any static host works: GitHub Pages,
Netlify, Cloudflare Pages, or your own server. It needs **HTTPS** for
MIDI keyboards and Chrome's save picker (localhost is exempt).

1. Build it. If it will live in a sub-folder (for example
   `https://example.com/nanodaw/`), pass that folder as the base:

   ```bash
   npm run build -w @basementuniverse/nanodaw -- --base=/nanodaw/
   ```

   At the root of a domain, leave out `-- --base=...`.
2. Try the build locally:

   ```bash
   npm run preview -w @basementuniverse/nanodaw
   ```

3. Upload everything in `packages/nanodaw/dist/`.

The build includes the demo songs from `songs/`, about 550 kB of JSON
(80 kB gzipped). Songs people make are kept in their own browser.

## Putting the repository on GitHub

The nanodaw repository has no remote yet. To create one (with the GitHub
CLI, signed in as the account that should own it):

```bash
gh repo create basementuniverse/nanodaw --private --source . --push
```

Use `--public` instead of `--private` to make it public. Afterwards,
consider adding `repository`, `homepage` and `bugs` fields to
`packages/song-runtime/package.json`, so the npm page links back to it.

## Troubleshooting

- **Browser tests fail to start:** they use the installed Google Chrome
  (`channel: 'chrome'` in `vitest.config.ts`). Check that it's
  installed:

  ```bash
  google-chrome --version
  ```

- **A game doesn't see a runtime change:** a `file:` install uses the
  runtime's `dist/`. Rebuild it:

  ```bash
  npm run build -w @basementuniverse/song-runtime
  ```

- **A game's TypeScript can't find the runtime's types:** rebuild the
  runtime. The build's last step (`scripts/finish-types.mjs`) writes the
  typings that Node-style module resolution needs, and the CommonJS copy.
- **The DAW opens on an old song or a broken state:** the DAW keeps your
  work in the browser. Use **Song → New song** for a fresh one. To clear
  everything, open Chrome's DevTools on the DAW's page, go to
  **Application → Storage**, and click **Clear site data**. That deletes
  any songs you haven't saved to a file.
- **No sound:** browsers only start audio after a click or key press; in
  the DAW, click anywhere first. Check the output device, too.
- **Playing live feels slow:** usually Bluetooth headphones. See the
  measurements in [future-ideas.md](future-ideas.md#engine-and-performance).
