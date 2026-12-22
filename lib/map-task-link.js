'use strict';
// The two references of a topic linked to a T-Attention task (docs/design/mind-map-task-links.md), as plain data. Shared by the page
// (scripts/h5-shell/map-task-links.mjs), the relay of `tcli mindmap` (routes/tcli-mindmap.js) and the command (scripts/tcli-mindmap.js). The topic's own
// field `task` is checked by scripts/mindmap/doc.mjs (`taskLink`); here is the way back, kept in the task's `meta.mindmap`.
const INSTANCE = /^[\w.-]{1,64}$/;
const ID = /^[\w-]{1,64}$/; // a map or topic id
const TITLE_MAX = 200; // the task's `meta` is at most 8 KiB

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// { instance, map, topic, title }, or null. `instance` and `map` name a map as the shared page state `h5-mindmap-last` does.
function cleanMapRef(value) {
  if (!isObject(value)) return null;
  const { instance, map, topic, title } = value;
  if (typeof instance !== 'string' || !INSTANCE.test(instance)) return null;
  if (typeof map !== 'string' || !ID.test(map) || typeof topic !== 'string' || !ID.test(topic)) return null;
  return { instance, map, topic, title: typeof title === 'string' ? [...title].slice(0, TITLE_MAX).join('') : '' };
}

// The task's `meta` with the way back set; every other key stays.
const withMapRef = (meta, ref) => ({ ...(isObject(meta) ? meta : {}), mindmap: ref });

// The task's `meta` without the way back to this topic (null when nothing else is left), or `undefined` when it does not point there: a task linked from
// another topic meanwhile keeps that one.
function withoutMapRef(meta, ref) {
  const stored = isObject(meta) ? cleanMapRef(meta.mindmap) : null;
  if (!stored || !ref || stored.map !== ref.map || stored.topic !== ref.topic) return undefined;
  const { mindmap, ...rest } = meta;
  return Object.keys(rest).length ? rest : null;
}

// `--task` of tcli mindmap: `<id>` or `<instance>:<id>`. { instance: string|null, id }, or null when it is neither.
function parseTaskArg(value) {
  const match = /^(?:([\w.-]{1,64}):)?([1-9]\d{0,14})$/.exec(String(value).trim());
  return match ? { instance: match[1] || null, id: Number(match[2]) } : null;
}

module.exports = { cleanMapRef, withMapRef, withoutMapRef, parseTaskArg };
