import type { SetupContext } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import type { Navigator } from "./navigation"
import type { RequestEntry } from "./requests/model"

/**
 * The app's own vertical message navigation. These ids belong to the app, not
 * to a plugin API, so they are probed by their effect, not by `run`'s return
 * value: the host reports an app command whose handler returns nothing as
 * false, even when the command ran.
 */
const NEXT = "message.next"
const PREVIOUS = "message.previous"

/** How far a plugin may step in one go; a guard against a wrong index. */
const MAX_STEPS = 200

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Moves the app's own timeline cursor to a request.
 *
 * Desktop runs its router in memory, so the browser URL is `index.html` and a
 * `#message-<id>` deep link cannot reach it (writing one breaks route
 * matching). The public path is the command API: `message.previous` /
 * `message.next` move the cursor exactly as the app's shortcuts do, and they
 * load history and mount virtualized rows on the way. They step one request at
 * a time, so a jump is that many commands; the final reveal aligns the row and
 * flashes it once it is mounted.
 */
export function jumpToRequest(
  ctx: SetupContext<typeof definition>,
  navigator: Navigator,
  requests: readonly RequestEntry[],
  targetIndex: number,
  currentIndex: number,
): boolean {
  const entry = requests[targetIndex]
  if (!entry) return false

  const base = clamp(currentIndex, 0, requests.length - 1)

  if (targetIndex === base) {
    // Already where the app's navigation starts from. A followed end pins the
    // view there, so a plain scroll would only fight it.
    return navigator.atEnd() ? true : navigator.reveal(entry.messageID)
  }

  if (navigator.kind !== "dom") return navigator.reveal(entry.messageID)

  const delta = targetIndex - base
  const command = delta > 0 ? NEXT : PREVIOUS

  for (let step = 0; step < Math.min(Math.abs(delta), MAX_STEPS); step++) {
    ctx.commands.run(command)
  }

  // The app's cursor reveals the target itself, including rows it has to load
  // or mount. If two frames later the view still is not there (an app build
  // without these commands), scroll a mounted row as the fallback.
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (navigator.anchor() !== entry.messageID) navigator.reveal(entry.messageID)
      }),
    )
  }

  return true
}
