# Decisions that wait for the person (Claude chat)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Decisions that wait for the person in a Claude chat: the tools Claude records them with, limits, the shape in the snapshot and events, the routes (answer, drop, reopen) and the message an answer sends, storage, `terminal:claude-chat-decisions`.

Claude asks "A or B?" inside a long answer, goes on working, and the question scrolls away. In a Claude chat it records such a question with a tool; the
page keeps it in view near the input box until it is answered. This file is the contract between the server (`lib/chat-decisions.js`,
`services/claude-chat-decisions.js`, the chat host and its routes) and the page. Capability `terminal:claude-chat-decisions`.

## The tools

An in-process MCP server `t-agent-decisions` (the SDK's `createSdkMcpServer`, `alwaysLoad`), made for each chat process, beside the launch's own MCP
servers. The three tools are in `allowedTools`, and `canUseTool` allows them too (plan mode asks it), so no permission question and no request card
appears in any mode. The SDK prints a process warning that `canUseTool` is shadowed for them; that is meant. A terminal session has no such tools.

| Tool (full name `mcp__t-agent-decisions__…`) | Input | Answer to Claude |
| --- | --- | --- |
| `record_decision` | `question`, `reason?`, `options: [{ label, consequence }]`, `recommended` (a label), `going_with?` (a label) | `Recorded as decision d_<12 hex>. …`, at once; the same question while it is open gives the open one's id and records nothing |
| `close_decision` | `id`, `outcome: 'answered' \| 'no_longer_needed'`, `choice?` (a label, with `answered`), `note?` | closed; a decision that is settled already stays as it is |
| `list_decisions` | none | the open ones as JSON (`id`, `question`, `options`, `recommended`, `going_with?`), or `No open decisions.` |

A refusal is a tool result with `isError` and a plain English sentence. Claude is told when to use them by a short paragraph appended to the system
prompt after "Files shown in the chat" (`PROMPT` in `lib/chat-decisions.js`), only when the tools are there.

## Limits

Question 200 characters, reason 300, 2 to 4 options with different labels, label 40, consequence 120, note 200, a free-text answer 2,000. Line breaks
become spaces. At most **10 open** decisions per session: a further `record_decision` is refused and tells Claude to close settled ones first (nothing
is dropped silently; an Undo may bring the count above 10). Of the finished ones (answered, dropped, closed) the newest **30** are kept.

## The shape of a decision

```
{ id, question, reason: string | null,
  options: [{ label, consequence }], recommended: <index>, going_with: <index> | null,
  state: 'open' | 'answered' | 'dropped' | 'closed',      // dropped: by the person; closed: by Claude, no longer needed
  created_at: <ms>, resolved_at: <ms> | null, tool_use_id: string | null,
  answer?: { option: <index> | null, text: string | null, by: 'page' | 'claude' },   // state 'answered'; both null: answered in words in the chat
  note?: string }                                          // what Claude wrote when it closed it
```

## For the page

- **Snapshot** (`GET …/chat`): `decisions: [decision]`, oldest first. No such key means the engine has no decisions.
- **Event** on the chat's stream: `{ type: 'decisions', decisions }`, the whole list, after every change.
- **The place in the conversation.** A `tool_use` block named `mcp__t-agent-decisions__record_decision`, live and from the history, is drawn as the inline
  block, not as a step. Its decision is the one whose `tool_use_id` is the block's id; else the one whose `id` stands in the call's `tool_result`
  text. When neither is in `decisions` (pruned after 30 finished ones), the page draws a quiet block from the block's `input`. A call whose result is an
  error recorded nothing: it is not drawn. The calls of `close_decision` and `list_decisions` are not drawn.
- **Routes**, under `<task>/terminals/<terminal>/chat` on `/api/tasks`, `/v1/tasks` and `/api/remote-servers/<id>/tasks`:

| Call | Body and answer |
| --- | --- |
| `POST /decisions/<id>/answer` | `{ id, option }` or `{ id, text }`, with `message?`, `priority?` -> 202 `{ id, queued, decision }` |
| `POST /decisions/<id>/drop` | -> `{ decision }`; repeating it is fine |
| `POST /decisions/<id>/reopen` | Undo of a drop -> `{ decision }`; an open one is answered as it is |

`id` in the answer body is the **message id**, as in `POST /messages` (a new one for each answer; a retry repeats it and sends nothing twice).

**The message.** The answer goes through the chat's own message path (the queue, `source` `page`, `priority` `next` by default). The server's text is
English: `About "<question>": I choose <label>.` or `About "<question>": <text>` (the question without its closing punctuation). Chinese lives in the
page's dictionaries only, so for a Chinese question the page builds the finished text in Chinese from its dictionary and sends it as `message`. It is used
as it is when it contains the question without its closing punctuation and the chosen label (or the trimmed `text`) and is at most 80 characters
longer than the two; else 400.

**One step.** The state changes only when the message was accepted: a refused one (`TASK_ARCHIVED`, `CHAT_QUEUE_FULL`, `CHAT_SWITCHING`, …) leaves the
decision open. The first answer wins. A waiting answer that will never reach Claude (taken back with `DELETE /queue/<id>`, dropped by closing or
restarting the session, or by a switch to the terminal) opens its decision again.

**Errors.** 404 `DECISION_NOT_FOUND`; 409 `DECISION_NOT_OPEN` (answer or drop of a settled one) and `DECISION_NOT_DROPPED` (reopen of an answered or
closed one), both with `decision` as it is now; 400 `INVALID_DECISION_ANSWER`; and the errors of `POST /messages`. Through a linked engine without the
capability: 501 `CHAT_UNSUPPORTED`.

**Session lists.** The activity snapshot of the engine (`terminal-activity/stream`) has `chat_decisions: { <task>: { <terminal>: <open count> } }` for
chat rows that have open ones, left out when there is none. No state colour changes and nothing goes to T-Attention.

## Storage

Table `claude_chat_decisions` (`db/index.js`), one row a decision, keyed by task, terminal and id: the decisions have a life of their own, like the
waiting messages in `claude_chat_queue`, so they are not a `system_state` value and `lib/server-state-keys.js` does not apply. They survive the end of
the process, a restart of T-Agent, a reload, and are the same on every device that opens the session. A trigger deletes them with the row (also through
a deleted task).

- **Belong to the session, not the conversation:** `/clear` keeps them (the message quotes the question, so an answer still reads).
- **Switch to the terminal:** they stay with the row, are not shown there and Claude has no tools there; back in the chat they are as before.
- **Fork:** the copy is a new session and starts without any.

## The page

The owner's request of 2026-12-28, prototype `pr-n7acmc58ij`. The owner chose its variant A, the strip on the input box (2026-12-28), over a chip in
the second row under the box. Code: `scripts/h5-shell/chat/decision-model.mjs` (the pure rules, `test/claude-chat-decisions-page.test.js`),
`chat/ChatDecisions.jsx` (the block, the strip, the list), `chat-api.mjs` (the routes), `theme.chat.decision`. Browser test:
`scripts/test-h5-chat-decisions-browser.cjs`.

- **The block** stands where the question was recorded, with a 2px rule at the left and no card: the label "To decide" (and "Went on with ..."), the
  question, the options as buttons (the recommended one first, contained and marked "Suggested"), "Other…" and "Not needed". Settled, it is quiet:
  "Chose B", "Answered: ...", "Answered in the chat", "Dropped" or "No longer needed" (with Claude's note). A decision that is no longer kept is drawn
  from the call's question. The call is never a step of a fold, and the running line never names these tools.
- **The strip** is one line on the input box, with the notice dot. One open decision with at most 3 short options (each at most 8 latin letters wide,
  18 together; a CJK character counts 2): the question and the option buttons, one tap answers. Else "To decide", the count, the newest question and a
  chevron. A request card keeps its place on the box; the strip is then a row of its own above it. The box's bar gives up its room above the box while
  the strip stands on it (a `:has` rule of the strip, so the bar's own code knows nothing of it). With nothing open the bottom is as before.
- **The list** (a press on the question or the chevron): a bottom sheet on a narrow screen, else a panel above the strip as wide as the column, which
  Escape or a press outside closes and which takes no room from the conversation. Newest first: question, reason, when it was asked, the options with
  their line (wrapped, not cut: it is said nowhere else), "Went on with ...", "Jump to the question" (older pages of the history are read when it is
  there), "Other…" and "Not needed". It closes with the last open one.
- **Answering** is shown at once, the message with it (a chip while Claude is busy). A refused message leaves the question open and says why; an
  answer or a drop that lost against another device puts the list right and says so. The answer is in the language of the question, not of the
  interface (Chinese when its Han characters are at least as many as its Latin words): the sentences are dictionary entries, which
  `I18n.loadZh()` fetches for an English page and `I18n.zh()` reads. When they cannot be fetched the server's English sentence is sent.
- **"Other…"** puts `About "<question>": ` (or its Chinese) before what is typed. A message without images that starts with the quote of an open
  question and says something after it goes through the answer route, so the question closes; taking the quote out makes it an ordinary message.
  Sent with images, or translated (the quote is translated with it), it is an ordinary message too, and Claude closes the question itself.
- **"Not needed"** drops at once; its capsule has Undo (reopen).
- An engine without decisions sends no `decisions` key: the page shows nothing of them, and the calls are not drawn.
