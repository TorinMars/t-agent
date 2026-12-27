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

// `by: 'steward'`: the person's text reached the session through the steward (docs/design/attention-steward.md), and the line says so.
const from = (by, direct, passed) => (by === 'steward' ? `${passed} from the user, passed on by the steward,` : `${direct} from the user`);

// -> { header, body }: the session gets `header`, a newline, `body`.
function newTaskMessage({ name, tag = null, id, text, auto = false, by = null }) {
  const join = auto ? ` If it continues one of your open T-Attention tasks, run: t-attention join ${id} <that task's id>.` : '';
  return {
    header: `[T-Attention: ${from(by, 'a command', 'a task')} to ${oneLine(name, 40)}${tagPart(tag)}. It is T-Attention task #${id}.]`,
    body: `${text}\n(Track this work on task #${id} instead of adding a task for it.${join})`,
  };
}
function instructionMessage({ name, tag = null, id, title, text, by = null }) {
  return { header: `[T-Attention: ${from(by, 'a command', 'an instruction')} to ${oneLine(name, 40)}${tagPart(tag)}, for task #${id} "${oneLine(title, FRAME_TITLE_MAX)}".]`, body: text };
}

// The lines of `say` ("Say and hand out" in docs/design/attention-desk.md).
const FRAME_QUESTION_MAX = 120;
const about = (id, title) => `task #${id} "${oneLine(title, FRAME_TITLE_MAX)}"`;
const answerMessage = ({ id, title, question, text }) => ({ header: `[T-Attention: the user's answer for ${about(id, title)}. You asked: "${oneLine(question, FRAME_QUESTION_MAX)}".]`, body: text });
const sendBackMessage = ({ id, title, text }) => ({ header: `[T-Attention: the user sent your report for ${about(id, title)} back.]`, body: text });
const personMessage = ({ id, title, text }) => ({ header: `[T-Attention: a message from the user for ${about(id, title)}.]`, body: text });
// The command text of an own task that is handed out: the title, and the notes after an empty line.
function handoutText(title, notes) {
  const whole = String(notes || '').trim() ? `${title}\n\n${String(notes).replace(/\r\n?/g, '\n').trim()}` : String(title);
  return whole.length > TEXT_MAX ? `${whole.slice(0, TEXT_MAX - 1).replace(/[\ud800-\udbff]$/, '')}\u2026` : whole;
}

module.exports = { commandFields, newTaskMessage, instructionMessage, answerMessage, sendBackMessage, personMessage, handoutText, TEXT_MAX, TITLE_MAX };
