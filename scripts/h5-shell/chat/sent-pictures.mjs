// The pictures of the messages this page sent last, as object URLs made of the data it has, so that they are on the screen at once ("Pictures of
// the person's messages" in docs/design/claude-chat-page.md). Memory only, bounded by the number of messages; a URL that is let go is revoked, and
// the row then asks the server.
export const SENT_KEPT = 8;
const kept = new Map(); // message id -> [url], the oldest first

export function dropSent(id) {
  for (const url of kept.get(id) || []) URL.revokeObjectURL(url);
  kept.delete(id);
}
export function keepSent(id, images) {
  dropSent(id);
  kept.set(id, images.map(image => URL.createObjectURL(new Blob([Uint8Array.from(atob(image.data), char => char.charCodeAt(0))], { type: image.media_type }))));
  while (kept.size > SENT_KEPT) dropSent(kept.keys().next().value);
}
export const sentUrl = (id, index) => kept.get(id)?.[index] || '';
