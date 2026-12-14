import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { definition } from "../definition"
import { jumpToRequest } from "../jump"
import { createNavigator } from "../navigation"
import {
  dateKey,
  filterRequests,
  formatDay,
  nearestRequestIndex,
  sameRequests,
  toRequestEntries,
} from "../requests/model"

const ROW_HEIGHT = 30

export function Wheel(props: { onClose: () => void }) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const navigator = createNavigator(ctx)

  const session = () => ctx.sessions.current()
  const messages = () => {
    const current = session()
    return current ? current.server.data.session.message.list(current.id) : []
  }
  const requests = createMemo(() => toRequestEntries(messages()), undefined, { equals: sameRequests })
  const limit = () => Math.max(3, Math.min(50, Math.round(ctx.stores.prefs.value.limit)))

  const [query, setQuery] = createSignal("")
  const filtered = createMemo(() => filterRequests(requests(), query()))
  const [follow, setFollow] = createSignal(ctx.stores.prefs.value.followViewport)
  const [selectedID, setSelectedID] = createSignal<string | undefined>()
  const [hoveredID, setHoveredID] = createSignal<string | undefined>()
  const [currentID, setCurrentID] = createSignal<string | undefined>(navigator.current())

  const currentRequestID = createMemo(() => {
    const list = requests()
    if (list.length === 0) return undefined
    return list[nearestRequestIndex(list, messages(), currentID())]?.messageID
  })

  const selected = () => filtered().find((request) => request.messageID === selectedID())
  const preview = () => filtered().find((request) => request.messageID === hoveredID()) ?? selected()
  const composer = () => ctx.screen.current()?.composer
  const quotable = () => composer()?.quotable() ?? false

  let listRef: HTMLDivElement | undefined
  let hoverTimer: number | undefined

  const hover = (messageID: string | undefined) => {
    if (hoverTimer !== undefined) {
      window.clearTimeout(hoverTimer)
      hoverTimer = undefined
    }
    if (!messageID) {
      setHoveredID(undefined)
      return
    }
    hoverTimer = window.setTimeout(
      () => setHoveredID(messageID),
      Math.max(0, ctx.stores.prefs.value.previewDelay),
    )
  }

  onMount(() => {
    const stop = navigator.subscribe(setCurrentID)
    onCleanup(stop)
  })

  onCleanup(() => {
    if (hoverTimer !== undefined) window.clearTimeout(hoverTimer)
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

  createEffect(() => {
    if (!follow()) return
    const list = requests()
    if (list.length === 0) return
    const entry = list[nearestRequestIndex(list, messages(), currentID())]
    if (entry) setSelectedID(entry.messageID)
  })

  createEffect(() => {
    const list = filtered()
    if (list.length === 0) return
    const id = selectedID()
    if (id && list.some((request) => request.messageID === id)) return
    setSelectedID(query().trim() ? list[0]?.messageID : list[list.length - 1]?.messageID)
  })

  createEffect(() => {
    const id = selectedID()
    if (!id || !listRef) return
    for (const row of listRef.querySelectorAll<HTMLElement>("[data-request-id]")) {
      if (row.dataset.requestId === id) {
        row.scrollIntoView({ block: "nearest" })
        break
      }
    }
  })

  const revealSelected = () => {
    const entry = selected()
    if (!entry) return
    const list = requests()
    const target = list.findIndex((request) => request.messageID === entry.messageID)
    const base = Math.max(0, nearestRequestIndex(list, messages(), navigator.anchor() ?? currentID()))
    if (!jumpToRequest(ctx, navigator, list, target, base)) {
      ctx.toast.show({ title: ctx.t("wheel.unavailable"), variant: "error" })
      return
    }
    setFollow(true)
    props.onClose()
  }

  const quoteSelected = () => {
    const entry = selected()
    const target = composer()
    if (!entry || !target?.quotable()) {
      ctx.toast.show({ title: ctx.t("wheel.quoteUnavailable"), variant: "error" })
      return
    }
    target.attach({
      type: "quote",
      commentID: crypto.randomUUID(),
      text: entry.text,
      source: {
        label: ctx.t("wheel.sourceLabel"),
        icon: "outline-quote",
        subject: ctx.t("wheel.sourceSubject"),
      },
    })
    target.focus()
    props.onClose()
  }

  // The rail navigates the timeline; the wheel only acts on its selection, so
  // the arrow keys stay with the search field's caret.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    switch (event.key) {
      case "Enter":
        event.preventDefault()
        if (event.ctrlKey || event.metaKey) quoteSelected()
        else revealSelected()
        break
      case "Escape":
        event.preventDefault()
        props.onClose()
        break
    }
  }

  return (
    <ui.Dialog
      title={ctx.t("wheel.title")}
      size="large"
      footer={
        <div class="rw-footer">
          <span class="rw-hint">{ctx.t("wheel.hint")}</span>
          <div class="rw-actions">
            <ui.Button variant="ghost" disabled={!quotable()} onClick={quoteSelected}>
              {ctx.t("wheel.quote")}
            </ui.Button>
            <ui.Button variant="contrast" onClick={revealSelected}>
              {ctx.t("wheel.jump")}
            </ui.Button>
          </div>
        </div>
      }
    >
      <div class="rw-root" tabindex="-1" onKeyDown={onKeyDown}>
        <div class="rw-main">
          <div class="rw-toolbar">
            <ui.TextInput
              value={query()}
              onInput={setQuery}
              label={ctx.t("wheel.search")}
              placeholder={ctx.t("wheel.placeholder")}
              type="search"
              autofocus
            />
            <span class="rw-count">
              {filtered().length} / {requests().length}
            </span>
          </div>

          <Show
            when={filtered().length > 0}
            fallback={
              <div class="rw-empty">
                {requests().length === 0 ? ctx.t("wheel.empty") : ctx.t("wheel.noResults")}
              </div>
            }
          >
            <div
              class="rw-list"
              ref={(element) => (listRef = element)}
              style={`--rw-limit:${limit()}; --rw-row-height:${ROW_HEIGHT}px`}
            >
              <For each={filtered()}>
                {(entry, index) => {
                  const previous = () => filtered()[index() - 1]
                  const newDay = () =>
                    index() === 0 || !previous() || dateKey(previous()!.createdAt) !== dateKey(entry.createdAt)

                  return (
                    <>
                      <Show when={newDay()}>
                        <div class="rw-date">{formatDay(entry.createdAt, ctx.locale.locale())}</div>
                      </Show>
                      <button
                        type="button"
                        class="rw-row"
                        classList={{
                          "rw-row--selected": entry.messageID === selectedID(),
                          "rw-row--current": entry.messageID === currentRequestID(),
                        }}
                        data-request-id={entry.messageID}
                        aria-current={entry.messageID === currentRequestID() ? "location" : undefined}
                        onMouseEnter={() => hover(entry.messageID)}
                        onMouseLeave={() => hover(undefined)}
                        onFocus={() => setHoveredID(entry.messageID)}
                        onClick={() => {
                          setSelectedID(entry.messageID)
                          revealSelected()
                        }}
                      >
                        <span class="rw-index">
                          {entry.index}/{requests().length}
                        </span>
                        <span class="rw-text">{entry.title || ctx.t("wheel.noText")}</span>
                        <Show when={entry.attachments.length > 0}>
                          <span class="rw-badge">{entry.attachments.length}</span>
                        </Show>
                        <Show when={entry.messageID === currentRequestID()}>
                          <span class="rw-current-dot" title={ctx.t("wheel.current")} />
                        </Show>
                      </button>
                    </>
                  )
                }}
              </For>
            </div>
          </Show>
        </div>

        <aside class="rw-preview">
          <Show
            when={preview()}
            fallback={<span class="rw-preview-empty">{ctx.t("wheel.previewEmpty")}</span>}
          >
            {(entry) => (
              <>
                <div class="rw-preview-head">
                  <span>
                    {entry().index}/{requests().length}
                  </span>
                  <time>{new Date(entry().createdAt).toLocaleString(ctx.locale.locale())}</time>
                </div>
                <div class="rw-preview-text">{entry().text || ctx.t("wheel.noText")}</div>
                <Show when={entry().attachments.length > 0}>
                  <div class="rw-preview-attachments">
                    <For each={entry().attachments}>
                      {(attachment) => <span class="rw-attachment">{attachment}</span>}
                    </For>
                  </div>
                </Show>
              </>
            )}
          </Show>
        </aside>
      </div>
    </ui.Dialog>
  )
}
