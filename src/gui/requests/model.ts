import type { SessionMessageInfo } from "@opencode/client/promise"

/** One user request, normalized for the wheel. */
export interface RequestEntry {
  /** The server message id: the stable key, and the anchor the timeline uses. */
  readonly messageID: string
  /** 1-based position among the session's user requests. */
  readonly index: number
  /** The full text of the request. */
  readonly text: string
  /** A one-line form of the text, for a row. */
  readonly title: string
  readonly createdAt: number
  /** Human-readable labels of files, agents and skills attached to the request. */
  readonly attachments: readonly string[]
}

function firstLine(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? ""
}

/**
 * Pulls the user messages out of a session's message list, in order.
 * Everything else (assistant steps, system and synthetic messages) is skipped.
 */
export function toRequestEntries(messages: readonly SessionMessageInfo[]): RequestEntry[] {
  const entries: RequestEntry[] = []

  for (const message of messages) {
    if (message.type !== "user") continue

    const text = message.text ?? ""
    const attachments = [
      ...(message.files ?? []).map((file) => file.name ?? file.mime),
      ...(message.agents ?? []).map((agent) => `@${agent.name}`),
      ...(message.skills ?? []).map((skill) => `/${skill.name}`),
    ]

    entries.push({
      messageID: message.id,
      index: entries.length + 1,
      text,
      title: firstLine(text) || attachments[0] || "",
      createdAt: message.time.created,
      attachments,
    })
  }

  return entries
}

/**
 * The index of the request nearest to an anchor message, searching backwards:
 * the request being answered when the anchor is an assistant step, the request
 * itself when it is a user message, and the first request when the anchor sits
 * above every request.
 */
export function nearestRequestIndex(
  requests: readonly RequestEntry[],
  messages: readonly SessionMessageInfo[],
  anchorMessageID: string | undefined,
): number {
  if (requests.length === 0) return -1
  if (!anchorMessageID) return requests.length - 1

  const anchor = messages.findIndex((message) => message.id === anchorMessageID)
  if (anchor < 0) return requests.length - 1

  for (let position = anchor; position >= 0; position--) {
    const message = messages[position]
    if (!message || message.type !== "user") continue
    const index = requests.findIndex((request) => request.messageID === message.id)
    if (index >= 0) return index
  }

  return 0
}

/**
 * Whether two request lists are the same prompts. Assistant output streams
 * constantly, but user prompts do not change once sent, so a memo can keep its
 * old list (and its rendered rows) while only assistant content arrives.
 */
export function sameRequests(a: readonly RequestEntry[], b: readonly RequestEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.messageID === b[index]?.messageID)
}

/** Case-insensitive filter over the request text, attachments and 1-based index. */
export function filterRequests(requests: readonly RequestEntry[], query: string): RequestEntry[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return requests.slice()

  return requests.filter(
    (request) =>
      request.text.toLocaleLowerCase().includes(needle) ||
      request.attachments.some((attachment) => attachment.toLocaleLowerCase().includes(needle)) ||
      String(request.index) === needle,
  )
}

/** A stable day key, for date separators in the list. */
export function dateKey(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

/** Formats a request's day for a separator, in the app's locale. */
export function formatDay(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(
    new Date(timestamp),
  )
}
