// "Edit" of a message of the person ("Edit" in docs/design/claude-chat-history.md): what goes back into the input box. No DOM.
import { sentUrl } from './sent-pictures.mjs';

// The draft with `text` before it; a text that is there already (a second refused Edit) is not put in twice.
export const withMessage = (draft, text) => (!text ? draft : !draft.trim() || draft === text ? text : draft.startsWith(`${text}\n\n`) ? draft : `${text}\n\n${draft}`);

// The `count` pictures of the message `id` as files: from the data this page sent, else from the engine (`url(id, index)`). null when one of them
// cannot be had (an engine without the pictures route).
export async function picturesOf(id, count, url, fetcher = (...args) => fetch(...args)) {
  const files = [];
  for (let index = 0; index < count; index += 1) {
    try {
      const res = await fetcher(sentUrl(id, index) || url(id, index));
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) return null;
      files.push(new File([blob], `image-${index + 1}`, { type: blob.type }));
    } catch { return null; }
  }
  return files;
}
