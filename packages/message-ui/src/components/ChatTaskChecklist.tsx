import type { SessionTodoItem } from "@rayu-dev/rayucode-session-core/client";
import { TaskChecklistCard } from "@rayu-dev/rayucode-ui/tasks";

interface ChatTaskChecklistProps {
  sessionId: string;
  todos: readonly SessionTodoItem[];
  isStreaming: boolean;
  waitingForUser: boolean;
}

export function ChatTaskChecklist({
  sessionId,
  todos,
  isStreaming,
  waitingForUser,
}: ChatTaskChecklistProps) {
  const unfinished = todos.filter(({ status }) => status === "pending" || status === "in_progress").length;
  const isIdle = !isStreaming && !waitingForUser;

  return (
    <div
      data-slot="chat-task-checklist"
      className={isIdle || waitingForUser ? "[&_.animate-pulse]:animate-none [&_.animate-spin]:animate-none" : undefined}
    >
      {unfinished > 0 && (isIdle || waitingForUser) && (
        <div role="status" className="px-1 pb-1 text-[11px] text-muted-ink">
          {waitingForUser ? "Waiting for your response" : "Chat idle"}
          {" · "}{unfinished} unfinished {unfinished === 1 ? "task" : "tasks"}
        </div>
      )}
      <TaskChecklistCard sessionId={sessionId} todos={todos} />
    </div>
  );
}
