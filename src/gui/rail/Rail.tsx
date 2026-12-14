import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { definition } from "../definition"
import { jumpToRequest } from "../jump"
import { createNavigator } from "../navigation"
import { nearestRequestIndex, sameRequests, toRequestEntries } from "../requests/model"
import { Wheel } from "../wheel/Wheel"

/** The most dashes the rail shows at once; the window shifts instead of growing. */
const MAX_TICKS = 15
/** A dash's hit area (10px) plus the gap between dashes; keep in sync with the CSS. */
const TICK_STEP = 12
const TICK_HEIGHT = 10
/** Mouse wheel pixels that shift the window by one dash. */
const WHEEL_PIXELS_PER_TICK = 50
/** A single wheel event shifts at most this many dashes, so one flick cannot skip a session. */
const WHEEL_MAX_STEP = 3
/**
 * The current dash keeps at least this many dashes from either edge of the
 * window while there is room, so walking the timeline slides the rail along
 * instead of parking the highlight on the first or last line.
 */
const EDGE_MARGIN = 5
/** A preview waits this long after a wheel event, so scrolling never flicks a preview on. */
const HOVER_AFTER_WHEEL = 320

/**
 * A slim vertical rail of request dashes on the right edge of the session.
 * The dash of the request at the viewport is highlighted, hovering a dash
 * previews it, and clicking one reveals it in the timeline.
 *
 * The rail shows a window of `MAX_TICKS` dashes. The listed dashes sit on a
 * track that slides under the window, so a wheel scroll and a change of the
 * current request both read as motion instead of a list swap.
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
  const [rawStart, setRawStart] = createSignal(0)

  let hoverTimer: number | undefined
  let wheelAt = 0

  const cancelHover = () => {
    if (hoverTimer === undefined) return
    window.clearTimeout(hoverTimer)
    hoverTimer = undefined
  }

  /**
   * A preview after the configured delay, and never sooner than a moment after
   * a wheel event: the dashes move under the pointer while scrolling, and an
   * instant preview there reads as an accidental selection.
   */
  const hover = (messageID: string) => {
    cancelHover()
    const base = Math.max(0, ctx.stores.prefs.value.previewDelay)
    const quiet = Math.max(0, HOVER_AFTER_WHEEL - (Date.now() - wheelAt))
    hoverTimer = window.setTimeout(() => setHoveredID(messageID), Math.max(base, quiet))
  }

  const clearHover = () => {
    cancelHover()
    setHoveredID(undefined)
  }

  onCleanup(cancelHover)

  onMount(() => {
    const stop = navigator.subscribe(setCurrentID)
    onCleanup(stop)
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

  const windowSize = createMemo(() => Math.min(MAX_TICKS, requests().length))
  const maxStart = createMemo(() => Math.max(0, requests().length - windowSize()))
  const windowStart = createMemo(() => Math.max(0, Math.min(maxStart(), rawStart())))
  const moreAbove = createMemo(() => windowStart() > 0)
  const moreBelow = createMemo(() => windowStart() + windowSize() < requests().length)

  // The window follows the current request in two steps: while the dash is
  // inside the middle band it stays put, and once the dash reaches the
  // EDGE_MARGIN-th line it slides so the dash is that far from the edge again.
  // Only a change of the current request moves the rail, so scrolling it by
  // hand is never pulled back on the next frame.
  createEffect(
    on([currentIndex, windowSize], ([index, size]) => {
      if (index < 0 || size <= 0) return
      const start = untrack(windowStart)
      const margin = Math.min(EDGE_MARGIN, Math.floor((size - 1) / 2))
      if (index < start + margin) setRawStart(index - margin)
      else if (index > start + size - 1 - margin) setRawStart(index - (size - 1 - margin))
    }),
  )

  const shift = (delta: number) => {
    if (maxStart() === 0) return
    setRawStart(Math.max(0, Math.min(maxStart(), windowStart() + delta)))
  }

  /** Wheel pixels to dashes: one notch shifts a dash or two, a trackpad glide shifts one. */
  const wheelStep = (deltaY: number) =>
    Math.sign(deltaY) *
    Math.max(1, Math.min(WHEEL_MAX_STEP, Math.round(Math.abs(deltaY) / WHEEL_PIXELS_PER_TICK)))

  const onWheel = (event: WheelEvent) => {
    if (maxStart() === 0) return
    event.preventDefault()
    wheelAt = Date.now()
    clearHover()
    shift(wheelStep(event.deltaY))
  }

  let wheelElement: HTMLDivElement | undefined
  const attachWheel = (element: HTMLDivElement) => {
    if (wheelElement === element) return
    wheelElement?.removeEventListener("wheel", onWheel)
    wheelElement = element
    element.addEventListener("wheel", onWheel, { passive: false })
  }
  onCleanup(() => wheelElement?.removeEventListener("wheel", onWheel))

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
      <div class="rw-rail" onMouseLeave={clearHover}>
        <span class="rw-rail-count">
          {currentIndex() + 1}/{requests().length}
        </span>

        <div
          class="rw-rail-ticks"
          classList={{
            "rw-rail-ticks--above": moreAbove(),
            "rw-rail-ticks--below": moreBelow(),
          }}
          style={{ height: `${windowSize() * TICK_STEP - (TICK_STEP - TICK_HEIGHT)}px` }}
          ref={(element) => {
            if (element) attachWheel(element)
          }}
        >
          <div class="rw-rail-ticks-track" style={{ transform: `translateY(${-windowStart() * TICK_STEP}px)` }}>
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
                  onMouseEnter={() => hover(entry.messageID)}
                  onFocus={() => hover(entry.messageID)}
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
