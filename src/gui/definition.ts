import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"
import { en } from "./i18n/en"
import { ru } from "./i18n/ru"

export const PrefsSchema = Schema.Struct({
  limit: Schema.Number,
  followViewport: Schema.Boolean,
  previewDelay: Schema.Number,
})

/**
 * Declarations shared by the plugin entry and every setup written in its own file.
 * `prefs` is the only persisted state: how many requests the wheel shows, whether
 * it follows the timeline viewport, and how long a hover waits before a preview.
 */
export const definition = Plugin.define({
  stores: {
    prefs: Store.global(PrefsSchema, {
      limit: 8,
      followViewport: true,
      previewDelay: 120,
    }),
  },
  i18n: { en, ru },
})
