import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { definition } from "../definition"
import { jumpToRequest } from "../jump"
import { createNavigator } from "../navigation"
import { nearestRequestIndex, sameRequests, toRequestEntries } from "../requests/model"
import { Wheel } from "../wheel/Wheel"

/** The most dashes the rail shows at once; the window scrolls with the current request. */
const MAX_TICKS = 20
/** A dash's hit area (10px) plus the gap between dashes; keep in sync with the CSS. */
const TICK_STEP = 12
const TICK_HEIGHT = 10
/** Never shrink the window below this, even in a short window. */
const MIN_TICKS = 5
/** The share of the window height the dash window may take. */
const RAIL_SHARE = 0.5

/**
 * A slim vertical rail of request dashes on the right edge of the session.
 * The dash of the request at the viewport is highlighted, hovering a dash
 * previews it, and clicking one reveals it in the timeline. Only a window of
 * dashes is visible; it scrolls as the current request moves, so the rail
 * stays the same size however long the session grows.
 */
export function RequestRail() {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const navigator = createNavigator(ctx)

  const session = () => ctx.sessions.current()
  const messages = () => {
    const current = session()
    return current ? current.server.data.session.message.list(current.id) : []
  }
  const requests = createMemo(() => toRequestEntries(messages()), undefined, { equals: sameRequests })

  const [currentID, setCurrentID] = createSignal<string | undefined>(navigator.current())
  const [hoveredID, setHoveredID] = createSignal<string | undefined>()
  const [windowHeight, setWindowHeight] = createSignal(
    typeof window === "undefined" ? 800 : window.innerHeight,
  )

  onMount(() => {
    const stop = navigator.subscribe(setCurrentID)
    const measure = () => setWindowHeight(window.innerHeight)
    window.addEventListener("resize", measure)
    onCleanup(() => {
      stop()
      window.removeEventListener("resize", measure)
    })
  })

  createEffect(() => {
    const current = session()
    if (!current) return
    navigator.configure({
      sessionID: current.id,
      messageIDs: messages().map((message) => message.id),
      requestIDs: requests().map((request) => request.messageID),
    })
  })

  const currentIndex = createMemo(() => {
    const list = requests()
    if (list.length === 0) return -1
    return Math.max(0, nearestRequestIndex(list, messages(), currentID()))
  })

  /** How many dashes fit: at most 20, fewer in a short window. */
  const windowSize = createMemo(() => {
    const total = requests().length
    const room = Math.max(
      MIN_TICKS,
      Math.min(MAX_TICKS, Math.floor((windowHeight() * RAIL_SHARE) / TICK_STEP)),
    )
    return Math.min(total, room)
  })

  const windowStart = createMemo(() => {
    const total = requests().length
    const count = windowSize()
    if (total <= count) return 0
    const half = Math.floor(count / 2)
    return Math.max(0, Math.min(total - count, currentIndex() - half))
  })

  const ticksHeight = createMemo(() => Math.max(0, windowSize() * TICK_STEP - (TICK_STEP - TICK_HEIGHT)))
  const tickShift = createMemo(() => -windowStart() * TICK_STEP)
  const moreAbove = createMemo(() => windowStart() > 0)
  const moreBelow = createMemo(() => windowStart() + windowSize() < requests().length)

  const hovered = () => requests().find((request) => request.messageID === hoveredID())

  const hidden = () => {
    const current = session()
    if (!current) return true
    if (ctx.layout.narrow()) return true
    return ctx.layout.side.opened(current)
  }

  const jump = (messageID: string) => {
    const list = requests()
    const target = list.findIndex((request) => request.messageID === messageID)
    if (target < 0) return

    const base = Math.max(0, nearestRequestIndex(list, messages(), navigator.anchor() ?? currentID()))
    if (!jumpToRequest(ctx, navigator, list, target, base)) {
      ctx.toast.show({ title: ctx.t("wheel.unavailable"), variant: "error" })
    }
  }

  const openWheel = () => {
    ctx.dialogs.open((dialog) => <Wheel onClose={dialog.close} />)
  }

  return (
    <Show when={!hidden() && requests().length > 0}>
      <div class="rw-rail" onMouseLeave={() => setHoveredID(undefined)}>
        <span class="rw-rail-count">
          {currentIndex() + 1}/{requests().length}
        </span>

        <div
          class="rw-rail-ticks"
          classList={{
            "rw-rail-ticks--above": moreAbove(),
            "rw-rail-ticks--below": moreBelow(),
          }}
          style={{ height: `${ticksHeight()}px` }}
        >
          <div class="rw-rail-ticks-track" style={{ transform: `translateY(${tickShift()}px)` }}>
            <For each={requests()}>
              {(entry, index) => (
                <button
                  type="button"
                  class="rw-tick"
                  classList={{
                    "rw-tick--current": index() === currentIndex(),
                    "rw-tick--hovered": entry.messageID === hoveredID(),
                  }}
                  aria-current={index() === currentIndex() ? "location" : undefined}
                  aria-label={ctx.t("rail.tick", {
                    index: entry.index,
                    total: requests().length,
                    title: entry.title,
                  })}
                  onMouseEnter={() => setHoveredID(entry.messageID)}
                  onFocus={() => setHoveredID(entry.messageID)}
                  onClick={() => jump(entry.messageID)}
                />
              )}
            </For>
          </div>
        </div>

        <ui.Tooltip value={ctx.t("rail.open")}>
          <ui.IconButton
            icon="outline-dots"
            label={ctx.t("rail.open")}
            variant="ghost-muted"
            size="small"
            onClick={openWheel}
          />
        </ui.Tooltip>

        <Show when={hovered()}>
          {(entry) => (
            <div class="rw-rail-preview">
              <div class="rw-rail-preview-head">
                <span>
                  {entry().index}/{requests().length}
                </span>
                <time>{new Date(entry().createdAt).toLocaleString(ctx.locale.locale())}</time>
              </div>
              <div class="rw-rail-preview-text">{entry().text || ctx.t("wheel.noText")}</div>
              <Show when={entry().attachments.length > 0}>
                <div class="rw-rail-preview-attachments">
                  <For each={entry().attachments}>{(name) => <span class="rw-attachment">{name}</span>}</For>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Show>
  )
}
