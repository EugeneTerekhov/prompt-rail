import type { Navigator } from "./types"

/** A navigator for when neither the public API nor the DOM is available. */
export function noopNavigator(): Navigator {
  return {
    kind: "none",
    configure() {},
    current: () => undefined,
    anchor: () => undefined,
    atEnd: () => false,
    reveal: () => false,
    subscribe: () => () => {},
  }
}
