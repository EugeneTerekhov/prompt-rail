import type { Context } from "@opencode/plugin/gui"
import { domNavigator } from "./dom"
import { noopNavigator } from "./noop"
import { publicNavigator } from "./public"
import type { Navigator } from "./types"

export type { Navigator, NavigatorContext } from "./types"
export { probeTimeline, type DomProbe } from "./dom"

/**
 * Feature detection, in order of preference: a public API from OpenCode,
 * the DOM of the timeline, and a no-op that keeps the wheel usable
 * (it can still list, search, preview and quote requests).
 */
export function createNavigator(ctx: Context): Navigator {
  return publicNavigator(ctx) ?? domNavigator() ?? noopNavigator()
}
