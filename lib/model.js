// Pure helpers shared by the rail and the wheel: timeline turns or server
// messages in, request entries out, plus the merge, filter and date keys the
// views use. No host services.

/** The first non-empty line of a request, trimmed for a list row. */
function firstLine(text) {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  );
}

function makeEntry(messageID, text, createdAt, attachments) {
  const title = firstLine(text) || attachments[0] || "";
  return {
    messageID,
    index: 0,
    text,
    title,
    createdAt,
    attachments,
  };
}

/** Recomputes the 1-based positions after a list was merged or reordered. */
function normalizeRequests(entries) {
  return entries.map((entry, position) => ({
    ...entry,
    index: position + 1,
  }));
}

/**
 * Pulls the user turns out of the session timeline, in order. Assistant turns
 * are skipped. Timeline turn summaries carry no attachment labels, so local
 * entries have an empty `attachments` list; the full-history request load
 * replaces them with entries that do.
 */
function toRequestEntries(turns) {
  const entries = [];
  const list = Array.isArray(turns) ? turns : [];

  for (const turn of list) {
    if (!turn || turn.role !== "user") continue;
    if (typeof turn.messageId !== "string" || turn.messageId === "") continue;

    const text = typeof turn.text === "string" ? turn.text : "";
    const createdAt = typeof turn.timestamp === "number" ? turn.timestamp : 0;
    entries.push(makeEntry(turn.messageId, text, createdAt, []));
  }

  return normalizeRequests(entries);
}

function attachmentLabels(message) {
  const files = Array.isArray(message.files) ? message.files : [];
  const agents = Array.isArray(message.agents) ? message.agents : [];
  const skills = Array.isArray(message.skills) ? message.skills : [];
  const labels = [
    ...files.map((file) => (file && (file.name || file.mime)) || ""),
    ...agents.map((agent) => (agent && agent.name ? `@${agent.name}` : "")),
    ...skills.map((skill) => (skill && skill.name ? `/${skill.name}` : "")),
  ];
  return labels.filter((label) => typeof label === "string" && label.length > 0);
}

/**
 * Turns user message records from the server's `/api/session/:id/message`
 * endpoint into request entries, including file, agent and skill attachment
 * labels. Non-user message types are ignored.
 */
function toRequestEntriesFromMessages(messages) {
  const entries = [];
  const list = Array.isArray(messages) ? messages : [];

  for (const message of list) {
    if (!message || message.type !== "user") continue;
    if (typeof message.id !== "string" || message.id === "") continue;

    const text = typeof message.text === "string" ? message.text : "";
    const createdAt =
      message.time && typeof message.time.created === "number" ? message.time.created : 0;
    entries.push(makeEntry(message.id, text, createdAt, attachmentLabels(message)));
  }

  return normalizeRequests(entries);
}

/**
 * Adds local requests that the cached server list does not know yet. Full
 * server lists are authoritative and ordered, so a local entry already in the
 * cache is skipped and an older local entry (a page the partial preload did not
 * include yet) is not appended out of order; only newer requests are added.
 */
function mergeRequests(base, extra) {
  const primary = Array.isArray(base) ? base : [];
  const local = Array.isArray(extra) ? extra : [];
  if (primary.length === 0) return normalizeRequests(local.slice());

  const seen = new Set(primary.map((entry) => entry.messageID));
  const lastCreated = primary[primary.length - 1].createdAt;
  const merged = primary.slice();

  for (const entry of local) {
    if (seen.has(entry.messageID)) continue;
    if (entry.createdAt !== 0 && lastCreated !== 0 && entry.createdAt < lastCreated) continue;
    seen.add(entry.messageID);
    merged.push(entry);
  }

  return normalizeRequests(merged);
}

/**
 * The index of the request nearest to an anchor message. A user anchor is
 * matched directly against the request list (which may hold history the
 * loaded transcript does not); otherwise the loaded turns are searched
 * backwards, so an assistant step maps to the request that owns it. When the
 * anchor says nothing about a request (empty, or a row with no message id such
 * as the top notice), -1 is returned so the caller can keep its own position.
 */
function nearestRequestIndex(requests, turns, anchorMessageID) {
  if (requests.length === 0) return -1;
  if (!anchorMessageID) return -1;

  const direct = requests.findIndex((request) => request.messageID === anchorMessageID);
  if (direct >= 0) return direct;

  const list = Array.isArray(turns) ? turns : [];
  const anchor = list.findIndex((turn) => turn && turn.messageId === anchorMessageID);
  if (anchor < 0) return -1;

  for (let position = anchor; position >= 0; position--) {
    const turn = list[position];
    if (!turn || turn.role !== "user") continue;
    const index = requests.findIndex((request) => request.messageID === turn.messageId);
    if (index >= 0) return index;
  }

  // The anchor is a non-user turn whose request sits before the loaded page.
  // Its timestamp locates the owning request in the full history; without a
  // timestamp report the anchor as unmapped so the caller can look up the
  // message on the server instead of guessing the first request.
  const anchorTurn = list[anchor];
  const anchorTime =
    anchorTurn && typeof anchorTurn.timestamp === "number" ? anchorTurn.timestamp : 0;
  if (anchorTime > 0) {
    const byTime = requestIndexAtTime(requests, anchorTime);
    return byTime >= 0 ? byTime : 0;
  }

  return -1;
}

/** The latest request created at or before `timestamp` (epoch milliseconds). */
function requestIndexAtTime(requests, timestamp) {
  if (!(typeof timestamp === "number" && timestamp > 0)) return -1;
  const list = Array.isArray(requests) ? requests : [];
  for (let index = list.length - 1; index >= 0; index--) {
    const created = list[index].createdAt;
    if (created > 0 && created <= timestamp) return index;
  }
  return -1;
}

/** Case-insensitive filter over the request text, attachments and 1-based index. */
function filterRequests(requests, query) {
  const needle = String(query || "")
    .trim()
    .toLocaleLowerCase();
  if (!needle) return requests.slice();

  return requests.filter(
    (request) =>
      request.text.toLocaleLowerCase().includes(needle) ||
      request.attachments.some((attachment) => attachment.toLocaleLowerCase().includes(needle)) ||
      String(request.index) === needle,
  );
}

/** A stable day key, for date separators in the list. */
function dateKey(timestamp) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

module.exports = {
  toRequestEntries,
  toRequestEntriesFromMessages,
  mergeRequests,
  nearestRequestIndex,
  requestIndexAtTime,
  filterRequests,
  dateKey,
  clamp,
};
