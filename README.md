# Prompt rail

A GUI plugin for OpenCode Desktop that shows the user requests of the current
session as a rail of thin dashes on the right edge, with a compact wheel for
the full list: the current request is highlighted, a hover shows a preview,
and a request can be jumped to or quoted into the prompt.

> The GUI plugin API of OpenCode Desktop is experimental and may change between
> releases. This plugin targets the Psychoscript plugin format (contract 1.22)
> introduced in OpenCode Desktop 2.6.

## Features

- Psychoscript manifest (`plugin.toml`), `init.js` entry and persisted `prefs`
  store (`limit`, `followViewport`, `previewDelay`);
- **Prompt rail** command (slash command `/rail`) that opens the wheel as a
  dialog;
- a rail of thin dashes on the right edge of the session, following the
  timeline anchor: the current request is highlighted, hovering a dash shows a
  preview, clicking one jumps to it; the rail sits in the `window.overlay` slot
  and hides itself on narrow windows, while a side region is open, or when the
  session has no requests yet;
- request list preloaded from the server's complete user-message history
  (`GET /api/session/:id/message?type=user`) page by page, so older prompts
  above the loaded timeline page are in the rail and wheel immediately, with
  the loaded `Timeline.Turns()` used as the instant fallback while history
  loads; includes search, date separators, attachment labels (files, agents,
  skills), keyboard navigation, hover preview and a `current / total` counter;
- `Enter` jumps to the selected request, `Ctrl+Enter` (or the Quote button)
  attaches it as a quote to the composer;
- `Inspect prompt rail timeline` diagnostics command that reports the routed
  session, timeline turns, active anchor, preload cache, layout state and
  preferences;
- English and Russian locales in `locales/*.json`.

## Install

Download `opencode-prompt-rail-<version>.zip` from the
[releases](https://github.com/EugeneTerekhov/prompt-rail/releases) page. The
archive contains one folder, `opencode-prompt-rail/`, with `plugin.toml`,
`init.js`, `lib/`, `locales/`, `package.json` and `README.md`.

Extract it into your global OpenCode plugins directory
(`~/.config/opencode/plugins/opencode-prompt-rail/`) or anywhere and add that
folder to the **global** OpenCode config (`~/.config/opencode/opencode.json` or
`.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/path/to/opencode-prompt-rail"]
}
```

The folder's `package.json` maps `./gui-experimental` to `./plugin.toml`, which
is how OpenCode Desktop resolves the Psychoscript entry.

To run from source instead, run `npm install`, then point the config at this
repository. The plugin needs no build step: OpenCode loads the JavaScript
modules in the folder directly. For editor IntelliSense and TOML validation,
`tsconfig.json` extends the declarations shipped with `@opencode/plugin`, and
`npm run typecheck` checks the plugin files.

## Usage

- Command palette: **Prompt rail**.
- Slash command: `/rail`.
- The rail shows a window of up to 15 dashes and slides along the session as
  the current request moves, keeping the highlight away from the edges.
- In the wheel's modal window: `↑`/`↓` navigate, `PgUp`/`PgDn`, `Home`/`End`
  move by pages or to the ends, `Enter` jumps, `Ctrl+Enter` quotes, `Esc`
  closes. Typing in the search field filters by request text; the list keeps a
  window of rows around the selection.

## Build and release

```sh
npm run artifact
```

packs the plugin folder and writes
`artifacts/opencode-prompt-rail-<version>.zip` plus its `.sha256` checksum. The
archive contains `package.json`, `plugin.toml`, `init.js`, `lib/**/*.js`,
`locales/*.json`, `README.md` and (when present) `LICENSE` under a single
`opencode-prompt-rail/` folder, which is exactly the directory the config
points at. `scripts/artifact.mjs` is a dependency-free ZIP writer with sorted
entries and fixed timestamps, so the same sources and Node version produce the
same archive and checksum.

To release, bump `version`, commit, then tag and push:

```sh
git tag v0.2.0
git push origin v0.2.0
```

The `v` prefix is a convention, not a requirement: `git tag 0.2.0` works too.
The tag must already exist on `origin` before publishing.

## Architecture

```text
plugin.toml              manifest: id, contract 1.22, entry init.js, prefs store
init.js                  window half: services, state, slot, dialog, commands
lib/
  model.js               RequestEntry, turn extraction, nearest request, filter
  view.js                `ui.*` builders for the rail and the wheel
locales/
  en.json                English copy
  ru.json                Russian copy
```

The plugin depends only on documented public services of the Psychoscript
contract: `Sessions` (`Routed`, `RoutedChanged`), `Timeline` (`Turns`,
`ActiveMessage`, `ActiveMessageChanged`, `ScrollToMessage`), `Server`
(`IsLive`, `EncodeUri`, `RequestAsync`, `Connected`), `Composer` (`Quotable`,
`AttachQuote`, `Submitted`), `Layout` (`Narrow`, `RegionOpen`), `I18n`,
`Dialog`, `Store` and `Toast`. There is no DOM access, no Solid runtime and no
build step.

On a session route change (and when the window starts with a session already
routed) the plugin reads all of that session's user messages with
`Server.RequestAsync("GET", "/api/session/:id/message?type=user&order=desc&limit=200")`,
following `cursor.next` through older pages (up to 50 pages, 10,000 requests),
and caches them. Pages are reversed into chronological order so every entry
keeps its stable 1-based position; the first page is shown right away while
older pages finish. `Timeline.Turns(sessionId)` supplies the `role: "user"`
turns that are already loaded so the rail has content before the HTTP read
lands, and new local prompts are merged at the end immediately. A prompt send
(`Composer.Submitted`), a timeline change that adds or drops a local prompt, or
a server reconnect refreshes the cache; a failed read retries up to three times
and keeps the local fallback. On the first page the read asks for `order=desc`;
later pages pass only the cursor because the server rejects a cursor combined
with `order` (the cursor already stores the direction). The current request is
the nearest user request at or before `Timeline.ActiveMessage()` (an assistant
anchor maps back through the loaded turns to the request that owns it). While
the timeline stands at its end, a short newest turn can leave the top visible
anchor on an older request, so the rail keeps the newest request current and
detaches when the anchor moves upward; scrolling down to the newest request,
sending a prompt (`Composer.Submitted`) or clicking the newest tick reattaches.
An anchor the loaded turns do not contain (in a long session they fold many
assistant steps under one id, while the visible row may name any step) is
resolved through `GET /api/session/:id/message/:messageID`: its timestamp maps
to the latest request at or before it, cached by message id and asked for after
an 80 ms debounce, so the current request stays put until the answer lands.
At the very top the history notice row has no message id, so
`ActiveMessage()` is empty: an anchor that persists empty resolves to the first
request (the notice row), while a transient empty anchor during scrolling is
ignored instead of jumping to the newest or first one. Jumping calls
`Timeline.ScrollToMessage(sessionId, messageId, { highlight: true })`, which
scrolls the timeline, pages older history and pulses the target row. Quoting
attaches the request text through `Composer.AttachQuote()` with the same label
and source metadata as before.

The rail shows up to 15 dashes in a clipped window over a track holding every
request. The window follows the current request with an edge margin of five
dashes, so it never grows with the session; as the window start changes the
track slides 200 ms on `cubic-bezier(0.2, 0.8, 0.2, 1)`, retargeting from the
currently drawn position when interrupted, exactly as the previous DOM rail's
translated track did. Dash width and opacity transition in 120 ms, and the
rail's opacity rises from 0.7 to 1 while hovered. Gradient fades over the window
edges mark when more dashes lie above or below. Scrolling the wheel over the
dashes shifts the window by one to three dashes per event without moving the
timeline, like the previous rail; the manually chosen window stays until the
current request changes again, and a hover preview waits at least 320 ms after
the wheel. The animation is stepped by the plugin itself on the host frame
clock, so it does not depend on the host's native offset/layout springs; the
first draw, session changes and reduced motion place the rail at once. The
wheel dialog renders a window of
`prefs.limit` (3–50, default 8) rows centered on the selection, which keeps the
selected row visible during keyboard navigation without needing scroll
positions. Hover previews wait for `prefs.previewDelay` milliseconds.

## Limitations

- The full-history preload relies on the live server's message endpoint. On an
  offline fixture, or if the request fails repeatedly, the rail and wheel fall
  back to the user turns already loaded in `Timeline.Turns()`.
- History preloading is capped at 50 pages of 200 user messages (10,000
  requests); in an extraordinarily long session older prompts beyond that
  remain reachable from the wheel only after the timeline loads them.
- The rail is hidden when `Layout.Narrow()` is true, a side region is open
  (`Layout.RegionOpen(sessionId)`), or the window is not on a session route
  (`App.Route().kind`, so Settings and other pages do not show the overlay).
