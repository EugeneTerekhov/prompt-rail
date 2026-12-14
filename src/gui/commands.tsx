import { Command, type SetupContext } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { createNavigator, probeTimeline } from "./navigation"
import { toRequestEntries } from "./requests/model"
import { Wheel } from "./wheel/Wheel"

/** Registers the plugin's palette, keybind and diagnostics commands. */
export function registerCommands(ctx: SetupContext<typeof definition>): void {
  let open: { close(): void } | undefined

  ctx.add(Command, (): Command => ({
    id: "toggle",
    title: ctx.t("command.toggle"),
    description: ctx.t("command.toggle.description"),
    group: ctx.t("group"),
    section: "navigation",
    bind: "mod+alt+r",
    slash: { name: "rail" },
    enabled: !!ctx.sessions.current(),
    run: () => {
      if (!ctx.sessions.current()) return
      open?.close()
      open = ctx.dialogs.open((dialog) => <Wheel onClose={dialog.close} />)
    },
  }))

  ctx.add(Command, (): Command => ({
    id: "debug.inspect",
    title: ctx.t("command.debug"),
    group: ctx.t("group"),
    section: "session",
    enabled: !!ctx.sessions.current(),
    run: () => {
      const navigator = createNavigator(ctx)
      const session = ctx.sessions.current()
      const messages = session ? session.server.data.session.message.list(session.id) : []
      const requests = toRequestEntries(messages)

      if (session) {
        navigator.configure({
          sessionID: session.id,
          messageIDs: messages.map((message) => message.id),
          requestIDs: requests.map((request) => request.messageID),
        })
      }

      void ctx.dialogs.alert({
        title: ctx.t("debug.title"),
        description: JSON.stringify(
          {
            navigator: navigator.kind,
            current: navigator.current(),
            anchor: navigator.anchor(),
            atEnd: navigator.atEnd(),
            requests: requests.map((request) => request.messageID).slice(0, 10),
            timeline: probeTimeline(),
          },
          null,
          2,
        ),
      })
    },
  }))
}
