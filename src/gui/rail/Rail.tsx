import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { definition } from "../definition"
import { jumpToRequest } from "../jump"
import { createNavigator } from "../navigation"
import { nearestRequestIndex, sameRequests, toRequestEntries } from "../requests/model"
import { Wheel } from "../wheel/Wheel"

/** The most dashes the rail shows at once; the rest scroll into view. */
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
 * dashes is visible; it follows the current request and can be scrolled with
 * the mouse wheel, so the rail stays the same size however long the session
 * grows.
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
  const [moreAbove, setMoreAbove] = createSignal(false)
  const [moreBelow, setMoreBelow] = createSignal(false)

  let ticksRef: HTMLDivElement | undefined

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

  /** The visible window's height: at most 20 dashes, fewer in a short window. */
  const ticksHeight = createMemo(() => {
    const room = Math.max(
      MIN_TICKS,
      Math.min(MAX_TICKS, Math.floor((windowHeight() * RAIL_SHARE) / TICK_STEP)),
    )
    return room * TICK_STEP - (TICK_STEP - TICK_HEIGHT)
  })

  /** Updates the edge fades from the strip's real scroll position. */
  const measureEdges = () => {
    const element = ticksRef
    if (!element) return
    setMoreAbove(element.scrollTop > 1)
    setMoreBelow(element.scrollTop + element.clientHeight < element.scrollHeight - 1)
  }

  // Keep the current dash in the window without fighting a manual scroll: it
  // only moves when the current request leaves the visible range.
  createEffect(() => {
    const index = currentIndex()
    const total = requests().length
    ticksHeight()
    const element = ticksRef
    if (!element || index < 0 || total === 0) return
    const tick = element.querySelector<HTMLElement>(`[data-tick="${index}"]`)
    if (!tick) return

    const top = tick.offsetTop
    const inView =
      top >= element.scrollTop && top + TICK_HEIGHT <= element.scrollTop + element.clientHeight
    if (!inView) element.scrollTop = Math.max(0, top - (element.clientHeight - TICK_HEIGHT) / 2)
    measureEdges()
  })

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
          style={{ "max-height": `${ticksHeight()}px` }}
          ref={(element) => (ticksRef = element)}
          onScroll={measureEdges}
        >
          <For each={requests()}>
            {(entry, index) => (
              <button
                type="button"
                class="rw-tick"
                data-tick={index()}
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
