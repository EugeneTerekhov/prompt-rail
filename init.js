// Prompt rail: a Psychoscript GUI plugin for OpenCode Desktop. It draws a rail
// of the session's user requests over the window, opens a searchable wheel of
// them, jumps to a request in the timeline or quotes it into the composer.

const plugin = require("@opencode/plugin");
const {
  toRequestEntries,
  toRequestEntriesFromMessages,
  mergeRequests,
  nearestRequestIndex,
  requestIndexAtTime,
  filterRequests,
  clamp,
} = require("./lib/model");
const views = require("./lib/view");

/** The most dashes the rail shows at once; the window shifts instead of growing. */
const RAIL_MAX_TICKS = 15;
/** A dash's hit height plus the gap between dashes. */
const RAIL_TICK_STEP = 12;
/** The current dash keeps at least this many dashes from either edge while there is room. */
const RAIL_EDGE_MARGIN = 5;
/** Track slide, dash hover and rail opacity motion, matching the previous rail's CSS. */
const RAIL_TRACK_MOTION_MS = 200;
const RAIL_DASH_MOTION_MS = 120;
const RAIL_PANEL_MOTION_MS = 120;
/** Seconds between explicit animation frames; the host batches redraws per frame. */
const RAIL_FRAME_SEC = 1 / 60;
/** Dash widths and opacities: rest, hovered preview/pointer, and current request. */
const RAIL_DASH_WIDTH = 10;
const RAIL_DASH_HOVER_WIDTH = 16;
const RAIL_DASH_CURRENT_WIDTH = 18;
const RAIL_DASH_OPACITY = 0.35;
const RAIL_DASH_HOVER_OPACITY = 0.8;
const RAIL_DASH_CURRENT_OPACITY = 1;
/** The rail's resting and hovered opacity, as in the previous rail. */
const RAIL_OPACITY = 0.7;
const RAIL_OPACITY_HOVER = 1;
/** Wheel points that shift the rail window by one dash, as on the previous rail. */
const RAIL_WHEEL_PIXELS_PER_TICK = 50;
/** A single wheel event shifts the rail window at most this many dashes. */
const RAIL_WHEEL_MAX_STEP = 3;
/** Hover previews wait this long after a wheel event over the rail. */
const HOVER_AFTER_WHEEL_MS = 320;
/** User messages requested per page while preloading the session's prompt history. */
const REQUEST_PAGE_LIMIT = 200;
/** A guard against a runaway cursor; 50 pages cover ten thousand requests. */
const REQUEST_MAX_PAGES = 50;
/** Seconds one history page may take before the load is abandoned. */
const REQUEST_TIMEOUT_SEC = 30;
/** Wait this long after a timeline edit before re-reading the request history. */
const REQUEST_REFRESH_DELAY = 0.25;
/** Wait this long before retrying a failed history read. */
const REQUEST_RETRY_DELAY = 2;
/** At most this many automatic retries before waiting for the server connection. */
const REQUEST_MAX_RETRIES = 3;
/** How long a clicked tick overrides the timeline anchor while the scroll settles. */
const PIN_SETTLE_DELAY = 1.2;
/** How long an empty timeline anchor must persist before it means the top notice row. */
const TOP_SETTLE_DELAY = 0.12;
/** Wait this long after an unmapped anchor before asking the server for its message. */
const ANCHOR_LOOKUP_DELAY = 0.08;

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions");
  const Timeline = ctx.GetService("Timeline");
  const Server = ctx.GetService("Server");
  const Composer = ctx.GetService("Composer");
  const Layout = ctx.GetService("Layout");
  const I18n = ctx.GetService("I18n");
  const Dialog = ctx.GetService("Dialog");
  const Store = ctx.GetService("Store");
  const Toast = ctx.GetService("Toast");
  const AppService = ctx.GetService("App");

  const changed = ctx.CreateSignal();
  const searchEditor = ctx.CreateEditor("");
  const prefs = Store.Value("prefs", { limit: 8, followViewport: true, previewDelay: 120 });

  let disposed = false;

  /** @type {{ hoveredID: string | null, pointerID: string | null, hoverTarget: string | null, hoverTimer: any, wheelAt: number, panelHovered: boolean, window: { index: number, size: number, total: number, start: number }, motion: any }} */
  const rail = {
    hoveredID: null,
    pointerID: null,
    hoverTarget: null,
    hoverTimer: null,
    wheelAt: 0,
    panelHovered: false,
    window: { index: -1, size: 0, total: 0, start: 0 },
    motion: {
      timer: null,
      trackReady: false,
      track: { value: 0, from: 0, to: 0, startedAt: 0, active: false },
      dashReady: false,
      dashes: new Map(),
      activeDashes: new Set(),
      lastTotal: 0,
      panel: { value: RAIL_OPACITY, from: RAIL_OPACITY, to: RAIL_OPACITY, startedAt: 0, active: false },
    },
  };

  /** @type {{ query: string, follow: boolean, selectedID: string | null, hoveredID: string | null, hoverTarget: string | null, hoverTimer: any }} */
  const wheel = {
    query: "",
    follow: true,
    selectedID: null,
    hoveredID: null,
    hoverTarget: null,
    hoverTimer: null,
  };

  /**
   * Full user-request history for the routed session, read through the server
   * API so the rail and wheel include older prompts the loaded timeline pages
   * have not reached yet. Timeline turns are still shown immediately and merged
   * in as a fallback until the history read lands.
   * @type {{ sessionId: string, serverId: string, entries: any[], full: boolean, loading: boolean, gen: number, failures: number, error: string | null, refreshTimer: any, retryTimer: any, seenLocal: Set<string> }}
   */
  const cache = {
    sessionId: "",
    serverId: "",
    entries: [],
    full: false,
    loading: false,
    gen: 0,
    failures: 0,
    error: null,
    refreshTimer: null,
    retryTimer: null,
    seenLocal: new Set(),
  };

  /**
   * Where the rail and wheel think the reader is in this session. `followEnd`
   * tracks a timeline standing at its bottom: the visible anchor there can
   * still be an older request when the newest turn is short, so the newest
   * request stays current until the anchor moves upward. `pinnedID` keeps a
   * clicked tick selected while the programmatic scroll settles. `lastAnchorIndex`
   * remembers the last resolved anchor for empty-anchor and top handling.
   * @type {{ sessionId: string, messageID: string | null, index: number, followEnd: boolean, forceFollow: boolean, lastAnchorIndex: number, pinnedID: string | null, pinTimer: any, topTimer: any }}
   */
  const currentRequest = {
    sessionId: "",
    messageID: null,
    index: -1,
    followEnd: true,
    forceFollow: false,
    lastAnchorIndex: -1,
    pinnedID: null,
    pinTimer: null,
    topTimer: null,
  };

  /**
   * Timestamp lookup for anchor message ids the loaded timeline turns cannot
   * map (for example when only a page in the middle of a long session is
   * loaded). `GET /api/session/:id/message/:messageID` gives the message time,
   * which maps back to the latest request at or before it.
   * @type {{ sessionId: string, timestamps: Map<string, number>, pendingID: string | null, timer: any, gen: number }}
   */
  const anchorLookup = {
    sessionId: "",
    timestamps: new Map(),
    pendingID: null,
    timer: null,
    gen: 0,
  };

  /**
   * @param {any} raw
   * @returns {{ limit: number, followViewport: boolean, previewDelay: number }}
   */
  function normalizePrefs(raw) {
    const p = raw && typeof raw === "object" ? raw : {};
    const limit = Number(p.limit);
    const delay = Number(p.previewDelay);
    return {
      limit: Number.isFinite(limit) ? clamp(Math.round(limit), 3, 50) : 8,
      followViewport: p.followViewport !== false,
      previewDelay: Number.isFinite(delay) ? Math.max(0, delay) : 120,
    };
  }

  function readPrefs() {
    return normalizePrefs(prefs.Get());
  }

  function redraw() {
    if (!disposed) changed.Fire();
  }

  /** @param {any} handle */
  function cancelTimer(handle) {
    if (!handle) return null;
    try {
      if (typeof handle.cancel === "function") handle.cancel();
      else if (typeof task !== "undefined" && task && typeof task.cancel === "function") {
        task.cancel(handle);
      }
    } catch {
      // The task already settled.
    }
    return null;
  }

  function isCachedSession(session) {
    return (
      session != null &&
      cache.sessionId === session.id &&
      cache.serverId === String(session.serverId || "")
    );
  }

  /** Drops the previous session's request history and cancels its pending loads. */
  function resetCache(session) {
    cancelTimer(cache.refreshTimer);
    cache.refreshTimer = null;
    cancelTimer(cache.retryTimer);
    cache.retryTimer = null;
    cache.gen += 1;
    const nextId = session ? session.id : "";
    if (currentRequest.sessionId !== nextId) {
      currentRequest.pinTimer = cancelTimer(currentRequest.pinTimer);
      currentRequest.topTimer = cancelTimer(currentRequest.topTimer);
      currentRequest.sessionId = nextId;
      currentRequest.messageID = null;
      currentRequest.index = -1;
      currentRequest.followEnd = true;
      currentRequest.forceFollow = false;
      currentRequest.lastAnchorIndex = -1;
      currentRequest.pinnedID = null;
    }
    if (anchorLookup.sessionId !== nextId) {
      anchorLookup.timer = cancelTimer(anchorLookup.timer);
      anchorLookup.gen += 1;
      anchorLookup.sessionId = nextId;
      anchorLookup.timestamps = new Map();
      anchorLookup.pendingID = null;
    }
    cache.sessionId = nextId;
    cache.serverId = session ? String(session.serverId || "") : "";
    cache.entries = [];
    cache.full = false;
    cache.loading = false;
    cache.failures = 0;
    cache.error = null;
    cache.seenLocal = new Set();
  }

  /**
   * Reads every page of the session's user messages, newest page first, and
   * hands each page's chronological entries to `onProgress` so a long history
   * becomes visible while older pages are still downloading.
   */
  async function fetchAllRequests(session, gen, onProgress) {
    if (!Server.IsLive()) return { ok: false, retry: false, error: "server offline" };

    /** Message batches kept in chronological order (oldest first). */
    const chronological = [];
    let cursor = "";

    try {
      for (let page = 0; page < REQUEST_MAX_PAGES; page++) {
        // The server rejects `order` together with `cursor` (the cursor stores
        // the order), so only the first page names its sort direction.
        let path =
          `/api/session/${Server.EncodeUri(session.id)}/message` +
          `?type=user&limit=${REQUEST_PAGE_LIMIT}`;
        if (cursor) path += `&cursor=${Server.EncodeUri(cursor)}`;
        else path += "&order=desc";

        const options = { timeout: REQUEST_TIMEOUT_SEC };
        if (session.serverId) options.server = session.serverId;
        const response = await Server.RequestAsync("GET", path, null, options);

        if (disposed || gen !== cache.gen) return { ok: false, cancelled: true };
        if (!response || !response.ok) {
          return {
            ok: false,
            retry: true,
            error: response
              ? `HTTP ${response.status}${response.error ? `: ${response.error}` : ""}`
              : "no response",
          };
        }

        const payload = response.json;
        if (!payload || !Array.isArray(payload.data)) {
          return { ok: false, retry: true, error: "invalid message page" };
        }
        if (payload.data.length === 0) {
          return { ok: true, entries: toRequestEntriesFromMessages(chronological) };
        }

        const batch = payload.data
          .filter((message) => message && message.type === "user")
          .reverse();
        chronological.unshift(...batch);
        const entries = toRequestEntriesFromMessages(chronological);
        onProgress(entries);

        const next =
          payload.cursor &&
          typeof payload.cursor.next === "string" &&
          payload.cursor.next.length > 0
            ? payload.cursor.next
            : null;
        if (!next) return { ok: true, entries };
        cursor = next;
      }

      return { ok: true, entries: toRequestEntriesFromMessages(chronological) };
    } catch (error) {
      return {
        ok: false,
        retry: true,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  function scheduleRetry(session, gen) {
    if (cache.failures >= REQUEST_MAX_RETRIES) return;
    cache.retryTimer = cancelTimer(cache.retryTimer);
    cache.retryTimer = task.delay(REQUEST_RETRY_DELAY, () => {
      cache.retryTimer = null;
      if (disposed || gen !== cache.gen) return;
      const current = Sessions.Routed();
      if (!current || current.id !== session.id) return;
      startRequestLoad(current);
    });
  }

  /** Starts (or restarts) reading the routed session's complete user-request history. */
  function startRequestLoad(session) {
    if (!session || disposed) return;
    if (!isCachedSession(session)) resetCache(session);

    cancelTimer(cache.refreshTimer);
    cache.refreshTimer = null;
    cancelTimer(cache.retryTimer);
    cache.retryTimer = null;

    cache.gen += 1;
    const gen = cache.gen;
    cache.loading = true;

    task.spawn(async () => {
      const result = await fetchAllRequests(session, gen, (entries) => {
        if (disposed || gen !== cache.gen) return;
        cache.entries = entries;
        cache.full = false;
        cache.error = null;
        redraw();
      });

      if (disposed || gen !== cache.gen || result.cancelled) return;
      cache.loading = false;

      if (result.ok) {
        cache.entries = result.entries;
        cache.full = true;
        cache.failures = 0;
        cache.error = null;
        redraw();
        // A prompt may have been submitted while the history was loading.
        const current = Sessions.Routed();
        if (current && current.id === session.id) {
          maybeRefresh(current, Timeline.Turns(current.id));
        }
      } else {
        cache.error = result.error || "request failed";
        if (result.retry) {
          cache.failures += 1;
          scheduleRetry(session, gen);
        }
        redraw();
      }
    });
  }

  /** Switches the cache to `session` and starts preloading its history at once. */
  function activateSession(session) {
    resetCache(session);
    if (session) startRequestLoad(session);
  }

  function scheduleRefresh(session, delay) {
    if (!session || disposed) return;
    if (!isCachedSession(session)) {
      activateSession(session);
      return;
    }
    cache.refreshTimer = cancelTimer(cache.refreshTimer);
    cache.refreshTimer = task.delay(delay, () => {
      cache.refreshTimer = null;
      if (disposed) return;
      const current = Sessions.Routed();
      if (!current || current.id !== session.id) return;
      startRequestLoad(current);
    });
  }

  /**
   * Whether the loaded timeline shows requests the cached history lacks (a
   * newly sent prompt) or dropped one the cache still holds (a revert). Older
   * history pages arriving in the timeline need no refresh because the server
   * preload already contains them.
   */
  function maybeRefresh(session, turns) {
    if (!session || disposed) return;
    if (!isCachedSession(session)) {
      activateSession(session);
      return;
    }
    const local = toRequestEntries(turns);
    const localIDs = new Set(local.map((entry) => entry.messageID));
    const known = new Set(cache.entries.map((entry) => entry.messageID));
    const cachedNewest = cache.entries.length > 0 ? cache.entries[cache.entries.length - 1] : null;
    const hasNewLocal = local.some((entry) => {
      if (known.has(entry.messageID)) return false;
      if (!cachedNewest) return true;
      // A page of older history loaded by scrolling is not a new prompt.
      if (entry.createdAt === 0 || cachedNewest.createdAt === 0) return true;
      return entry.createdAt >= cachedNewest.createdAt;
    });
    let hasRemovedLocal = false;
    for (const id of cache.seenLocal) {
      if (!localIDs.has(id) && known.has(id)) {
        hasRemovedLocal = true;
        break;
      }
    }
    cache.seenLocal = localIDs;

    if (cache.loading || cache.refreshTimer) return;
    if (!cache.full || cache.error != null || hasNewLocal || hasRemovedLocal) {
      scheduleRefresh(session, REQUEST_REFRESH_DELAY);
    }
  }

  /** The requests shown in the rail and wheel: cached server history plus fresh local prompts. */
  function readRequests(session, turns) {
    const local = toRequestEntries(turns);
    if (session && isCachedSession(session) && cache.entries.length > 0) {
      return mergeRequests(cache.entries, local);
    }
    return local;
  }

  function rememberCurrent(session, entry) {
    currentRequest.sessionId = session.id;
    currentRequest.messageID = entry.messageID;
    currentRequest.index = entry.index - 1;
  }

  function clearCurrentPin() {
    currentRequest.pinTimer = cancelTimer(currentRequest.pinTimer);
    currentRequest.pinnedID = null;
  }

  function clearTopCheck() {
    currentRequest.topTimer = cancelTimer(currentRequest.topTimer);
  }

  function resetAnchorLookup(sessionId) {
    anchorLookup.timer = cancelTimer(anchorLookup.timer);
    anchorLookup.gen += 1;
    anchorLookup.sessionId = sessionId;
    anchorLookup.timestamps = new Map();
    anchorLookup.pendingID = null;
  }

  /**
   * Asks the server for an unmapped anchor message's timestamp. The answer is
   * cached by id; the next resolve maps that time to the request at or before
   * it. Intermediate scroll positions are preserved until the answer lands.
   */
  function scheduleAnchorLookup(session, messageID) {
    if (!Server.IsLive()) return;
    if (anchorLookup.sessionId !== session.id) resetAnchorLookup(session.id);
    if (anchorLookup.pendingID === messageID && anchorLookup.timer) return;
    anchorLookup.pendingID = messageID;
    anchorLookup.timer = cancelTimer(anchorLookup.timer);
    const sessionId = session.id;
    const gen = anchorLookup.gen;
    anchorLookup.timer = task.delay(ANCHOR_LOOKUP_DELAY, () => {
      anchorLookup.timer = null;
      if (disposed || gen !== anchorLookup.gen || anchorLookup.sessionId !== sessionId) return;
      const target = anchorLookup.pendingID;
      anchorLookup.pendingID = null;
      if (!target || anchorLookup.timestamps.has(target)) return;
      const options = { timeout: 10 };
      if (session.serverId) options.server = session.serverId;
      const path =
        `/api/session/${Server.EncodeUri(session.id)}/message/${Server.EncodeUri(target)}`;
      task.spawn(async () => {
        let created = 0;
        try {
          const response = await Server.RequestAsync("GET", path, null, options);
          if (disposed || gen !== anchorLookup.gen || anchorLookup.sessionId !== sessionId) return;
          if (response && response.ok && response.json && response.json.data) {
            const data = response.json.data;
            if (data.time && typeof data.time.created === "number") created = data.time.created;
          }
        } catch {
          created = 0;
        }
        if (disposed || gen !== anchorLookup.gen || anchorLookup.sessionId !== sessionId) return;
        if (anchorLookup.timestamps.size > 256) anchorLookup.timestamps.clear();
        anchorLookup.timestamps.set(target, created);
        if (created > 0) redraw();
      });
    });
  }

  /** Maps an anchor message id to its request via a cached server timestamp. */
  function lookupAnchorIndex(session, requests, messageID) {
    if (anchorLookup.sessionId !== session.id) resetAnchorLookup(session.id);
    if (!anchorLookup.timestamps.has(messageID)) {
      scheduleAnchorLookup(session, messageID);
      return -1;
    }
    const created = anchorLookup.timestamps.get(messageID);
    if (typeof created !== "number" || created <= 0) return -1;
    const index = requestIndexAtTime(requests, created);
    return index >= 0 ? index : 0;
  }

  /**
   * An empty `Timeline.ActiveMessage()` can be a transient virtualizer miss
   * while scrolling, not only the top notice row. Preserve the current request
   * meanwhile and only settle on the first request if the anchor stays empty.
   */
  function scheduleTopCheck(session) {
    if (currentRequest.topTimer) return;
    const sessionId = session.id;
    currentRequest.topTimer = task.delay(TOP_SETTLE_DELAY, () => {
      currentRequest.topTimer = null;
      if (disposed || currentRequest.sessionId !== sessionId) return;
      const current = Sessions.Routed();
      if (!current || current.id !== sessionId) return;
      if (Timeline.ActiveMessage()) return;
      const turns = Timeline.Turns(sessionId);
      const requests = readRequests(current, turns);
      if (requests.length === 0) return;
      clearCurrentPin();
      currentRequest.followEnd = false;
      currentRequest.forceFollow = false;
      currentRequest.lastAnchorIndex = 0;
      rememberCurrent(current, requests[0]);
      redraw();
    });
  }

  /** The reader is at the timeline's end: keep the newest request current. */
  function followNewest(session) {
    if (!session) return;
    clearCurrentPin();
    clearTopCheck();
    currentRequest.sessionId = session.id;
    currentRequest.followEnd = true;
    currentRequest.forceFollow = true;
    currentRequest.lastAnchorIndex = -1;
    redraw();
  }

  /** A clicked tick or wheel jump selects its target and lets the scroll settle. */
  function selectRequest(session, entry, newestIndex) {
    if (!session || !entry) return;
    clearCurrentPin();
    clearTopCheck();
    const targetIndex = entry.index - 1;
    currentRequest.sessionId = session.id;
    rememberCurrent(session, entry);
    if (targetIndex === newestIndex) {
      currentRequest.followEnd = true;
      currentRequest.forceFollow = true;
      currentRequest.lastAnchorIndex = -1;
      redraw();
      return;
    }
    currentRequest.followEnd = false;
    currentRequest.forceFollow = false;
    currentRequest.lastAnchorIndex = -1;
    currentRequest.pinnedID = entry.messageID;
    const sessionId = session.id;
    const pinnedId = entry.messageID;
    currentRequest.pinTimer = task.delay(PIN_SETTLE_DELAY, () => {
      currentRequest.pinTimer = null;
      if (disposed) return;
      if (currentRequest.sessionId === sessionId && currentRequest.pinnedID === pinnedId) {
        currentRequest.pinnedID = null;
        redraw();
      }
    });
    redraw();
  }

  /**
   * Resolves the request the reader is on from the timeline's active message.
   *
   * - A known anchor maps directly (user id), through the loaded turns
   *   (assistant step -> owning user turn), or through a server timestamp when
   *   the loaded page does not contain that anchor id.
   * - While `followEnd` is true the newest request stays current even if a
   *   short newest turn leaves the top anchor on an older request. Scrolling up
   *   (anchor index decreases) detaches; reaching the newest request reattaches.
   * - Empty anchors are preserved while transient. If the anchor stays empty,
   *   `scheduleTopCheck` maps it to the first request (the top notice row).
   */
  function resolveCurrentIndex(session, turns, requests) {
    if (!session || requests.length === 0) return -1;
    const newest = requests.length - 1;

    if (currentRequest.sessionId !== session.id) {
      clearCurrentPin();
      clearTopCheck();
      currentRequest.sessionId = session.id;
      currentRequest.messageID = null;
      currentRequest.index = -1;
      currentRequest.followEnd = true;
      currentRequest.forceFollow = false;
      currentRequest.lastAnchorIndex = -1;
      currentRequest.pinnedID = null;
    }

    const anchor = Timeline.ActiveMessage();
    let raw = -1;
    if (anchor) {
      clearTopCheck();
      raw = nearestRequestIndex(requests, turns, anchor);
      if (raw < 0) raw = lookupAnchorIndex(session, requests, anchor);
    }

    if (currentRequest.pinnedID) {
      const pinned = requests.findIndex((entry) => entry.messageID === currentRequest.pinnedID);
      if (pinned >= 0) {
        currentRequest.index = pinned;
        currentRequest.messageID = currentRequest.pinnedID;
        currentRequest.lastAnchorIndex = pinned;
        return pinned;
      }
      clearCurrentPin();
    }

    if (currentRequest.followEnd) {
      if (raw >= 0) {
        const previous = currentRequest.lastAnchorIndex;
        if (previous >= 0) {
          if (raw < previous) {
            currentRequest.followEnd = false;
            currentRequest.lastAnchorIndex = raw;
            rememberCurrent(session, requests[raw]);
            return raw;
          }
          currentRequest.lastAnchorIndex = raw;
          rememberCurrent(session, requests[newest]);
          return newest;
        }
        currentRequest.lastAnchorIndex = raw;
        if (!currentRequest.forceFollow && raw < newest) {
          currentRequest.followEnd = false;
          rememberCurrent(session, requests[raw]);
          return raw;
        }
        currentRequest.forceFollow = false;
        rememberCurrent(session, requests[newest]);
        return newest;
      }
      if (!anchor && currentRequest.lastAnchorIndex > 0) scheduleTopCheck(session);
      rememberCurrent(session, requests[newest]);
      return newest;
    }

    if (raw >= 0) {
      currentRequest.lastAnchorIndex = raw;
      if (raw === newest) {
        currentRequest.followEnd = true;
        currentRequest.forceFollow = false;
        rememberCurrent(session, requests[newest]);
        return newest;
      }
      rememberCurrent(session, requests[raw]);
      return raw;
    }

    if (!anchor) {
      if (currentRequest.lastAnchorIndex === 0) {
        rememberCurrent(session, requests[0]);
        return 0;
      }
      if (currentRequest.lastAnchorIndex > 0) scheduleTopCheck(session);
    }

    if (currentRequest.messageID) {
      const kept = requests.findIndex((entry) => entry.messageID === currentRequest.messageID);
      if (kept >= 0) {
        currentRequest.index = kept;
        return kept;
      }
    }
    rememberCurrent(session, requests[newest]);
    return newest;
  }

  /**
   * Schedules a hover preview on a state slot (`rail` or `wheel`), and marks
   * the hovered item once the configured delay has passed.
   * @param {any} slot
   * @param {string} messageID
   */
  function scheduleHover(slot, messageID) {
    slot.hoverTimer = cancelTimer(slot.hoverTimer);
    slot.hoverTarget = messageID;
    const base = Math.max(0, readPrefs().previewDelay);
    // After a wheel over the rail its dashes move under the pointer; delay an
    // accidental preview like the previous DOM rail did.
    const quiet =
      slot === rail && rail.wheelAt > 0
        ? Math.max(0, HOVER_AFTER_WHEEL_MS - (Date.now() - rail.wheelAt))
        : 0;
    const delay = Math.max(base, quiet);

    if (delay <= 0) {
      slot.hoverTarget = null;
      if (slot.hoveredID !== messageID) {
        slot.hoveredID = messageID;
        redraw();
      }
      return;
    }

    slot.hoverTimer = task.delay(delay / 1000, () => {
      slot.hoverTimer = null;
      if (disposed || slot.hoverTarget !== messageID) return;
      slot.hoverTarget = null;
      if (slot.hoveredID !== messageID) {
        slot.hoveredID = messageID;
        redraw();
      }
    });
  }

  /**
   * Shifts the rail's window by wheel steps when the pointer is over the rail.
   * One notch moves one to three dashes, clamped to the request list; the
   * manually chosen window stays until the current request changes again.
   */
  function scrollRail(event) {
    const session = Sessions.Routed();
    if (!session || disposed) return false;
    const total = rail.window.total;
    const size = rail.window.size;
    if (size <= 0 || total <= size) return false;
    const dy =
      event && typeof event.dy === "number" && Number.isFinite(event.dy) ? event.dy : 0;
    if (dy === 0) return false;
    // Rune's wheel delta is the content movement: a negative dy scrolls down
    // (like DOM's positive deltaY), which advances the request window.
    const steps = Math.max(
      1,
      Math.min(RAIL_WHEEL_MAX_STEP, Math.round(Math.abs(dy) / RAIL_WHEEL_PIXELS_PER_TICK)),
    );
    const delta = dy < 0 ? steps : -steps;
    const maxStart = Math.max(0, total - size);
    const start = clamp(rail.window.start + delta, 0, maxStart);
    rail.wheelAt = Date.now();
    rail.pointerID = null;
    clearHover(rail, null);
    if (start === rail.window.start) return false;
    rail.window = { ...rail.window, start };
    redraw();
    return true;
  }

  /**
   * Clears the hover preview of a state slot. A specific `messageID` only
   * clears when that item is the pending or shown preview, so moving between
   * ticks does not cancel the new one.
   * @param {any} slot
   * @param {string | null} [messageID]
   */
  function clearHover(slot, messageID) {
    if (messageID != null && slot.hoverTarget !== messageID && slot.hoveredID !== messageID) {
      return;
    }
    slot.hoverTimer = cancelTimer(slot.hoverTimer);
    slot.hoverTarget = null;
    if (slot.hoveredID !== null) {
      slot.hoveredID = null;
      redraw();
    }
  }

  /** Jumps the session timeline to a request, reporting the failure as a toast. */
  function jumpTo(messageID) {
    const session = Sessions.Routed();
    if (!session) return false;
    const turns = Timeline.Turns(session.id);
    const requests = readRequests(session, turns);
    const target = requests.find((entry) => entry.messageID === messageID);
    const ok = Timeline.ScrollToMessage(session.id, messageID, { highlight: true });
    if (!ok) {
      Toast.Error(I18n.T("wheel.unavailable"));
      return false;
    }
    if (target) selectRequest(session, target, requests.length - 1);
    return true;
  }

  function openWheel() {
    const p = readPrefs();
    wheel.query = "";
    wheel.follow = p.followViewport;
    wheel.selectedID = null;
    wheel.hoverTimer = cancelTimer(wheel.hoverTimer);
    wheel.hoverTarget = null;
    wheel.hoveredID = null;
    if (searchEditor.Text() !== "") searchEditor.SetText("");

    Dialog.Open("wheel");
    task.delay(0.05, () => {
      if (!disposed && Dialog.IsOpen("wheel")) searchEditor.Focus();
    });
  }

  function resetWheel() {
    wheel.hoverTimer = cancelTimer(wheel.hoverTimer);
    wheel.hoverTarget = null;
    wheel.hoveredID = null;
    wheel.query = "";
    wheel.selectedID = null;
    if (searchEditor.Text() !== "") searchEditor.SetText("");
    redraw();
  }

  /**
   * The request the wheel would act on. While following, the request at the
   * timeline anchor wins when the filter shows it; otherwise the first match
   * of a search (or the newest request with no search) is selected.
   */
  function effectiveSelectedID(filtered, currentID) {
    if (filtered.length === 0) return null;

    let id = wheel.selectedID;
    if (wheel.follow) {
      id =
        currentID && filtered.some((entry) => entry.messageID === currentID) ? currentID : null;
    }
    if (id && filtered.some((entry) => entry.messageID === id)) return id;
    return wheel.query.trim() ? filtered[0].messageID : filtered[filtered.length - 1].messageID;
  }

  function computeWheel() {
    const session = Sessions.Routed();
    const turns = session ? Timeline.Turns(session.id) : [];
    const requests = readRequests(session, turns);
    const filtered = filterRequests(requests, wheel.query);
    const currentIndex = resolveCurrentIndex(session, turns, requests);
    const currentID = currentIndex >= 0 ? requests[currentIndex].messageID : null;
    const selectedID = effectiveSelectedID(filtered, currentID);
    const selected = selectedID
      ? filtered.find((entry) => entry.messageID === selectedID) ?? null
      : null;
    const hovered =
      wheel.hoveredID != null
        ? filtered.find((entry) => entry.messageID === wheel.hoveredID) ?? null
        : null;
    const limit = readPrefs().limit;
    const selectedIndex = selected ? filtered.indexOf(selected) : 0;
    const maxStart = Math.max(0, filtered.length - limit);
    const start = clamp(selectedIndex - Math.floor(limit / 2), 0, maxStart);

    return {
      session,
      requests,
      filtered,
      currentID,
      selectedID,
      selected,
      preview: hovered ?? selected,
      limit,
      start,
      visible: filtered.slice(start, start + limit),
      narrow: Layout.Narrow(),
      quotable: Composer.Quotable(),
    };
  }

  function moveWheelTo(index, preset) {
    const data = preset || computeWheel();
    if (data.filtered.length === 0) return;
    const target = data.filtered[clamp(index, 0, data.filtered.length - 1)];
    if (!target) return;
    wheel.follow = false;
    wheel.selectedID = target.messageID;
    redraw();
  }

  function moveWheel(delta) {
    const data = computeWheel();
    if (data.filtered.length === 0) return;
    const index = data.selected ? data.filtered.indexOf(data.selected) : 0;
    moveWheelTo(index + delta, data);
  }

  function revealEntry(entry) {
    if (!entry || !jumpTo(entry.messageID)) return false;
    wheel.follow = true;
    return true;
  }

  function revealSelected() {
    const data = computeWheel();
    if (!data.selected) return;
    if (revealEntry(data.selected)) Dialog.Close();
  }

  /** A click selects the row and jumps to it, closing the wheel on success. */
  function pressRow(entry) {
    wheel.follow = false;
    wheel.selectedID = entry.messageID;
    if (revealEntry(entry)) Dialog.Close();
    else redraw();
  }

  function quoteSelected() {
    const data = computeWheel();
    const entry = data.selected;
    if (!entry || !Composer.Quotable()) {
      Toast.Error(I18n.T("wheel.quoteUnavailable"));
      return;
    }
    Composer.AttachQuote({
      text: entry.text,
      label: I18n.T("wheel.sourceLabel"),
      source: I18n.T("wheel.sourceSubject"),
      messageId: entry.messageID,
      focus: true,
    });
    Dialog.Close();
  }

  /** Routes a key name (frame `onKey` or field `KeyPressed`) to a wheel action. */
  function handleWheelKey(raw) {
    const key = String(raw || "").toLowerCase();
    const limit = readPrefs().limit;
    switch (key) {
      case "arrowup":
        moveWheel(-1);
        return true;
      case "arrowdown":
        moveWheel(1);
        return true;
      case "pageup":
        moveWheel(-limit);
        return true;
      case "pagedown":
        moveWheel(limit);
        return true;
      case "home":
        moveWheelTo(0);
        return true;
      case "end":
        moveWheelTo(Number.MAX_SAFE_INTEGER);
        return true;
      case "enter":
        revealSelected();
        return true;
      case "mod+enter":
      case "ctrl+enter":
      case "cmd+enter":
      case "meta+enter":
        quoteSelected();
        return true;
      case "escape":
        Dialog.Close();
        return true;
      default:
        return false;
    }
  }

  // The search field hands its navigation keys to the editor's KeyPressed
  // signal instead of moving the caret, and submits on Enter.
  searchEditor.Changed.Connect((text) => {
    if (wheel.query === text) return;
    wheel.query = text;
    redraw();
  });
  searchEditor.Submitted.Connect(() => {
    if (!Dialog.IsOpen("wheel")) return;
    revealSelected();
  });
  searchEditor.KeyPressed.Connect((key) => {
    if (!Dialog.IsOpen("wheel")) return;
    handleWheelKey(key);
  });

  /** Whether the user asked for reduced motion (animations land at once). */
  function railReducedMotion() {
    try {
      return !!(
        AppService &&
        typeof AppService.ReducedMotion === "function" &&
        AppService.ReducedMotion()
      );
    } catch {
      return false;
    }
  }

  /** One coordinate of a CSS cubic-bezier curve at parameter `u`. */
  function cubicCoord(u, p1, p2) {
    const inverse = 1 - u;
    return (
      3 * inverse * inverse * u * p1 +
      3 * inverse * u * u * p2 +
      u * u * u
    );
  }

  /** CSS `cubic-bezier(x1, y1, x2, y2)` progress for normalized time `t`. */
  function cubicBezier(t, x1, y1, x2, y2) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let low = 0;
    let high = 1;
    let u = t;
    for (let step = 0; step < 12; step++) {
      const x = cubicCoord(u, x1, x2);
      if (Math.abs(x - t) < 0.0001) break;
      if (x < t) low = u;
      else high = u;
      u = (low + high) / 2;
    }
    return cubicCoord(u, y1, y2);
  }

  /** The previous track transition: 200ms cubic-bezier(0.2, 0.8, 0.2, 1). */
  function railTrackEase(t) {
    return cubicBezier(t, 0.2, 0.8, 0.2, 1);
  }

  /** The previous dash/opacity transition: 120ms ease (cubic-bezier(0.25, 0.1, 0.25, 1)). */
  function railEase(t) {
    return cubicBezier(t, 0.25, 0.1, 0.25, 1);
  }

  /** Cancels the pending animation frame, if any. */
  function cancelRailFrame() {
    rail.motion.timer = cancelTimer(rail.motion.timer);
  }

  /**
   * Drops running rail motion so the next mount/draw starts at its final pose:
   * the previous DOM rail also appeared already in place, without sliding in.
   */
  function resetRailMotion() {
    cancelRailFrame();
    const motion = rail.motion;
    motion.trackReady = false;
    motion.track = { value: 0, from: 0, to: 0, startedAt: 0, active: false };
    motion.dashReady = false;
    motion.dashes = new Map();
    motion.activeDashes = new Set();
    motion.lastTotal = 0;
    motion.panel = {
      value: RAIL_OPACITY,
      from: RAIL_OPACITY,
      to: RAIL_OPACITY,
      startedAt: 0,
      active: false,
    };
  }

  /** Schedules the next explicit animation frame. */
  function ensureRailFrame() {
    if (disposed || rail.motion.timer) return;
    rail.motion.timer = task.delay(RAIL_FRAME_SEC, stepRailMotion);
  }

  /**
   * One frame of explicit interpolation. The host's `offset` spring and layout
   * animation are not relied on here: dashes are positioned and sized from
   * these numbers on every redraw, so the slide has the same duration and
   * curve as the previous CSS `transition` on every host build.
   */
  function stepRailMotion() {
    const motion = rail.motion;
    motion.timer = null;
    if (disposed) return;
    const now = Date.now();
    let active = false;

    const track = motion.track;
    if (track.active) {
      const t = clamp((now - track.startedAt) / RAIL_TRACK_MOTION_MS, 0, 1);
      track.value = track.from + (track.to - track.from) * railTrackEase(t);
      if (t >= 1) {
        track.value = track.to;
        track.active = false;
      } else {
        active = true;
      }
    }

    for (const id of Array.from(motion.activeDashes)) {
      const dash = motion.dashes.get(id);
      if (!dash || !dash.active) {
        motion.activeDashes.delete(id);
        continue;
      }
      const t = clamp((now - dash.startedAt) / RAIL_DASH_MOTION_MS, 0, 1);
      const progress = railEase(t);
      dash.w = dash.fromW + (dash.toW - dash.fromW) * progress;
      dash.o = dash.fromO + (dash.toO - dash.fromO) * progress;
      if (t >= 1) {
        dash.w = dash.toW;
        dash.o = dash.toO;
        dash.active = false;
        motion.activeDashes.delete(id);
        if (dash.toW === RAIL_DASH_WIDTH && dash.toO === RAIL_DASH_OPACITY) {
          motion.dashes.delete(id);
        }
      } else {
        active = true;
      }
    }

    const panel = motion.panel;
    if (panel.active) {
      const t = clamp((now - panel.startedAt) / RAIL_PANEL_MOTION_MS, 0, 1);
      panel.value = panel.from + (panel.to - panel.from) * railEase(t);
      if (t >= 1) {
        panel.value = panel.to;
        panel.active = false;
      } else {
        active = true;
      }
    }

    redraw();
    if (active && !disposed) ensureRailFrame();
  }

  /**
   * Moves the visual track toward the window's target `start`. Retargeting
   * mid-flight starts from the currently drawn value, like an interrupted CSS
   * transition; the first mount and reduced motion snap straight to target.
   */
  function syncRailTrack(start) {
    const motion = rail.motion;
    const track = motion.track;
    if (!motion.trackReady || railReducedMotion()) {
      motion.trackReady = true;
      track.value = start;
      track.from = start;
      track.to = start;
      track.active = false;
      return start;
    }
    if (track.to !== start) {
      track.from = track.value;
      track.to = start;
      track.startedAt = Date.now();
      track.active = Math.abs(start - track.value) > 0.0001;
      if (track.active) ensureRailFrame();
      else track.value = start;
    }
    return track.value;
  }

  /** The dash's target size/opacity for its position in the list. */
  function dashTarget(entry, index, currentIndex) {
    if (index === currentIndex) {
      return { w: RAIL_DASH_CURRENT_WIDTH, o: RAIL_DASH_CURRENT_OPACITY };
    }
    if (entry.messageID === rail.hoveredID || entry.messageID === rail.pointerID) {
      return { w: RAIL_DASH_HOVER_WIDTH, o: RAIL_DASH_HOVER_OPACITY };
    }
    return { w: RAIL_DASH_WIDTH, o: RAIL_DASH_OPACITY };
  }

  /**
   * Keeps the animating dash states in step with the current, previewed and
   * pointer-hovered ticks. Only ticks away from their resting pose (or moving
   * back to it) hold a state entry, so a long session does not allocate one
   * per request on every frame.
   */
  function syncRailDashes(requests, currentIndex) {
    const motion = rail.motion;
    const reduced = railReducedMotion();
    const initial = !motion.dashReady;

    if (motion.lastTotal !== requests.length) {
      if (motion.dashes.size > 0) {
        const ids = new Set(requests.map((entry) => entry.messageID));
        for (const id of Array.from(motion.dashes.keys())) {
          if (ids.has(id)) continue;
          motion.dashes.delete(id);
          motion.activeDashes.delete(id);
        }
      }
      motion.lastTotal = requests.length;
    }

    for (let index = 0; index < requests.length; index++) {
      const entry = requests[index];
      const id = entry.messageID;
      const target = dashTarget(entry, index, currentIndex);
      const resting =
        target.w === RAIL_DASH_WIDTH && target.o === RAIL_DASH_OPACITY;
      const dash = motion.dashes.get(id);

      if (!dash) {
        if (resting) continue;
        if (initial || reduced) {
          motion.dashes.set(id, {
            w: target.w,
            o: target.o,
            fromW: target.w,
            toW: target.w,
            fromO: target.o,
            toO: target.o,
            startedAt: 0,
            active: false,
          });
        } else {
          motion.dashes.set(id, {
            w: RAIL_DASH_WIDTH,
            o: RAIL_DASH_OPACITY,
            fromW: RAIL_DASH_WIDTH,
            toW: target.w,
            fromO: RAIL_DASH_OPACITY,
            toO: target.o,
            startedAt: Date.now(),
            active: true,
          });
          motion.activeDashes.add(id);
          ensureRailFrame();
        }
        continue;
      }

      if (dash.toW === target.w && dash.toO === target.o) {
        if (reduced && dash.active) {
          dash.w = dash.toW;
          dash.o = dash.toO;
          dash.active = false;
          motion.activeDashes.delete(id);
        }
        continue;
      }

      dash.fromW = dash.w;
      dash.fromO = dash.o;
      dash.toW = target.w;
      dash.toO = target.o;
      dash.startedAt = Date.now();
      dash.active =
        !reduced && (Math.abs(target.w - dash.w) > 0.001 || Math.abs(target.o - dash.o) > 0.001);
      if (dash.active) {
        motion.activeDashes.add(id);
        ensureRailFrame();
      } else {
        dash.w = target.w;
        dash.o = target.o;
        motion.activeDashes.delete(id);
      }
      if (resting && !dash.active) motion.dashes.delete(id);
    }

    motion.dashReady = true;
  }

  /** Animates the rail's opacity toward hovered or resting, like the old CSS. */
  function syncRailPanel() {
    const panel = rail.motion.panel;
    const target = rail.panelHovered ? RAIL_OPACITY_HOVER : RAIL_OPACITY;
    if (panel.to === target) return panel.value;
    panel.from = panel.value;
    panel.to = target;
    panel.startedAt = Date.now();
    panel.active = !railReducedMotion() && Math.abs(target - panel.value) > 0.001;
    if (panel.active) ensureRailFrame();
    else panel.value = target;
    return panel.value;
  }

  /**
   * The rail's sliding window over the request dashes. It follows the current
   * request with an edge margin, so walking the timeline slides the window
   * instead of moving the highlight to a border.
   */
  function followWindow(index, size, total) {
    const maxStart = Math.max(0, total - size);
    const prev = rail.window;
    let start = clamp(prev.start, 0, maxStart);
    const sameList = prev.size === size && prev.total === total;

    if (prev.index !== index || !sameList) {
      const margin = Math.min(RAIL_EDGE_MARGIN, Math.floor((size - 1) / 2));
      if (index < start + margin) start = index - margin;
      else if (index > start + size - 1 - margin) start = index - (size - 1 - margin);
      start = clamp(start, 0, maxStart);
    }

    rail.window = { index, size, total, start };
    return start;
  }

  /** The current window route, when the host reports it (since 1.22). */
  function appRoute() {
    try {
      return AppService && typeof AppService.Route === "function" ? AppService.Route() : null;
    } catch {
      return null;
    }
  }

  /** The rail belongs to a session route only, not Settings or other pages. */
  function railRouteVisible() {
    const route = appRoute();
    if (!route || typeof route.kind !== "string") return true;
    return route.kind === "session";
  }

  function computeRail(props) {
    const session = Sessions.Routed();
    if (!session || !railRouteVisible()) {
      resetRailMotion();
      return null;
    }
    if (Layout.Narrow() || Layout.RegionOpen(session.id)) {
      resetRailMotion();
      return null;
    }

    const turns = Timeline.Turns(session.id);
    const requests = readRequests(session, turns);
    if (requests.length === 0) {
      resetRailMotion();
      return null;
    }

    const currentIndex = Math.max(0, resolveCurrentIndex(session, turns, requests));
    const size = Math.min(RAIL_MAX_TICKS, requests.length);
    const start = followWindow(currentIndex, size, requests.length);
    // Draw the track and dashes from explicit per-frame values: native offset
    // springs and layout animation are not reliable inside plugin overlays.
    const visualStart = syncRailTrack(start);
    syncRailDashes(requests, currentIndex);
    const panelOpacity = syncRailPanel();
    const preview =
      rail.hoveredID != null
        ? requests.find((entry) => entry.messageID === rail.hoveredID) ?? null
        : null;

    // Center the rail vertically using the overlay height the slot reports.
    const windowHeight =
      props && typeof props.height === "number" && props.height > 0 ? props.height : 720;
    const ticksHeight = size * RAIL_TICK_STEP - 2;
    const estimated = 12 + ticksHeight + 24 + 4 * 6 + 12;
    const top = Math.max(8, Math.round(windowHeight / 2 - estimated / 2));

    return {
      requests,
      currentIndex,
      start,
      visualStart,
      dashes: rail.motion.dashes,
      panelOpacity,
      highlightedID: rail.pointerID ?? rail.hoveredID,
      size,
      hoveredID: rail.hoveredID,
      preview,
      top,
    };
  }

  const env = {
    I18n,
    searchEditor,
    jumpTo,
    openWheel,
    scrollRail,
    hoverPanel: (entered) => {
      if (rail.panelHovered === entered) return;
      rail.panelHovered = entered;
      redraw();
    },
    hoverRail: (messageID, entered) => {
      const previous = rail.pointerID;
      if (entered) {
        rail.pointerID = messageID;
        scheduleHover(rail, messageID);
      } else {
        if (rail.pointerID === messageID) rail.pointerID = null;
        clearHover(rail, messageID);
      }
      if (rail.pointerID !== previous) redraw();
    },
    hoverRow: (messageID, entered) => {
      if (entered) scheduleHover(wheel, messageID);
      else clearHover(wheel, messageID);
    },
    pressRow,
    revealSelected,
    quoteSelected,
    onWheelKey: (event) => handleWheelKey(event.keyName),
  };

  /**
   * Everything whose change must rebuild the memoized trees: plugin state
   * (`changed`), locale, preferences, the routed session, the timeline
   * anchor, layout width/region and composer quotability.
   */
  function versionKey() {
    const session = Sessions.Routed();
    const activeMessage = Timeline.ActiveMessage();
    const narrow = Layout.Narrow();
    const regionOpen = session ? Layout.RegionOpen(session.id) : false;
    const quotable = Composer.Quotable();
    const route = appRoute();
    return [
      changed.Version(),
      I18n.Locale().id,
      prefs.Version(),
      session ? session.id : "",
      activeMessage || "",
      narrow ? "narrow" : "wide",
      regionOpen ? "region" : "no-region",
      quotable ? "quotable" : "locked",
      route && typeof route.kind === "string" ? route.kind : "",
    ].join("|");
  }

  ctx.AddSlot({
    id: "rail",
    at: "window.overlay",
    order: 100,
    render: (view, props) => {
      const version = versionKey();
      return view.Memo("prompt-rail-overlay", version, () => {
        const data = computeRail(props);
        return data ? views.rail(data, env) : null;
      });
    },
  });

  ctx.AddDialog({
    id: "wheel",
    title: I18n.T("wheel.title"),
    size: "large",
    render: (view) => {
      const version = versionKey();
      return view.Memo("prompt-rail-wheel", version, () => views.wheel(computeWheel(), env));
    },
    onDismiss: resetWheel,
  });

  /** @type {Contribution[]} */
  let commandContributions = [];

  function registerCommands() {
    for (const contribution of commandContributions) contribution.Withdraw();
    commandContributions = [
      ctx.AddCommand({
        id: "toggle",
        title: I18n.T("command.toggle"),
        description: I18n.T("command.toggle.description"),
        group: I18n.T("group"),
        section: "navigation",
        slash: { name: "rail" },
        requiresSession: true,
        enabled: () => Sessions.Routed() != null,
        run: () => {
          if (!Sessions.Routed()) return;
          openWheel();
        },
      }),
      ctx.AddCommand({
        id: "debug.inspect",
        title: I18n.T("command.debug"),
        group: I18n.T("group"),
        section: "session",
        requiresSession: true,
        enabled: () => Sessions.Routed() != null,
        run: () => inspect(),
      }),
    ];
  }

  function inspect() {
    const session = Sessions.Routed();
    const turns = session ? Timeline.Turns(session.id) : [];
    const requests = readRequests(session, turns);
    const activeMessage = Timeline.ActiveMessage();
    const currentIndex = resolveCurrentIndex(session, turns, requests);
    const payload = {
      plugin: ctx.id,
      contract: ctx.contract,
      session: session ? session.id : null,
      requests: requests.length,
      turns: turns.length,
      activeMessage: activeMessage ?? null,
      currentRequest: currentIndex >= 0 ? requests[currentIndex].messageID : null,
      currentIndex,
      firstRequests: requests.slice(0, 10).map((entry) => entry.messageID),
      history: {
        cached: cache.entries.length,
        full: cache.full,
        loading: cache.loading,
        failures: cache.failures,
        error: cache.error,
      },
      layout: {
        narrow: Layout.Narrow(),
        regionOpen: session ? Layout.RegionOpen(session.id) : false,
      },
      prefs: prefs.Get(),
      composer: {
        active: Composer.Active(),
        quotable: Composer.Quotable(),
      },
      wheel: {
        open: Dialog.IsOpen("wheel"),
        query: wheel.query,
        follow: wheel.follow,
      },
    };
    void Dialog.AlertAsync({
      title: I18n.T("debug.title"),
      body: JSON.stringify(payload, null, 2),
    });
  }

  registerCommands();

  Timeline.Changed.Connect(() => {
    const session = Sessions.Routed();
    redraw();
    if (session) maybeRefresh(session, Timeline.Turns(session.id));
  });
  Timeline.ActiveMessageChanged.Connect(() => {
    const session = Sessions.Routed();
    if (session) {
      const turns = Timeline.Turns(session.id);
      const requests = readRequests(session, turns);
      if (requests.length > 0) resolveCurrentIndex(session, turns, requests);
    }
    redraw();
  });
  Composer.Submitted.Connect((event) => {
    const session = Sessions.Routed();
    if (!session) return;
    if (event && typeof event.sessionId === "string" && event.sessionId && event.sessionId !== session.id) {
      return;
    }
    followNewest(session);
    scheduleRefresh(session, 0.4);
  });
  Server.Connected.Connect((connected) => {
    if (!connected) return;
    const session = Sessions.Routed();
    if (session) startRequestLoad(session);
  });
  Sessions.RoutedChanged.Connect((next) => {
    rail.window = { index: -1, size: 0, total: 0, start: 0 };
    rail.pointerID = null;
    rail.panelHovered = false;
    resetRailMotion();
    clearHover(rail, null);
    resetWheel();
    activateSession(next ?? Sessions.Routed());
    redraw();
  });
  prefs.Changed.Connect(() => redraw());
  I18n.Changed.Connect(() => {
    registerCommands();
    redraw();
  });
  if (
    AppService &&
    AppService.ReducedMotionChanged &&
    typeof AppService.ReducedMotionChanged.Connect === "function"
  ) {
    AppService.ReducedMotionChanged.Connect(() => redraw());
  }
  if (
    AppService &&
    AppService.RouteChanged &&
    typeof AppService.RouteChanged.Connect === "function"
  ) {
    AppService.RouteChanged.Connect(() => redraw());
  }

  ctx.Disposing.Connect(() => {
    disposed = true;
    cache.gen += 1;
    cancelRailFrame();
    rail.hoverTimer = cancelTimer(rail.hoverTimer);
    wheel.hoverTimer = cancelTimer(wheel.hoverTimer);
    cache.refreshTimer = cancelTimer(cache.refreshTimer);
    cache.retryTimer = cancelTimer(cache.retryTimer);
    currentRequest.pinTimer = cancelTimer(currentRequest.pinTimer);
    currentRequest.topTimer = cancelTimer(currentRequest.topTimer);
    anchorLookup.timer = cancelTimer(anchorLookup.timer);
    anchorLookup.gen += 1;
  });

  // A window can mount with a session already routed; start its history read
  // without waiting for the first route or timeline event.
  activateSession(Sessions.Routed());
});
