import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import { SquareTerminal } from "lucide-react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { sessionsQueryOptions } from "@/features/sessions"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type DesktopQuitPrompt } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { quitWords } from "../../../electron/shared/quit-words.js"

const MAX_LISTED = 5

/** Shown when the user quits or restarts while something still runs. */
export function QuitDialog() {
  const [prompt, setPrompt] = React.useState<DesktopQuitPrompt | null>(null)
  const goRef = React.useRef<HTMLButtonElement | null>(null)
  const cancelRef = React.useRef<HTMLButtonElement | null>(null)
  const setActiveSession = useAppStore((s) => s.setActiveSession)
  const { data: sessions } = useQuery({
    ...sessionsQueryOptions(),
    enabled: prompt !== null,
  })

  React.useEffect(
    () =>
      ipcClient.desktop.onConfirmQuit((next) => {
        setPrompt(next)
        void ipcClient.desktop.replyQuit(next.id, "shown")
      }),
    []
  )

  const answer = (action: "stay" | "quit") => {
    if (!prompt) return
    setPrompt(null)
    void ipcClient.desktop.replyQuit(prompt.id, action)
  }

  const words = prompt && quitWords(prompt)
  const chats = (prompt?.sessionIds ?? []).map((id) => ({
    id,
    title: sessions?.find((s) => s.id === id)?.title?.trim() || "Untitled chat",
  }))
  const rows = [
    ...chats.map(({ id, title }) => (
      <li key={id} className="flex min-w-0 items-center gap-2.5 text-[13px] text-body">
        <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center">
          <span className="size-1.5 animate-pulse rounded-full bg-brand" />
        </span>
        <button
          type="button"
          onClick={() => {
            answer("stay")
            setActiveSession(id, title)
          }}
          className="cursor-pointer truncate rounded text-left underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {title}
        </button>
      </li>
    )),
    ...(prompt?.commands ?? []).map(({ command, folder }, index) => (
      <li
        key={`command ${index}`}
        className="flex min-w-0 items-center gap-2.5 text-[13px] text-body"
      >
        <SquareTerminal className="size-3.5 shrink-0 text-muted-ink" aria-hidden="true" />
        <code className="min-w-0 truncate font-mono text-[12px]">{command}</code>
        <span className="ml-auto shrink-0 text-xs text-muted-ink">{folder}</span>
      </li>
    )),
  ]

  return (
    <Dialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) answer("stay")
      }}
    >
      <DialogContent
        data-testid="quit-dialog"
        showCloseButton={false}
        className="sm:max-w-[420px]"
        onOpenAutoFocus={(event) => {
          // Enter must not throw work away.
          event.preventDefault()
          ;(words?.isLoss ? cancelRef : goRef).current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{words?.title}</DialogTitle>
          <DialogDescription>{words?.detail}</DialogDescription>
        </DialogHeader>

        <ul className="m-0 flex min-w-0 list-none flex-col gap-2 rounded-xl border border-hairline bg-inset px-3 py-2.5">
          {rows.slice(0, MAX_LISTED)}
          {rows.length > MAX_LISTED ? (
            <li className="pl-6 text-xs text-muted-ink">and {rows.length - MAX_LISTED} more</li>
          ) : null}
        </ul>

        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            data-testid="quit-dialog-stay"
            onClick={() => answer("stay")}
            className="cursor-pointer rounded-xl border border-hairline-strong bg-raised px-4 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            Cancel
          </button>
          <button
            ref={goRef}
            type="button"
            data-testid="quit-dialog-quit"
            onClick={() => answer("quit")}
            className={cn(
              "cursor-pointer rounded-xl px-4 py-2 text-[13px] font-medium transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              words?.isLoss
                ? "bg-danger text-canvas hover:opacity-90"
                : "bg-brand text-brand-ink hover:bg-brand-bright"
            )}
          >
            {words?.go}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
