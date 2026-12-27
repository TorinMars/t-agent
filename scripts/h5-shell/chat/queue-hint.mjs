// The line under the waiting messages of a chat ("Sending and queueing" in docs/design/claude-chat-page.md). No DOM: test/claude-chat-queue-hint.test.js.
//
// When the waiting messages reach Claude, by what the server does (flushQueue in services/claude-chat.js): nothing while a request waits; the `next`
// ones when a call of the main thread ends, or with the turn's end; with only `later` ones, one at each turn's end. '' when nothing is to be said.
export function queueHint({ queue = [], pending = [], state = '' }) {
  if (!queue.length) return '';
  if (pending.length) return 'Goes in after you answer';
  if (state !== 'running') return '';
  if (queue.some(item => item.priority !== 'later')) return 'Goes in when this step ends';
  return queue.length > 1 ? 'One goes in each time a turn ends' : 'Goes in when this turn ends';
}
