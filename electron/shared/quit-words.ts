export interface QuitFacts {
  sessionIds: readonly string[]
  commands: readonly unknown[]
  /** False when the shared engine finishes the work after the app closes. */
  stopsWork: boolean
  restarts?: boolean
}

export interface QuitWords {
  title: string
  detail: string
  go: string
  /** Something ends that the user may still need. */
  isLoss: boolean
}

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`)

/** The question before the app closes while something runs. */
export function quitWords({ sessionIds, commands, stopsWork, restarts }: QuitFacts): QuitWords {
  const chats = sessionIds.length
  const stopsChats = chats > 0 && stopsWork
  const isLoss = stopsChats || commands.length > 0
  const doing = restarts ? "Restarting for the update" : "Quitting"
  const ofTerminal = commands.length === 1 ? "the command in your terminal" : "the commands in your terminal"

  const detail =
    chats === 0
      ? `${doing} stops ${commands.length === 1 ? "it" : "them"}.`
      : stopsChats
        ? `${doing} stops this work${commands.length > 0 ? ` and ${ofTerminal}` : ""}. Your chats are saved.`
        : commands.length > 0
          ? `${doing} stops ${ofTerminal}. The chats keep going.`
          : "It keeps going after you quit. Open RayuCode again to see the result."

  return {
    title:
      chats > 0
        ? `Rayu is still working in ${count(chats, "chat")}`
        : `${count(commands.length, "command")} ${commands.length === 1 ? "is" : "are"} still running`,
    detail,
    go: `${restarts ? "Restart" : "Quit"}${isLoss ? " anyway" : ""}`,
    isLoss,
  }
}
