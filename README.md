# Prompt rail

A GUI plugin for OpenCode Desktop that shows the user requests of the current
session as a rail of thin dashes on the right edge, with a compact, scrollable
wheel for the full list: the current request is highlighted, a hover shows a
preview, and a request can be jumped to or quoted into the prompt.

> The GUI plugin API of OpenCode Desktop is experimental and may change between
> releases.

## Status

First slice implemented:

- plugin declarations with a persisted `prefs` store (`limit`, `followViewport`, `previewDelay`);
- `Prompt rail` command (slash command `/rail`) that opens the wheel as a
  dialog;
- a request rail of thin dashes on the right edge of the session, following
  the timeline: the current request is highlighted, hovering a dash previews
  it, clicking one reveals it;
- request list built from `session.server.data.session.message.list()`, with
  search, date separators, keyboard navigation, hover preview and a
  `current / total` counter;
- `Enter` jumps to the selected request, `Ctrl+Enter` (or the Quote button)
  attaches it as a quote to the composer;
- navigation through feature detection: a future public API first, then a
  best-effort DOM adapter, then a no-op;
- `Inspect prompt rail timeline` diagnostics command that reports what the DOM
  adapter can see.

## Install

Download `opencode-prompt-rail-<version>.zip` from the
[releases](https://github.com/EugeneTerekhov/prompt-rail/releases) page and
extract it anywhere. The archive contains one folder,
`opencode-prompt-rail/`, with `package.json` and the built
`dist/gui-experimental.cjs`.

Then add that folder to the **global** OpenCode config
(`~/.config/opencode/opencode.json` or `.jsonc`) so OpenCode Desktop loads its
GUI part:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/path/to/opencode-prompt-rail"],
}
```

To build from source instead, run `npm install --legacy-peer-deps` and
`npm run build`, then point the config at the repository root.

For development, keep `npm run watch` running: every rebuild reloads the GUI in
every window and in the main process.

## Usage

- Command palette: **Prompt rail**.
- Slash command: `/rail`.
- The rail's window of 15 dashes scrolls with the mouse wheel; it also follows
  the request in view, and both move with a short slide.
- In the wheel's modal window (the keys act there, not in the rail on the
  session): `↑`/`↓` navigate, `PgUp`/`PgDn`, `Home`/`End`, `Enter` jumps,
  `Ctrl+Enter` quotes, `Esc` closes.

## Build and release

```sh
npm run artifact
```

builds the GUI bundle and writes `artifacts/opencode-prompt-rail-<version>.zip`
plus its `.sha256` checksum. The archive contains `package.json`,
`dist/gui-experimental.cjs` and `README.md` under a single
`opencode-prompt-rail/` folder, which is exactly the directory the config
points at. `scripts/artifact.mjs` is a dependency-free ZIP writer with sorted
entries and fixed timestamps, so the same sources and Node version produce the
same archive and checksum.

GitHub Actions:

- `.github/workflows/ci.yml` runs the type check and the artifact build on
  every push to `main` and every pull request, and keeps the archive as a
  workflow artifact for 14 days;
- `.github/workflows/release.yml` runs on a `v*` or `[0-9]*` tag, checks that
  the tag (with or without the `v` prefix) matches the `version` in
  `package.json`, builds the artifact and publishes a GitHub Release with the
  zip and its checksum. Tags with a hyphen (`v0.2.0-beta.1`,
  `0.2.0-beta.1`) become prereleases. The workflow can also be started
  manually for an existing tag: choose the `main` branch as the workflow
  source and pass the tag name.

To release, bump `version`, commit, then tag and push:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The `v` prefix is a convention, not a requirement: `git tag 0.1.0` works too.
The tag must already exist on `origin` before a manual release run.

## Architecture

```text
src/
├─ gui.tsx                 session/window entry: Plugin.define + Style + commands
└─ gui/
   ├─ definition.ts        declarations shared by setups (stores, i18n)
   ├─ commands.tsx         palette/keybind/slash commands and diagnostics
   ├─ rail/Rail.tsx        the dashes on the right edge of the session
   ├─ jump.ts              moves the app's cursor to a request via its commands
   ├─ requests/model.ts    RequestEntry, extraction, nearest request, filter
   ├─ wheel/Wheel.tsx      the wheel: list, search, preview, actions
   ├─ navigation/
   │  ├─ types.ts          Navigator interface
   │  ├─ index.ts          feature detection: public -> DOM -> no-op
   │  ├─ public.ts         adapter for a future public navigation API
   │  ├─ dom.ts            best-effort timeline discovery, anchor and reveal
   │  └─ noop.ts           safe fallback
   ├─ i18n/                en/ru copy
   └─ styles.css
```

The unstable part is isolated in `navigation/dom.ts`: the timeline is found by
`data-slot="session-timeline-scroll"`, its real scroller by
`.scroll-view__viewport`, and message rows by
`[data-timeline-row][data-message-id]`. The navigator keeps a follow state
like the app: the newest request is current while the viewport is at the end
(and right after a send, before the new row is measured), and the row crossing
the app's 100px "prompt in view" line is current once the reader scrolls up.
Anchors are resolved through the full message list, so a row that is an
assistant step still maps to the request that owns it.

The rail shows exactly 15 dashes (fewer in a short session). The dashes sit on
a track that slides under the window, so a wheel scroll and a change of the
current request animate instead of swapping the list. The window keeps the
current dash five lines away from either edge, so walking the timeline slides
the rail along well before the highlight reaches a border; the rail therefore
never grows with the session. A preview waits for the configured delay, and is
suppressed for a moment after a wheel event so scrolling cannot flick one on.
Older requests appear as the timeline pages history in; nothing is fetched
ahead of it.

Desktop runs its router in memory: `window.location` stays at `index.html`, so
a `#message-<id>` URL cannot reach the app (and writing one breaks route
matching). Jumping therefore uses the app's own vertical navigation commands,
`message.previous` and `message.next`, called through the public
`ctx.commands.run`. They move the cursor exactly like the app's shortcuts,
including history loading and mounting virtualized rows. The base is the prompt
the app's own shortcut would step from (the prompt in view), so a jump runs as
many commands as the distance to the target; the target row is then aligned and
flashed. The ids are the app's, so a build without them is detected by the view
not moving, and a plain scroll of a mounted row is the fallback.

When the DOM does not match, the plugin keeps working without viewport
synchronization; listing, search, preview and quoting still work.

## Limitations

- There is no public timeline-navigation API in `@opencode/plugin` 2.5.x:
  current-request tracking reads the DOM, and jumping runs the app's own
  `message.previous` / `message.next` commands. Message element attributes and
  these command ids must be confirmed in a real desktop build with the
  diagnostics command.
- The app's own command ids are not a stable API; the plugin never guesses them.
- The wheel opens in the host's dialog layer, so it covers the timeline while
  it is open. The plugin API has no anchored popover, and `Ui.Menu` rows cannot
  hold the search field and the preview pane this list is built from.
