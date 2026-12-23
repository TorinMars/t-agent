// The pure parts of "Topics bound to sessions" in the editor and in tcli (docs/design/mind-map-session-links.md): who a topic sends to, the message a send is
// prefilled with, which topics it marks, and what the mark of a bound topic shows. Nothing here touches the page or the session service.
import { inlineText } from './markdown.mjs';

export const SEND_MAX = 20000; // characters of a message
export const INDENT = '  ';

// The nearest topic on the way to the root that is bound (the topic itself counts). `path`: the topics from the root to the topic. Null when none is.
export const boundTopic = path => { for (let at = (path || []).length - 1; at >= 0; at -= 1) if (path[at].session) return path[at]; return null; };

// A topic's text as plain text: the inline markdown marks taken off, its line breaks kept.
const plain = value => String(value == null ? '' : value).split(/\r\n?|\n/).map(line => inlineText(line).trim()).filter(Boolean).join('\n');
const noteOf = node => String(node.note || '').replace(/\r\n?/g, '\n').trim();

// The outline lines of `nodes` at `level`: "- text", its further lines and its note under it. With `skipSent` a topic that is marked sent is left out; what
// is under it and not sent yet takes its place.
function outline(nodes, level, skipSent, lines, ids) {
  const pad = INDENT.repeat(level);
  for (const node of nodes || []) {
    if (skipSent && node.sent) { outline(node.children, level, skipSent, lines, ids); continue; }
    const [first = '', ...more] = plain(node.topic).split('\n');
    lines.push(`${pad}- ${first}`);
    for (const line of [...more, ...(noteOf(node) ? noteOf(node).split('\n') : [])]) lines.push(line.trim() ? `${pad}${INDENT}${line}` : '');
    ids.push(node.id);
    outline(node.children, level + 1, skipSent, lines, ids);
  }
}

// The message of a send and the topics it marks: { text, ids }. `mode` 'topic': the topic's text, its note after a blank line, and with `subtopics` what is
// under it (sent ones too: the person sends this topic on purpose). `mode` 'subtopics' (of the bound topic): the topic's text as the heading line, then the
// outline of what is not sent yet; the topic itself is not marked, and `ids` is empty when nothing is left to send.
export function buildMessage(node, { mode = 'topic', subtopics = true } = {}) {
  const lines = [];
  const ids = [];
  if (mode === 'subtopics') {
    const items = [];
    outline(node.children, 0, true, items, ids);
    const head = plain(node.topic);
    return { text: ids.length ? [head, items.join('\n')].filter(Boolean).join('\n\n') : '', ids };
  }
  const head = [plain(node.topic), noteOf(node)].filter(Boolean).join('\n\n');
  if (subtopics) outline(node.children, 0, false, lines, ids);
  return { text: [head, lines.join('\n')].filter(Boolean).join('\n\n'), ids: [node.id, ...ids] };
}

// Whether something under the topic is not sent yet.
export const hasUnsent = node => (node.children || []).some(child => !child.sent || hasUnsent(child));

// The words of the states of a session.
const ACTIVITY_WORDS = { idle: 'Idle', working: 'Working', needs: 'Needs you' };
export function stateText(resolved, t, available = true) {
  const state = available && resolved ? resolved.state : 'unsupported';
  if (state === 'missing') return t('Session not found');
  if (state === 'loading') return t('Loading...');
  if (state === 'offline') return t('Offline');
  if (state !== 'ok') return t('This engine is too old to show the session');
  return t(ACTIVITY_WORDS[resolved.item.activity] || 'Idle');
}

// What the mark shows: { key, tone, mark: 'glyph' | 'ring' | 'warning', word }. Only the states that need the eye have a word.
export function markOf(resolved, available = true) {
  const state = available && resolved ? resolved.state : 'unsupported';
  if (state === 'missing') return { key: 'missing', tone: 'missing', mark: 'warning', word: 'Session not found' };
  if (state !== 'ok') return { key: state, tone: 'grey', mark: 'ring', word: null };
  const activity = resolved.item.activity;
  if (activity === 'needs') return { key: 'needs', tone: 'notice', mark: 'glyph', word: 'Needs you' };
  if (activity === 'working') return { key: 'working', tone: 'working', mark: 'glyph', word: 'Working' };
  return { key: 'idle', tone: 'grey', mark: 'glyph', word: null };
}

export const sessionName = (resolved, t) => (resolved && resolved.item && resolved.item.name) || t('Session');
export const accessibleName = (resolved, t, available = true) => `${t('Session')}: ${resolved && resolved.item && resolved.item.name ? `${keep(resolved.item.name)}, ` : ''}${stateText(resolved, t, available)}`;
const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);
export function tooltipText(resolved, t, available = true) {
  const item = available && resolved && resolved.state !== 'missing' ? resolved.item : null;
  const lines = [];
  if (item && item.title) lines.push(keep(item.title));
  if (item && item.name && item.name !== item.title) lines.push(keep(item.name));
  if (item && item.engineName) lines.push(item.engineName);
  lines.push(stateText(resolved, t, available));
  return lines.join('\n');
}

// What a send would do now, from the live state: { line, disabled } (the line under the message of the send dialog, in English; `t` translates).
export function sendState(resolved, t) {
  const state = resolved ? resolved.state : 'unsupported';
  if (state !== 'ok') return { line: stateText(resolved, t), disabled: true };
  const item = resolved.item;
  if (item.asking) return { line: t('Claude is waiting for your answer in this session: answer there first.'), disabled: true };
  if (item.activity === 'working') return { line: t('The session is working: the message waits until it is free (up to 10 minutes).'), disabled: false };
  if (!item.running) return { line: t('The session is not running: it is opened first.'), disabled: false };
  return { line: t('The session is idle: the message is sent at once.'), disabled: false };
}

// The sessions of the bind dialog that match what was typed: every word somewhere in the task, the session or the engine name, any case. The order stays.
export function filterSessions(items, query) {
  const words = String(query || '').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return (Array.isArray(items) ? items : []).filter(item => {
    if (!item || !item.ref) return false;
    const text = `${item.title || ''} ${item.name || ''} ${item.engineName || ''}`.toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
}
