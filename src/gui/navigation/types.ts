/** What the wheel knows about the mounted session, handed to a navigator. */
export interface NavigatorContext {
  readonly sessionID: string
  /** Every loaded message id, in timeline order. */
  readonly messageIDs: readonly string[]
  /** The session's user requests (prompts), in timeline order. */
  readonly requestIDs: readonly string[]
}

/**
 * Where in the timeline the user currently is, and how to move there.
 * Implementations are best-effort: every method returns a safe default
 * instead of throwing when the underlying capability is missing.
 */
export interface Navigator {
  readonly kind: "public" | "dom" | "none"
  /** Updates the session the navigator works on. */
  configure(context: NavigatorContext): void
  /** The message at the top of the viewport, if it can be found. */
  current(): string | undefined
  /**
   * The prompt the app's own next/previous navigation starts from: the raw
   * prompt in view, even while the newest turn is followed. Unlike `current`,
   * a followed end does not force it to the last request, because the app
   * itself does not force it either.
   */
  anchor(): string | undefined
  /** The viewport shows the newest content (the app follows the latest turn). */
  atEnd(): boolean
  /** Scrolls the timeline to a mounted message. Returns false when that is impossible. */
  reveal(messageID: string): boolean
  /** Follows viewport changes; returns an unsubscribe function. */
  subscribe(listener: (messageID: string | undefined) => void): () => void
}
