// The name a new session gets when the person types none ("The default name of a new session" in docs/design/page-task-list.md): "<task name> <date>", the date being
// today's date in the page's own time zone as YYYY-MM-DD, for example "TAGENT DEV 2026-12-16". Pure, so test/session-default-name.test.js can run it. The name is sent
// as the session's `title` when the session is made, so the server keeps it like a typed name (a plain stored string, the same on every engine and device).
export const MAX_TITLE = 40; // the longest session name the server accepts (routes/terminal.js MAX_TERMINAL_TITLE)

const two = value => String(value).padStart(2, '0');

// The date as YYYY-MM-DD in the local time zone; '' for something that is not a date.
export function localDate(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

// A name as the server keeps it: control characters and runs of whitespace become one space, the ends are trimmed.
export const cleanName = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();

// "<task name> <date>"; '' when the task has no name or the date is unknown (the server's own default, "Terminal N" / "Claude N", then applies). A long task name is cut by
// whole characters so the whole name stays within the longest name the server takes (the date is always kept).
export function defaultSessionName(taskName, date = new Date()) {
  const day = localDate(date);
  const task = cleanName(taskName);
  if (!task || !day) return '';
  const room = MAX_TITLE - day.length - 1;
  let head = '';
  for (const char of task) { if (head.length + char.length > room) break; head += char; }
  head = head.trim();
  return head ? `${head} ${day}` : '';
}

// The name to send: what the person typed (as typed, cleaned), else the default. '' means "send no title".
export const sessionName = (typed, taskName, date = new Date()) => cleanName(typed) || defaultSessionName(taskName, date);

// Whether a request body makes a NEW session that takes the default: a plain terminal or a new agent session; not the continuation of an earlier one (`session_id`, it keeps
// its own conversation name), not a fork, and not a notebook (its name is the file's name, "Notebook N" unless typed).
export const takesDefault = options => Boolean(options) && options.session_id === undefined && options.fork_from === undefined && options.agent !== 'notebook';
