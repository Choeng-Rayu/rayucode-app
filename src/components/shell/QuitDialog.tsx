import * as React from "react"
import { useQuery } from "@tanstack/react-query"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { sessionsQueryOptions } from "@/features/sessions"
import { ipcClient, type DesktopQuitPrompt } from "@/lib/ipc-client"

const MAX_LISTED = 4

/** Shown when the user quits while Rayu is still working. */
export function QuitDialog() {
  const [prompt, setPrompt] = React.useState<DesktopQuitPrompt | null>(null)
  const quitRef = React.useRef<HTMLButtonElement | null>(null)
  const stayRef = React.useRef<HTMLButtonElement | null>(null)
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

  const count = prompt?.sessionIds.length ?? 0
  const chats = count === 1 ? "1 chat" : `${count} chats`
  const titles = (prompt?.sessionIds ?? []).map(
    (id) => sessions?.find((s) => s.id === id)?.title?.trim() || "Untitled chat"
  )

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
          ;(prompt?.stopsWork ? stayRef : quitRef).current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Rayu is still working in {chats}</DialogTitle>
          <DialogDescription>
            {prompt?.stopsWork
              ? `${prompt.restarts ? "Restarting for the update" : "Quitting"} stops this work. Your chats are saved.`
              : "It keeps going after you quit. Open RayuCode again to see the result."}
          </DialogDescription>
        </DialogHeader>

        <ul className="m-0 flex list-none flex-col gap-2 rounded-xl border border-hairline bg-inset px-3 py-2.5">
          {titles.slice(0, MAX_LISTED).map((title, index) => (
            <li
              key={prompt?.sessionIds[index]}
              className="flex min-w-0 items-center gap-2.5 text-[13px] text-body"
            >
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-brand"
              />
              <span className="truncate">{title}</span>
            </li>
          ))}
          {titles.length > MAX_LISTED ? (
            <li className="pl-4 text-xs text-muted-ink">
              and {titles.length - MAX_LISTED} more
            </li>
          ) : null}
        </ul>

        <div className="flex justify-end gap-2">
          <button
            ref={stayRef}
            type="button"
            data-testid="quit-dialog-stay"
            onClick={() => answer("stay")}
            className="cursor-pointer rounded-xl border border-hairline-strong bg-raised px-4 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            Stay
          </button>
          <button
            ref={quitRef}
            type="button"
            data-testid="quit-dialog-quit"
            onClick={() => answer("quit")}
            className={
              prompt?.stopsWork
                ? "cursor-pointer rounded-xl bg-danger px-4 py-2 text-[13px] font-medium text-canvas transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                : "cursor-pointer rounded-xl bg-brand px-4 py-2 text-[13px] font-medium text-brand-ink transition-colors hover:bg-brand-bright focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            }
          >
            {prompt?.stopsWork
              ? `Stop work and ${prompt.restarts ? "restart" : "quit"}`
              : "Quit"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
