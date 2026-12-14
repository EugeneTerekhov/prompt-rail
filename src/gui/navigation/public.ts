import type { Context } from "@opencode/plugin/gui"
import type { Navigator } from "./types"

/**
 * The shape a future public navigation API would have. Nothing in
 * `@opencode/plugin/gui` 2.5.x provides it, so this adapter stays inactive
 * until the SDK ships one. We never guess the ids of the app's own commands:
 * those are explicitly documented as unstable.
 */
interface PublicNavigation {
  current(): string | undefined
  reveal(messageID: string): boolean
  subscribe?(listener: (messageID: string | undefined) => void): () => void
}

function safely<Value>(run: () => Value): Value | undefined {
  try {
    return run()
  } catch {
    return undefined
  }
}

/** Uses a public navigation API when the running app exposes one. */
export function publicNavigator(ctx: Context): Navigator | undefined {
  const navigation = (ctx as Context & { readonly navigation?: PublicNavigation }).navigation
  if (
    !navigation ||
    typeof navigation.current !== "function" ||
    typeof navigation.reveal !== "function"
  ) {
    return undefined
  }

  return {
    kind: "public",
    configure() {},
    current: () => safely(() => navigation.current()),
    anchor: () => safely(() => navigation.current()),
    atEnd: () => false,
    reveal: (messageID) => safely(() => navigation.reveal(messageID)) ?? false,
    subscribe(listener) {
      if (!navigation.subscribe) return () => {}
      const stop = safely(() => navigation.subscribe?.(listener))
      return typeof stop === "function" ? stop : () => {}
    },
  }
}
