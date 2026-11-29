import * as React from "react"

/** Track file reads for the current draft and ignore completions after it changes. */
export function useAttachmentTasks(draftKey: string, workspacePath?: string | null) {
  const scope = React.useMemo(() => ({ draftKey, workspacePath }), [draftKey, workspacePath])
  const activeScope = React.useRef<typeof scope | null>(null)
  const [pending, setPending] = React.useState<{ scope: typeof scope; count: number }>()

  React.useLayoutEffect(() => {
    activeScope.current = scope
    return () => { activeScope.current = null }
  }, [scope])

  const runAttachmentTask = React.useCallback(async (task: (isCurrent: () => boolean) => Promise<void>) => {
    const isCurrent = () => activeScope.current === scope
    if (!isCurrent()) return
    setPending((previous) => ({
      scope,
      count: (previous?.scope === scope ? previous.count : 0) + 1,
    }))
    try {
      await task(isCurrent)
    } finally {
      if (isCurrent()) {
        setPending((previous) => previous?.scope === scope
          ? { scope, count: previous.count - 1 }
          : previous)
      }
    }
  }, [scope])

  return { isAttaching: pending?.scope === scope && pending.count > 0, runAttachmentTask }
}
