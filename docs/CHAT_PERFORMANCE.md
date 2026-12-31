# Chat rendering performance

This comparison uses synthetic chats in headless Chrome 150 on Linux, with production React and the clients’ compiled styles. The baseline is `fa62f19`. Each run uses the same fixtures, browser and styles for both versions. The measurements cover JavaScript, the React commit and a forced layout. They exclude painting, daemon work, host IPC and the rest of the desktop. They do not establish the cause of a system freeze on a user’s computer.

## Before and after

| Work per update | Median before | Median after | 95th percentile before | 95th percentile after |
|---|---:|---:|---:|---:|
| Desktop text | 1.5 ms | 1.4 ms | 2.5 ms | 2.2 ms |
| Desktop reasoning after 100 tools | 5.3 ms | 1.7 ms | 8.3 ms | 3.6 ms |
| Desktop streaming code | 6.2 ms | 2.6 ms | 14.2 ms | 4.4 ms |
| VS Code text | 7.4 ms | 1.8 ms | 14.2 ms | 2.8 ms |
| VS Code reasoning after 100 tools | 10.5 ms | 1.4 ms | 17.9 ms | 2.3 ms |

| Other work | Median before | Median after | Elements before | Elements after |
|---|---:|---:|---:|---:|
| Group 1,200 file reads | 50.4 ms | 0.4 ms | — | — |
| Show 2,500 lines of code | 243.3 ms | 34.4 ms | 32,520 | 20 |
| Show 2,500 lines of tool output | 207.9 ms | 17.5 ms | 32,509 | 8 |

## Workloads

- Mount Desktop’s `ChatStream` at 1,440 px or the extension’s `ChatWorkspaceView` at 420 px. Use 250 short Markdown turns with a list and inline code. On Desktop, seed the history query and a completed turn supplying the last saved duration. On VS Code, pass the history through `initialTurns`.
- Append one short text or reasoning delta to the live store per animation frame. For the reasoning case, start with 100 completed file-read groups in the timeline. For code, append to the last line of an open 500-line TypeScript fence.
- Time each update through `flushSync` and reading the root element’s `offsetHeight`. Skip six warm-ups and measure 30 updates per run. Check that the latest text appears. The table reports the median of three runs, alternating which version runs first.
- For grouping, pass 1,200 consecutive single-file read groups to `coalesceTraceGroups` and check that all files survive. Use two warm-ups and seven timed calls per run.
- For initial rendering, mount one 2,500-line TypeScript sample in a fresh page as either a Markdown fence or `read_file` output. Check the last line and count DOM elements. Each row reports the median of three fresh pages.

## Regression coverage

`pnpm verify` and `pnpm verify:vscode` cover the behavior with deterministic checks. They count historical field reads, attachment renders, file visits, tokenizer calls, output requests and store notifications. They also check the order of queued stream updates, replayed turns, pin state, merged durations, and copying large code blocks. Timing is machine-dependent, so these checks use work counts.

The renderer falls back to full plain text for code fences and raw tool output over 1,000 lines, 50,000 UTF-16 code units, or 2,000 units on a single line. This avoids building a tree of syntax tokens. Editor actions still receive the complete code. Explicitly supplied diff rows keep their dedicated viewer.
