import * as React from "react";
import { ArrowDown, ArrowRight, ChevronDown } from "lucide-react";

import { EditorialMarkdown } from "../../components/EditorialMarkdown";
import { cn } from "../../helpers/cn";
import type { SwarmPost, SwarmPostKind, SwarmPostParty } from "../posts";
import { AgentMark, CodeLine } from "./AgentParts";

/** Rows that are drawn at once. Older posts come with a click, so that a long feed opens fast. */
const PAGE = 100;
/** Nearer than this to the end, the feed follows new posts. */
const FOLLOW_PX = 56;

const KINDS: Readonly<Record<SwarmPostKind, { word: string; tone: string } | null>> = {
  task: { word: "Task", tone: "text-info" },
  report: { word: "Report", tone: "text-brand-text" },
  question: { word: "Question", tone: "text-code-type" },
  note: null,
};

function timeWords(atMs: number | undefined): string {
  if (!atMs) return "";
  const at = new Date(atMs);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString()
    ? time
    : `${at.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

function recipientWords(to: readonly SwarmPostParty[]): string {
  if (to.length === 0) return "everyone";
  const shown = to.slice(0, to.length > 4 ? 3 : 4).map((party) => party.title);
  const more = to.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0]!;
}

const PostRow = React.memo(
  function PostRow({
    post,
    total,
    isOpen,
    isLast,
    onToggle,
    onLook,
  }: {
    post: SwarmPost;
    total: number;
    isOpen: boolean;
    isLast: boolean;
    onToggle: (postId: string) => void;
    onLook?: (agentId: string) => void;
  }) {
    const kind = KINDS[post.kind];
    const recipients = recipientWords(post.to);
    const lineId = `${React.useId()}-line`;
    const word = post.hasFailed ? (post.kind === "task" ? "Not started" : "Failed") : kind?.word;
    const line = (
      <>
        {word && (
          <span className={cn("font-medium", post.hasFailed ? "text-danger" : kind?.tone)}>
            {word}
            {". "}
          </span>
        )}
        {/* Opened, the text starts with this line anyway, unless it is a summary of its own. */}
        {(!isOpen || post.hasSummary) && <CodeLine text={post.line} />}
      </>
    );
    return (
      <article
        data-slot="post"
        data-testid={`post-${post.id}`}
        data-post-kind={post.kind}
        aria-posinset={post.number}
        aria-setsize={total}
        aria-label={`${post.number}, ${post.from.title} to ${recipients}`}
        aria-describedby={lineId}
        data-post-id={post.body ? post.id : undefined}
        tabIndex={isLast ? 0 : -1}
        className="group relative flex gap-3 rounded-[10px] px-3 py-2 [contain-intrinsic-size:auto_64px] [content-visibility:auto] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {!isLast && (
          <span aria-hidden="true" className="absolute top-[42px] -bottom-1.5 left-[25.5px] w-px bg-hairline" />
        )}
        <AgentMark
          mark={post.from.mark ?? { text: post.from.title.charAt(0).toUpperCase(), isAnimal: false }}
          isMain={post.from.isMain}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-h-5 items-baseline gap-1.5 text-[12.5px] leading-5">
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
              <button
                type="button"
                tabIndex={-1}
                disabled={!onLook || !post.from.id}
                onClick={() => post.from.id && onLook?.(post.from.id)}
                className="max-w-[60%] shrink-0 cursor-pointer truncate font-semibold text-ink underline-offset-3 enabled:hover:underline disabled:cursor-default"
              >
                {post.from.title}
              </button>
              {post.from.nickname && (
                <span className="hidden shrink-0 text-[11px] text-faint @min-[520px]/swarm:inline">
                  {post.from.nickname}
                </span>
              )}
              <ArrowRight className="size-3 shrink-0 self-center text-faint" aria-hidden="true" />
              <span title={recipients} className="min-w-0 truncate text-muted-ink">
                {recipients}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-faint tabular-nums">
              {post.number}
              {post.atMs ? ` · ${timeWords(post.atMs)}` : ""}
            </span>
          </div>
          {post.body ? (
            <button
              type="button"
              id={lineId}
              tabIndex={-1}
              aria-expanded={isOpen}
              onClick={() => onToggle(post.id)}
              className="flex w-full cursor-pointer items-end gap-1 rounded text-left text-[13px] leading-[1.5] text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className={cn("min-w-0 flex-1 break-words", !isOpen && "line-clamp-2")}>{line}</span>
              <ChevronDown
                className={cn(
                  "mb-0.5 size-3.5 shrink-0 text-faint transition-transform duration-150 group-hover:text-muted-ink motion-reduce:transition-none",
                  isOpen && "rotate-180",
                )}
                aria-hidden="true"
              />
            </button>
          ) : (
            <p id={lineId} className="m-0 text-[13px] leading-[1.5] break-words text-body">
              {line}
            </p>
          )}
          {isOpen && post.body && (
            <div data-slot="post-body" className="mt-1 pb-1 text-[13px]">
              <EditorialMarkdown content={post.body} className="text-[13px] leading-[1.55]" />
            </div>
          )}
        </div>
      </article>
    );
  },
  (prev, next) =>
    prev.isOpen === next.isOpen &&
    prev.isLast === next.isLast &&
    prev.total === next.total &&
    prev.onToggle === next.onToggle &&
    prev.onLook === next.onLook &&
    isSamePost(prev.post, next.post),
);

function isSamePost(a: SwarmPost, b: SwarmPost): boolean {
  return (
    a === b ||
    (a.id === b.id &&
      a.number === b.number &&
      a.kind === b.kind &&
      a.line === b.line &&
      a.body === b.body &&
      a.atMs === b.atMs &&
      a.hasFailed === b.hasFailed &&
      a.from.title === b.from.title &&
      a.from.nickname === b.from.nickname &&
      recipientWords(a.to) === recipientWords(b.to))
  );
}

export interface PostFeedProps {
  posts: readonly SwarmPost[];
  /** What to say when there is nothing to show. */
  emptyText: string;
  /** Stay at the end when new posts come. Off while the user looks for something. */
  follows?: boolean;
  onLook?: (agentId: string) => void;
  className?: string;
}

/** The posts, newest at the bottom. It follows new ones until the user scrolls up. */
export function PostFeed({ posts, emptyText, follows = true, onLook, className }: PostFeedProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [pages, setPages] = React.useState(1);
  const [openIds, setOpenIds] = React.useState<ReadonlySet<string>>(new Set());
  const [isAtEnd, setIsAtEnd] = React.useState(true);
  const [seenId, setSeenId] = React.useState<string | undefined>(posts.at(-1)?.id);

  const lastId = posts.at(-1)?.id;
  if (isAtEnd && seenId !== lastId) setSeenId(lastId);
  const seenAt = posts.findIndex((post) => post.id === seenId);
  const unseen = isAtEnd || seenAt < 0 ? 0 : posts.length - 1 - seenAt;
  const shown = posts.slice(-PAGE * pages);
  const hidden = posts.length - shown.length;

  const toEnd = React.useCallback(() => {
    const box = scrollRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, []);

  React.useLayoutEffect(() => {
    if (follows && isAtEnd) toEnd();
  }, [follows, isAtEnd, lastId, posts.length, toEnd]);

  // The box above the feed and the one below it grow and shrink. The end must stay in view.
  React.useEffect(() => {
    const box = scrollRef.current;
    if (!box || !follows || !isAtEnd || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(toEnd);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [follows, isAtEnd, toEnd]);

  const measure = React.useCallback(() => {
    const box = scrollRef.current;
    if (box) setIsAtEnd(box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_PX);
  }, []);

  const onToggle = React.useCallback(
    (postId: string) => {
      setOpenIds((prev) => {
        const next = new Set(prev);
        if (!next.delete(postId)) next.add(postId);
        return next;
      });
      // Whoever reads a post wants to see its start, not the end of the feed.
      setIsAtEnd(false);
      window.requestAnimationFrame(measure);
    },
    [measure],
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const row = (event.target as HTMLElement).closest("article");
    if (!row) return;
    if (event.target === row && row.dataset.postId && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onToggle(row.dataset.postId);
      return;
    }
    const step = /^(?:ArrowDown|PageDown)$/.test(event.key) ? 1 : /^(?:ArrowUp|PageUp)$/.test(event.key) ? -1 : 0;
    if (step === 0) return;
    let next = step > 0 ? row.nextElementSibling : row.previousElementSibling;
    while (next && next.tagName !== "ARTICLE") {
      next = step > 0 ? next.nextElementSibling : next.previousElementSibling;
    }
    if (!next) return;
    event.preventDefault();
    (next as HTMLElement).focus();
  };

  return (
    <div className={cn("relative min-h-0 flex-1", className)}>
      <div
        ref={scrollRef}
        data-testid="post-feed-scroll"
        onScroll={measure}
        className="h-full overflow-y-auto overscroll-contain py-2"
      >
        {posts.length === 0 ? (
          <p data-testid="post-feed-empty" className="m-0 px-6 py-10 text-center text-[13px] leading-relaxed text-muted-ink">
            {emptyText}
          </p>
        ) : (
          <div
            role="feed"
            aria-label="Posts"
            onKeyDown={onKeyDown}
            className="mx-auto flex w-full max-w-[760px] flex-col px-1"
          >
            {hidden > 0 && (
              <button
                type="button"
                data-testid="post-feed-older"
                onClick={() => {
                  setIsAtEnd(false);
                  setPages((prev) => prev + 1);
                }}
                className="mx-auto mb-1 cursor-pointer rounded-[8px] px-3 py-1.5 text-[12px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Show older posts ({hidden})
              </button>
            )}
            {shown.map((post, index) => (
              <PostRow
                key={post.id}
                post={post}
                total={posts.length}
                isOpen={openIds.has(post.id)}
                isLast={index === shown.length - 1}
                onToggle={onToggle}
                onLook={onLook}
              />
            ))}
          </div>
        )}
      </div>
      {unseen > 0 && (
        <button
          type="button"
          data-testid="post-feed-new"
          onClick={() => {
            setIsAtEnd(true);
            toEnd();
          }}
          className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-premium-hi bg-popover-solid px-3 py-1.5 text-[12px] font-medium text-ink shadow-rayu-2 transition-colors hover:bg-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowDown className="size-3.5" aria-hidden="true" />
          {unseen} new {unseen === 1 ? "post" : "posts"}
        </button>
      )}
      <p aria-live="polite" className="sr-only">
        {lastId && posts.at(-1) ? `${posts.at(-1)!.from.title}: ${posts.at(-1)!.line}` : ""}
      </p>
    </div>
  );
}
