// The pure parts of the topic menu (a long press or a right click on a topic): the path of a topic and the document of its branch.
// "Topic menu" in docs/design/mind-maps.md.
import { plainDoc, withoutDoneRole } from './doc.mjs';
import { inlineText } from './markdown.mjs';
import { oneLine } from './text-formats.mjs';

// A topic's text as it is shown (the markdown marks taken off), on one line.
export const topicLabel = text => oneLine(inlineText(String(text == null ? '' : text))).trim();

// The path from the root to a topic: `Root/Chapter 1/Section 1.1`, the root first. `node` is a topic with its `parent` links (the library's topic data).
export function topicPath(node) {
  const parts = [];
  for (let at = node; at; at = at.parent) parts.unshift(topicLabel(at.topic));
  return parts.join('/');
}

// The document of one branch: the topic as the root of a map, with everything under it. `node` is plain topic data (no `parent` links). Folding is not kept on the
// new root (an exported file shows what the person chose to export); relationships and summaries stay with the whole map.
export function subtreeDoc(node) {
  const { expanded, ...rest } = node; // eslint-disable-line no-unused-vars
  return plainDoc({ nodeData: withoutDoneRole(rest) });
}
