'use strict';
// "Decisions that wait for the person" in a Claude chat (docs/design/claude-chat-decisions.md): the tools Claude gets for them, the limits of what it may
// record, and the message an answer from the page sends. No state: services/claude-chat-decisions.js keeps the decisions.
const SERVER = 't-agent-decisions';
const PREFIX = `mcp__${SERVER}__`;
const RECORD_TOOL = `${PREFIX}record_decision`;
const CLOSE_TOOL = `${PREFIX}close_decision`;
const LIST_TOOL = `${PREFIX}list_decisions`;
const TOOL_NAMES = [RECORD_TOOL, CLOSE_TOOL, LIST_TOOL];

const LIMITS = Object.freeze({ question: 200, reason: 300, minOptions: 2, maxOptions: 4, label: 40, consequence: 120, note: 200, answer: 2000, open: 10, finished: 30 });

const PROMPT = 'When your answer asks the person to decide something and you go on without their reply, also record it with the record_decision tool: the chat then keeps the question in view until it is answered. Write it in the language of your answer. When you cannot go on without the reply, use AskUserQuestion as usual instead. When the person answers in their own words, or the matter is settled or no longer applies, close it with close_decision. Do not record rhetorical or courtesy questions.';

const DESCRIPTIONS = {
  record_decision: 'Record a question the person still has to decide while you go on working. The chat keeps it in view until it is answered. Returns at once with the decision\'s id: do not wait for the answer. When you cannot go on without the answer, use AskUserQuestion instead.',
  close_decision: 'Close a recorded decision: the person answered it in their own words, or it is settled or no longer applies.',
  list_decisions: 'List the decisions that are still open in this chat.',
};

const refuse = message => Object.assign(new Error(message), { refusal: true });
// One line of text, within its length.
function line(value, name, max, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    throw refuse(`${name} is required.`);
  }
  if (typeof value !== 'string') throw refuse(`${name} must be text.`);
  const text = value.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
  if (!text) {
    if (optional) return null;
    throw refuse(`${name} is required.`);
  }
  if (Array.from(text).length > max) throw refuse(`${name} is too long: at most ${max} characters.`);
  return text;
}

// The position of the option named by `value`, or a refusal.
function optionNamed(options, value, name, { optional = false } = {}) {
  const label = line(value, name, LIMITS.label, { optional });
  if (label === null) return null;
  const at = options.findIndex(option => option.label === label);
  if (at < 0) throw refuse(`${name} must be the label of one of the options.`);
  return at;
}

// What record_decision was given -> { question, reason, options: [{ label, consequence }], recommended, going_with } (positions of options).
function readDecision(input) {
  const given = input && typeof input === 'object' ? input : {};
  const question = line(given.question, 'question', LIMITS.question);
  const reason = line(given.reason, 'reason', LIMITS.reason, { optional: true });
  const list = Array.isArray(given.options) ? given.options : null;
  if (!list || list.length < LIMITS.minOptions || list.length > LIMITS.maxOptions) throw refuse(`options must be a list of ${LIMITS.minOptions} to ${LIMITS.maxOptions} choices.`);
  const options = list.map((item, i) => ({
    label: line(item?.label, `options[${i}].label`, LIMITS.label),
    consequence: line(item?.consequence, `options[${i}].consequence`, LIMITS.consequence),
  }));
  if (new Set(options.map(option => option.label)).size !== options.length) throw refuse('Each option needs a label of its own.');
  return {
    question, reason, options,
    recommended: optionNamed(options, given.recommended, 'recommended'),
    going_with: optionNamed(options, given.going_with, 'going_with', { optional: true }),
  };
}

// ---- the message an answer sends ----
// The question without its closing punctuation (\u escapes: the full-width marks).
const core = question => question.replace(/[\s?.!:\u3002\uff01\uff1a\uff1f]+$/, '');
const englishAnswer = (question, { label = null, text = null }) => `About "${core(question)}": ${label === null ? text : `I choose ${label}.`}`;
// The finished text a page sends along (it holds the other languages) must be about this question and this answer, and nothing much besides.
function checkAnswerMessage(message, question, { label = null, text = null }) {
  const answer = label === null ? text : label;
  return typeof message === 'string' && message.includes(core(question)) && message.includes(answer) && message.length <= core(question).length + answer.length + 80;
}

// The in-process MCP server of one chat process (the SDK's createSdkMcpServer). `run` = { record(input, toolUseId), close(input), list() }, each
// returning the text for Claude or throwing a refusal. null when the SDK has no such thing.
function createDecisionServer(sdk, z, run) {
  if (typeof sdk?.createSdkMcpServer !== 'function' || typeof sdk.tool !== 'function') return null;
  const answer = work => {
    try { return { content: [{ type: 'text', text: work() }] }; } catch (error) {
      return { content: [{ type: 'text', text: error.refusal ? error.message : 'The decision could not be saved.' }], isError: true };
    }
  };
  // Lenient shapes: the limits are checked by readDecision, which says in plain words what is wrong.
  const option = z.object({ label: z.string().describe(`Short name of the choice, at most ${LIMITS.label} characters`), consequence: z.string().describe(`One line: what follows from it, at most ${LIMITS.consequence} characters`) });
  const define = (name, shape, handler, readOnly = false) => sdk.tool(name, DESCRIPTIONS[name], shape, handler, { annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false } });
  return sdk.createSdkMcpServer({
    name: SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      define('record_decision', {
        question: z.string().describe(`The question in one sentence, at most ${LIMITS.question} characters`),
        reason: z.string().optional().describe(`Why it matters, at most ${LIMITS.reason} characters`),
        options: z.array(option).describe(`${LIMITS.minOptions} to ${LIMITS.maxOptions} choices`),
        recommended: z.string().describe('The label of the option you recommend'),
        going_with: z.string().optional().describe('The label of the option you go on with for now, if you do'),
      }, async (args, extra) => answer(() => run.record(args, extra?._meta?.['claudecode/toolUseId'] || null))),
      define('close_decision', {
        id: z.string().describe('The id record_decision or list_decisions gave'),
        outcome: z.string().describe('"answered" (the person answered it) or "no_longer_needed"'),
        choice: z.string().optional().describe('With "answered": the label of the option the person chose, if it is one of them'),
        note: z.string().optional().describe(`One line on how it was settled, at most ${LIMITS.note} characters`),
      }, async args => answer(() => run.close(args))),
      define('list_decisions', {}, async () => answer(() => run.list()), true),
    ],
  });
}

module.exports = {
  SERVER, RECORD_TOOL, CLOSE_TOOL, LIST_TOOL, TOOL_NAMES, LIMITS, PROMPT, DESCRIPTIONS,
  refuse, line, readDecision, optionNamed, englishAnswer, checkAnswerMessage, createDecisionServer,
};
