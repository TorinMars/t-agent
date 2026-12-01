// The pure rules of the approval card's keys, the "Waiting for you" status and the badge of "Jump to latest" ("Approval with keys" in docs/design/agent-chat.md).

// The number of requests that wait for the person (approvals, questions and plans).
export const waitingCount = pending => (Array.isArray(pending) ? pending.length : 0);

// The text of the count badge of Jump to latest: nothing for none, "99+" for many.
export const badgeText = count => (count > 99 ? '99+' : count > 0 ? String(count) : '');

// The footer shows "Waiting for you" (instead of the running timer) while a request waits.
export const isWaiting = state => waitingCount(state && state.pending) > 0;

// Whether a new approval card takes the keyboard focus: the composer has no text (the person is not typing) and nothing else has the focus (the page
// body, or the composer itself, which keeps the focus after a message was sent). `active` is the element that has the focus now.
export function takesFocus({ composerText, active, composer }) {
  if (composerText) return false;
  if (!active || active.tagName === 'BODY' || active === composer) return true;
  return false;
}

// What a key does on the approval card. `onField`: the key comes from the reason field under Deny. `reason`: its text. Returns 'allow', 'deny',
// 'clear' (Escape in the field with text: clears it), 'leave' (Escape in an empty field: back to the card) or null (the key is not ours).
export function approvalKey({ key, onField = false, reason = '', composing = false, modified = false }) {
  if (composing || modified) return null;
  if (key === 'Enter') return onField ? 'deny' : 'allow';
  if (key === 'Escape') return onField ? (reason ? 'clear' : 'leave') : 'deny';
  return null;
}

// A key that types text (one printable character, no Ctrl / Meta / Alt): on the card it sends the focus back to the composer, so typing is never lost.
export const typesText = event => Boolean(event && typeof event.key === 'string' && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey);
