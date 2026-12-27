'use strict';
// The texts of a command to an assignee (docs/design/attention-assignees.md): what the assignee's session gets, and the title and notes of the
// T-Attention task made from it. Pure; used by services/attention-commands.js and services/attention.js.
const TITLE_MAX = 80;
const FRAME_TITLE_MAX = 60;
const TEXT_MAX = 4000;

const oneLine = (value, max) => {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/"/g, "'");
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : text;
};

// The task of a command: the first line cut to 80 characters as the title, the whole text as notes when the title does not hold it.
function commandFields(text) {
  const whole = String(text).trim();
  const first = whole.split(/\r?\n/)[0].trim();
  const chars = Array.from(first);
  const title = chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join('')}\u2026` : first;
  return { title, notes: whole === title ? null : whole };
}

const tagPart = tag => (tag ? `, tag "${oneLine(tag, 40)}"` : '');

// -> { header, body }: the session gets `header`, a newline, `body`.
function newTaskMessage({ name, tag = null, id, text, auto = false }) {
  const join = auto ? ` If it continues one of your open T-Attention tasks, run: t-attention join ${id} <that task's id>.` : '';
  return {
    header: `[T-Attention: a command from the user to ${oneLine(name, 40)}${tagPart(tag)}. It is T-Attention task #${id}.]`,
    body: `${text}\n(Track this work on task #${id} instead of adding a task for it.${join})`,
  };
}
function instructionMessage({ name, tag = null, id, title, text }) {
  return { header: `[T-Attention: a command from the user to ${oneLine(name, 40)}${tagPart(tag)}, for task #${id} "${oneLine(title, FRAME_TITLE_MAX)}".]`, body: text };
}

module.exports = { commandFields, newTaskMessage, instructionMessage, TEXT_MAX, TITLE_MAX };
