import type { Navigator, NavigatorContext } from "./types"

type Scroller = HTMLElement | Window

interface MessageNode {
  readonly id: string
  readonly element: Element
}

interface Discovery {
  readonly scroller: Scroller
  readonly root: HTMLElement | undefined
  readonly messages: readonly MessageNode[]
}

/**
 * The desktop app's timeline. Its scroll view wraps a `.scroll-view__viewport`
 * that actually scrolls; every message row inside carries the turn's user
 * message id. The desktop runs a memory router, so the browser URL says
 * nothing about the route (and must not be touched).
 */
const TIMELINE_SELECTOR = '[data-slot="session-timeline-scroll"]'
const VIEWPORT_SELECTOR = ".scroll-view__viewport"
const MESSAGE_SELECTOR = "[data-message-id]"
const ROW_SELECTOR = "[data-timeline-row][data-message-id]"
const FLASH_CLASS = "rw-flash"
/** The app itself keeps the end followed within 10px; a little slack absorbs subpixel rounding. */
const END_EPSILON = 12
/** The app reads "the prompt in view" at this line below the viewport's top edge. */
const PROMPT_LINE = 100

/**
 * The best-effort half of timeline navigation: which request the viewport
 * shows and how to bring a mounted one into view. Moving to a request that is
 * not mounted is the app's own job, done through its commands.
 */
export function domNavigator(): Navigator | undefined {
  if (typeof document === "undefined") return undefined

  let context: NavigatorContext | undefined
  let frame: number | undefined
  let last: string | undefined
  let current: string | undefined
  /**
   * Whether the reader is following the newest turn. The app follows the end
   * after a send, so a new request has to become current even while its row is
   * still being measured. Scrolling up is what stops following; reaching the
   * end is what resumes it. Undefined until the timeline is found.
   */
  let following: boolean | undefined
  let lastTop = 0
  let lastCount = 0
  let mutation: MutationObserver | undefined
  let resize: ResizeObserver | undefined
  const listeners = new Set<(messageID: string | undefined) => void>()

  /** Reads the viewport, updates the follow state and resolves the current request. */
  const settle = (discovery: Discovery | undefined): string | undefined => {
    const requests = context?.requestIDs ?? []
    const newest = requests[requests.length - 1]

    if (!discovery) return current ?? newest

    const end = atEnd(discovery)
    const top = scrollTopOf(discovery)
    const grew = requests.length > lastCount

    // Reaching the end resumes following; a scroll up stops it. The frame that
    // adds a request can look like a scroll up while the app has not scrolled
    // to the new turn yet, so growth alone never detaches. The very top of a
    // scrollable timeline is never the followed end: that is the cold layout
    // lying about its height, before the rows are measured.
    if (end) following = true
    else if (following === undefined) following = false
    else if (top <= 1 || (top < lastTop - 1 && !grew)) following = false

    lastTop = top
    lastCount = requests.length
    if (following) current = newest
    else {
      const resolved = resolve(anchorOf(discovery), context)
      // An anchor the message list does not know yet is no reason to jump the rail away.
      if (resolved) current = resolved
    }
    return current ?? newest
  }

  const readCurrent = (): string | undefined => settle(discover(context))

  /** The prompt the app's next/previous starts from, without the followed-end shortcut. */
  const readAnchor = (): string | undefined => {
    const discovery = discover(context)
    if (!discovery) return current
    return resolve(anchorOf(discovery), context) ?? current
  }

  const readAtEnd = (): boolean => {
    const discovery = discover(context)
    return discovery ? atEnd(discovery) : false
  }

  const emit = () => {
    frame = undefined
    const next = readCurrent()
    if (next === last) return
    last = next
    for (const listener of listeners) {
      try {
        listener(next)
      } catch {
        // A broken listener must not break the others.
      }
    }
  }

  const schedule = () => {
    if (frame !== undefined) return
    frame = requestAnimationFrame(emit)
  }

  const attach = () => {
    if (mutation || typeof window === "undefined") return
    // Scroll events do not bubble, but a capture listener on window sees
    // every scroller in the document, including the timeline's.
    window.addEventListener("scroll", schedule, true)
    window.addEventListener("resize", schedule)
    if (typeof MutationObserver !== "undefined" && document.body) {
      mutation = new MutationObserver(schedule)
      mutation.observe(document.body, { childList: true, subtree: true, characterData: true })
    }
    if (typeof ResizeObserver !== "undefined" && document.body) {
      resize = new ResizeObserver(schedule)
      resize.observe(document.body)
    }
  }

  const detach = () => {
    window.removeEventListener("scroll", schedule, true)
    window.removeEventListener("resize", schedule)
    mutation?.disconnect()
    mutation = undefined
    resize?.disconnect()
    resize = undefined
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
  }

  return {
    kind: "dom",
    configure(next) {
      const previous = context
      if (previous?.sessionID !== next.sessionID) {
        following = undefined
        lastTop = 0
        lastCount = 0
        last = undefined
        current = undefined
      } else if (next.requestIDs.length < previous.requestIDs.length) {
        // A revert removed the turns the view was following: the new end is where it lands.
        following = true
      }
      context = next
      schedule()
    },
    current: readCurrent,
    anchor: readAnchor,
    atEnd: readAtEnd,
    reveal: (messageID) => reveal(messageID, context),
    subscribe(listener) {
      listeners.add(listener)
      attach()
      schedule()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) detach()
      }
    },
  }
}

function isVisible(element: Element): boolean {
  if (!element.isConnected) return false
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0
}

function timelineRoots(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(TIMELINE_SELECTOR)].filter(isVisible)
}

function viewportOf(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>(`:scope > ${VIEWPORT_SELECTOR}`) ?? root
}

function rowsIn(root: HTMLElement): readonly Element[] {
  const rows = root.querySelectorAll(ROW_SELECTOR)
  return rows.length > 0 ? [...rows] : [...root.querySelectorAll(MESSAGE_SELECTOR)]
}

function discover(context: NavigatorContext | undefined): Discovery | undefined {
  if (typeof document === "undefined") return undefined

  const known = context && context.messageIDs.length > 0 ? new Set(context.messageIDs) : undefined
  const roots = timelineRoots()

  if (roots.length > 0) {
    let best: Discovery | undefined
    let bestScore = -1

    for (const root of roots) {
      const messages: MessageNode[] = []
      let matched = 0

      for (const element of rowsIn(root)) {
        const id = element.getAttribute("data-message-id")?.trim()
        if (!id) continue
        if (known?.has(id)) matched++
        messages.push({ id, element })
      }

      if (messages.length === 0) continue

      const visible = messages.filter((message) => isVisible(message.element)).length
      const score = matched * 100 + visible * 10 + messages.length

      if (score > bestScore) {
        best = { scroller: viewportOf(root), root, messages }
        bestScore = score
      }
    }

    return best
  }

  return discoverElsewhere(known)
}

/** Older or different builds: any message elements, grouped by their scroller. */
function discoverElsewhere(known: Set<string> | undefined): Discovery | undefined {
  const groups = new Map<Scroller, MessageNode[]>()
  const scrollers = new Map<Element, Scroller>()

  for (const element of document.querySelectorAll(MESSAGE_SELECTOR)) {
    const id = element.getAttribute("data-message-id")?.trim()
    if (!id) continue
    if (known && !known.has(id)) continue
    const scroller = scrollerOf(element, scrollers)
    const list = groups.get(scroller) ?? []
    list.push({ id, element })
    groups.set(scroller, list)
  }

  let best: Discovery | undefined
  let bestScore = -1

  for (const [scroller, messages] of groups) {
    if (messages.length === 0) continue
    const visible = messages.filter((message) => isVisible(message.element)).length
    const score = visible * 1000 + messages.length * 10
    if (score > bestScore) {
      best = { scroller, root: undefined, messages }
      bestScore = score
    }
  }

  return best
}

function scrollerOf(element: Element, cache: Map<Element, Scroller>): Scroller {
  const trail: Element[] = []
  let node = element.parentElement

  while (node && node !== document.body && node !== document.documentElement) {
    const cached = cache.get(node)
    if (cached) {
      for (const item of trail) cache.set(item, cached)
      return cached
    }
    trail.push(node)
    const style = getComputedStyle(node)
    const overflow = style.overflowY
    if (
      (overflow === "auto" || overflow === "scroll" || overflow === "overlay") &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      for (const item of trail) cache.set(item, node)
      return node
    }
    node = node.parentElement
  }

  for (const item of trail) cache.set(item, window)
  return window
}

function scrollTopOf(discovery: Discovery): number {
  if (discovery.scroller instanceof HTMLElement) return discovery.scroller.scrollTop
  if (typeof window === "undefined") return 0
  return window.scrollY
}

/** The viewport shows the newest content: the app follows the latest turn. */
function atEnd(discovery: Discovery): boolean {
  if (discovery.scroller instanceof HTMLElement) {
    const element = discovery.scroller
    if (element.scrollHeight <= element.clientHeight + 1) return true
    return element.scrollTop + element.clientHeight >= element.scrollHeight - END_EPSILON
  }

  if (typeof document === "undefined") return false
  const page = document.documentElement
  return window.scrollY + window.innerHeight >= page.scrollHeight - END_EPSILON
}

/**
 * The row the app treats as "the prompt in view": the one crossing a line just
 * under the viewport's top edge, else the nearest one, as `promptInView` in
 * the app's timeline interaction does.
 */
function anchorOf(discovery: Discovery): string | undefined {
  if (discovery.messages.length === 0) return undefined

  const box =
    discovery.scroller instanceof HTMLElement
      ? discovery.scroller.getBoundingClientRect()
      : { top: 0, bottom: typeof window === "undefined" ? 0 : window.innerHeight }
  const line = box.top + PROMPT_LINE
  const items = discovery.messages.flatMap((message) => {
    if (!message.element.isConnected) return []
    const rect = message.element.getBoundingClientRect()
    return [{ id: message.id, top: rect.top, bottom: rect.bottom }]
  })

  const shown = items.filter((item) => item.bottom > box.top && item.top < box.bottom)
  const hit = shown.find((item) => item.top <= line && item.bottom >= line)
  if (hit) return hit.id

  let near: { id: string; top: number } | undefined
  for (const item of shown) {
    if (!near || Math.abs(item.top - line) < Math.abs(near.top - line)) near = item
  }
  if (near) return near.id

  let above: string | undefined
  for (const item of items) {
    if (item.top <= line) above = item.id
  }
  return above ?? items[0]?.id
}

/**
 * Maps any message anchor to the request that owns it: the anchor itself when
 * it is a prompt, otherwise the last prompt at or before it. Rows carry their
 * turn's user id, but assistant steps and unmounted rows can still show up.
 */
function resolve(anchor: string | undefined, context: NavigatorContext | undefined): string | undefined {
  const requests = context?.requestIDs ?? []
  if (requests.length === 0) return undefined
  if (!anchor) return requests[requests.length - 1]

  if (requests.includes(anchor)) return anchor
  const messages = context?.messageIDs ?? []
  const position = messages.indexOf(anchor)
  if (position < 0) return undefined

  const wanted = new Set(requests)
  for (let index = position; index >= 0; index--) {
    const id = messages[index]
    if (id && wanted.has(id)) return id
  }
  return requests[0]
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
}

function flash(element: Element): void {
  element.classList.add(FLASH_CLASS)
  setTimeout(() => element.classList.remove(FLASH_CLASS), 1200)
}

function escapeID(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value)
  return value.replace(/["\\]/g, "\\$&")
}

function scrollWithin(viewport: HTMLElement, root: HTMLElement | undefined, element: Element): void {
  const sticky = root?.querySelector<HTMLElement>("[data-session-title]")
  const inset = sticky?.offsetHeight ?? 0
  const top =
    element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop - inset

  viewport.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? "auto" : "smooth" })
}

function reveal(messageID: string, context: NavigatorContext | undefined): boolean {
  const discovery = discover(context)

  const target =
    discovery?.root?.querySelector<HTMLElement>(`[data-message-id="${escapeID(messageID)}"]`) ??
    discovery?.messages.find((message) => message.id === messageID)?.element ??
    document.getElementById(`message-${messageID}`)

  if (!target) return false

  try {
    if (discovery && discovery.scroller instanceof HTMLElement) {
      scrollWithin(discovery.scroller, discovery.root, target)
    } else {
      target.scrollIntoView({
        block: "start",
        inline: "nearest",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      })
    }
    flash(target)
    return true
  } catch {
    return false
  }
}

/** What `probeTimeline` found: the raw material for checking selectors in a real app. */
export interface DomProbe {
  readonly timelineScrollers: number
  readonly messageRows: number
  readonly uniqueMessages: number
  readonly visibleRows: number
  readonly atEnd: boolean
  readonly anchor: string | undefined
  readonly ids: readonly string[]
  readonly scrollTop: number
  readonly maxScroll: number
  readonly viewportHeight: number
}

/** Reports what the DOM adapter can see, for the diagnostics command. */
export function probeTimeline(): DomProbe {
  if (typeof document === "undefined") {
    return {
      timelineScrollers: 0,
      messageRows: 0,
      uniqueMessages: 0,
      visibleRows: 0,
      atEnd: false,
      anchor: undefined,
      ids: [],
      scrollTop: 0,
      maxScroll: 0,
      viewportHeight: 0,
    }
  }

  const discovery = discover(undefined)
  const ids = discovery?.messages.map((message) => message.id) ?? []
  const element = discovery?.scroller instanceof HTMLElement ? discovery.scroller : undefined

  return {
    timelineScrollers: timelineRoots().length,
    messageRows: discovery?.messages.length ?? 0,
    uniqueMessages: new Set(ids).size,
    visibleRows: discovery?.messages.filter((message) => isVisible(message.element)).length ?? 0,
    atEnd: discovery ? atEnd(discovery) : false,
    anchor: discovery ? anchorOf(discovery) : undefined,
    ids: [...new Set(ids)].slice(0, 10),
    scrollTop: element?.scrollTop ?? (typeof window === "undefined" ? 0 : window.scrollY),
    maxScroll: element ? element.scrollHeight - element.clientHeight : 0,
    viewportHeight: element?.clientHeight ?? (typeof window === "undefined" ? 0 : window.innerHeight),
  }
}
