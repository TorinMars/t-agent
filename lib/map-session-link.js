'use strict';
// The server's part of "Topics bound to sessions" (docs/design/mind-map-session-links.md): the check of a session reference and the line in front of a
// message sent from a mind map. The editor's own rules are scripts/mindmap/doc.mjs (`sessionRef`) and scripts/mindmap/session-send.mjs.
const INSTANCE = /^[\w.-]{1,64}$/;
const TERMINAL = /^[A-Za-z0-9_-]{1,64}$/;

// { instance, task, terminal } when well formed, else null.
function sessionRefOf(value) {
  if (!value || typeof value !== 'object') return null;
  const { instance, task, terminal } = value;
  return typeof instance === 'string' && INSTANCE.test(instance) && Number.isSafeInteger(task) && task > 0 && typeof terminal === 'string' && TERMINAL.test(terminal)
    ? { instance, task, terminal } : null;
}

const oneLine = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/"/g, "'");

// The origin line of a message sent from a mind map. There is no reply instruction: a map cannot receive an answer.
const mapOriginLine = ({ map_title: map, topic_text: topic } = {}) => `[From the mind map "${oneLine(map, 80) || 'Untitled map'}", topic "${oneLine(topic, 120)}"]`;

module.exports = { sessionRefOf, mapOriginLine };
