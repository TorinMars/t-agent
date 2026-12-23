'use strict';
// The activity state of a Claude chat session: the states, the methods and the meaning of `report` of a terminal's tracker (lib/terminal-activity.js),
// without a PTY, so there is no output to judge. The chat host reports its own turns and requests here, and Claude Code's hooks report the same events
// through the same method (routes/terminal.js reportHook); a repeated report changes nothing. "Activity, T-Attention and notifications" in
// docs/design/claude-chat.md.
function createChatActivity(onChange = () => {}, { now = Date.now } = {}) {
  let state = 'idle';
  let changedAt = now();
  let resumable = false; // 'done' because a request waits for the person
  let kind = null;       // while resumable: 'select' | 'accept'
  let toolWait = false;

  const set = next => {
    if (next === state) return false;
    state = next;
    changedAt = now();
    onChange(state);
    return true;
  };

  return {
    state: () => state,
    since: () => changedAt,
    awaitingAnswer: () => state === 'done' && resumable,
    waitingKind: () => (state === 'done' && resumable ? kind : null),
    report(event, { kind: given = null, tool = false } = {}) {
      if (event === 'start') { resumable = false; toolWait = false; set('running'); return true; }
      // A turn is stopped twice, by the host at its result and by Claude Code's Stop hook: the second one does not make a result that was seen unseen.
      if (event === 'stop') { resumable = false; toolWait = false; if (state !== 'idle') set('done'); return true; }
      if (event === 'attention') {
        const named = given === 'select' || given === 'accept' ? given : null;
        const open = state === 'done' && resumable;
        const next = open && (toolWait || !named) ? kind : named || 'accept';
        const changed = next !== (open ? kind : null);
        resumable = true;
        kind = next;
        if (tool) toolWait = true; else if (!open) toolWait = false;
        if (!set('done') && changed) onChange(state);
        return true;
      }
      if (event === 'end') {
        const was = resumable;
        resumable = false;
        toolWait = false;
        if (state === 'running') set('done');
        else if (was) { set('idle'); }
        return true;
      }
      return false;
    },
    // The person opened the session and saw the result. A request that waits stays until it is answered.
    acknowledge() { if (state === 'done' && !resumable) set('idle'); },
  };
}

module.exports = { createChatActivity };
