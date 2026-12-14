import { Plugin, Slot, Style } from "@opencode/plugin/gui"
import { registerCommands } from "./gui/commands"
import { definition } from "./gui/definition"
import { RequestRail } from "./gui/rail/Rail"
import css from "./gui/styles.css?inline"

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(Style, css)
  ctx.add(Slot, { at: "window.bottom", render: () => <RequestRail /> })
  registerCommands(ctx)
}

export default Plugin.define({
  ...definition,
  setup,
})
