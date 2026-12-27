// The pure rules of "Decisions that wait for the person" on the page (docs/design/claude-chat-decisions.md, "The page"): which are open, the order of
// the options, when they fit the strip's line, the place of the inline block, the text of an answer and the quote of "Other…". No DOM and no React: test/claude-chat-decisions-page.test.js.
export const DECISION_PREFIX = 'mcp__t-agent-decisions__';
export const RECORD_TOOL = `${DECISION_PREFIX}record_decision`;
export const isDecisionTool = name => String(name || '').startsWith(DECISION_PREFIX);
// The server's limit of a free-text answer (lib/chat-decisions.js).
export const ANSWER_MAX = 2000;

// The list as the page shows it: the server's, with what this page just did and has no answer for yet. [] for an engine without decisions.
export function decisionsOf(chat) {
  const list = chat.decisions;
  if (!list) return [];
  const mine = chat.mine || {};
  return list.map(decision => (mine[decision.id] ? { ...decision, ...mine[decision.id] } : decision));
}
// Newest first.
export const openDecisions = chat => decisionsOf(chat).filter(decision => decision.state === 'open').reverse();

// The recommended option first; the others as Claude gave them.
export const optionOrder = decision => (decision.options || []).map((option, index) => index).sort((a, b) => Number(b === decision.recommended) - Number(a === decision.recommended));

// The width of a text in "latin letters": a CJK or full-width character takes two.
export const textWidth = text => Array.from(String(text || '')).reduce((sum, char) => sum + (/[\u1100-\u115f\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(char) ? 2 : 1), 0);
export const LINE_OPTIONS = 3;
export const LINE_LABEL = 8;
export const LINE_TOTAL = 18;
// Whether one tap in the strip can answer: one open decision with at most three short options.
export function fitsLine(open) {
  if (open.length !== 1) return false;
  const widths = open[0].options.map(option => textWidth(option.label));
  return widths.length <= LINE_OPTIONS && widths.every(width => width <= LINE_LABEL) && widths.reduce((sum, width) => sum + width, 0) <= LINE_TOTAL;
}

// The decision of a record_decision call: by the call's id, else by the id in the call's result.
export function decisionOfCall(decisions, item) {
  const direct = decisions.find(decision => decision.tool_use_id && decision.tool_use_id === item.id);
  if (direct) return direct;
  const found = /d_[0-9a-f]{12}/.exec(String((item.result && item.result.text) || ''));
  return found ? decisions.find(decision => decision.id === found[0]) || null : null;
}

// ── The answer's words ──
// The question without its closing punctuation, as the server cuts it (\u escapes: the full-width marks).
export const coreQuestion = question => String(question || '').replace(/[\s?.!:\u3002\uff01\uff1a\uff1f]+$/, '');
// The language of the message follows the question, not the interface: Chinese when its Han characters are at least as many as its Latin words.
export function questionLang(question) {
  const text = String(question || '');
  if (/[\u3040-\u30ff\uac00-\ud7a3]/.test(text)) return 'en';
  const han = (text.match(/[\u3400-\u9fff]/g) || []).length;
  const words = (text.match(/[A-Za-z]+/g) || []).length;
  return han > 0 && han >= words ? 'zh' : 'en';
}
// The Chinese sentences are entries of the page's dictionaries (public/js/i18n-zh-ui.js); I18n.loadZh() fetches them for an English page.
const zhText = text => (globalThis.I18n && globalThis.I18n.zh ? globalThis.I18n.zh(text) : text);
const fill = (template, values) => template.replace(/\{(\d)\}/g, (all, number) => values[Number(number) - 1]);
const QUOTE = 'About "{1}":';
const CHOSEN = 'About "{1}": I choose {2}.';
const WORDS = 'About "{1}": {2}';

// What the person's message will say, in the language of the question.
export function answerText(question, { label = null, text = null }) {
  const template = label === null ? WORDS : CHOSEN;
  const said = questionLang(question) === 'zh' ? zhText(template) : template;
  return fill(said, [coreQuestion(question), label === null ? text : label]);
}
// The text that "Other…" puts into the input box, before what the person types.
export function quoteOf(question, lang = questionLang(question)) {
  const template = lang === 'zh' ? zhText(QUOTE) : QUOTE;
  // A sentence in full-width punctuation needs no space after it.
  return fill(template, [coreQuestion(question)]) + (template.endsWith(':') ? ' ' : '');
}
// The open decision that `text` answers: it starts with that question's quote and says something after it. null: an ordinary message.
export function matchQuote(text, open) {
  for (const decision of open) {
    for (const lang of ['zh', 'en']) {
      const quote = quoteOf(decision.question, lang).trimEnd();
      if (!String(text).startsWith(quote)) continue;
      const rest = String(text).slice(quote.length).trim();
      if (rest && rest.length <= ANSWER_MAX) return { decision, rest };
    }
  }
  return null;
}
// The draft after "Other…": the quote, then what was typed already (without an earlier quote of an open question).
export function quoted(draft, decision, open) {
  let kept = String(draft || '');
  for (const other of open) {
    for (const lang of ['zh', 'en']) {
      const quote = quoteOf(other.question, lang).trimEnd();
      if (kept.startsWith(quote)) kept = kept.slice(quote.length).trimStart();
    }
  }
  return quoteOf(decision.question) + kept;
}
