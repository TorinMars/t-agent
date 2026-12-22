// STAND-IN until feat/map-links-data is merged: its doc.mjs keeps the `task` field in `sanitizeDoc` and exports `withoutTaskLinks`. At the merge, replace
// everything below this comment with the one line:
//   export { sanitizeDoc, withoutTaskLinks } from './doc.mjs';
import { sanitizeDoc as cleanDoc } from './doc.mjs';

const validRef = ref => (ref && typeof ref.instance === 'string' && ref.instance && ref.instance.length <= 128 && Number.isInteger(ref.id) && ref.id > 0 ? { instance: ref.instance, id: ref.id } : null);
function keepLinks(clean, raw) {
  const task = validRef(raw && raw.task);
  if (task) clean.task = task;
  (clean.children || []).forEach((child, index) => keepLinks(child, raw.children[index]));
}
export function sanitizeDoc(raw) {
  const doc = cleanDoc(raw);
  keepLinks(doc.nodeData, raw.nodeData);
  return doc;
}
export function withoutTaskLinks(node) {
  const { task, parent, children, ...rest } = node; // eslint-disable-line no-unused-vars
  return { ...structuredClone(rest), ...(children ? { children: children.map(withoutTaskLinks) } : {}) };
}
