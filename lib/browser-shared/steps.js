// The readable line for one command ("Step texts" in docs/design/browser-side-panel.md and "Sites" in docs/design/browser-permissions.md).
// A step is { key, args }: the key names the sentence, the args fill it, so a locale layer can be added later without touching the gate.
// Typed text, key characters and secret values are never part of a step: the only text of a page that can enter one is the
// accessible name of the target (info.name), cut to NAME_MAX characters.
import { siteOf } from './site.js';

export const NAME_MAX = 40;
const OPEN = '“';
const CLOSE = '”';

// A name for a step: plain text, whitespace collapsed, cut to 40 characters with an ellipsis. '' when there is none.
export function stepName(name) {
  if (typeof name !== 'string') return '';
  const text = name.replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > NAME_MAX ? chars.slice(0, NAME_MAX).join('') + '…' : text;
}

const KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right' };

const count = v => (Array.isArray(v) ? v.length : 0);
const site = url => {
  const s = typeof url === 'string' ? siteOf(url) : null;
  return s ? s.label : '';
};

// -> { key, args } for a command. p: the command's params; info: { name } the target's name when the gate has one.
export function stepOf(method, p, info) {
  p = p && typeof p === 'object' ? p : {};
  const name = stepName(info && info.name);
  const named = key => ({ key: name ? key : key + '.plain', args: name ? { name } : {} });
  switch (method) {
    case 'tabs.open': return { key: 'tabs.open', args: { site: site(p.url) } };
    case 'tabs.navigate':
      if (p.action === 'back' || p.action === 'forward' || p.action === 'reload') return { key: 'tabs.navigate.' + p.action, args: {} };
      return { key: 'tabs.navigate.go', args: { site: site(p.url) } };
    case 'tabs.close': case 'tabs.activate': case 'page.wait': case 'page.screenshot': case 'page.console': case 'page.eval':
    case 'input.scroll': case 'record.start': case 'record.stop': case 'record.mark': case 'net.start': case 'net.stop': case 'downloads.list':
    case 'downloads.wait': case 'tabs.list': case 'tabs.reveal': case 'debug.detach':
      return { key: method, args: {} };
    case 'page.snapshot': case 'page.query': return { key: 'page.read', args: {} };
    case 'net.list': case 'net.get': return { key: 'net.read', args: {} };
    case 'input.click': return named('input.click');
    case 'input.type': return named('input.type');
    case 'input.paste': return named('input.paste');
    case 'input.hover': return named('input.hover');
    case 'input.select': return named('input.select');
    case 'input.drag': return named('input.drag');
    case 'input.check': return named(p.checked === false ? 'input.uncheck' : 'input.check');
    case 'input.press': {
      // Only the name of a named key; a character is never kept.
      const k = typeof p.key === 'string' && !(p.modifiers && p.modifiers.length) ? KEYS[p.key.toLowerCase()] : '';
      return k ? { key: 'input.press.named', args: { key: k } } : { key: 'input.press.other', args: {} };
    }
    case 'input.fill': return { key: 'input.fill', args: { n: count(p.fields) } };
    case 'input.upload': return { key: 'input.upload', args: { n: count(p.files) } };
    case 'page.fetch': {
      const m = typeof p.method === 'string' ? p.method : 'GET';
      return /^[A-Za-z]{1,10}$/.test(m) ? { key: 'page.fetch', args: { method: m.toUpperCase() } } : { key: 'page.fetch.plain', args: {} };
    }
    case 'page.dialog': return { key: p.action === 'accept' || p.action === 'dismiss' ? 'page.dialog.answer' : 'page.dialog.check', args: {} };
    default: return { key: 'command', args: {} };
  }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quoted = name => OPEN + name + CLOSE;

// Present tense, for the step list: "Clicking “Send”".
const NOW = {
  'tabs.open': a => (a.site ? `Opening ${a.site}` : 'Opening a page'),
  'tabs.navigate.go': a => (a.site ? `Going to ${a.site}` : 'Going to a page'),
  'tabs.navigate.back': () => 'Going back',
  'tabs.navigate.forward': () => 'Going forward',
  'tabs.navigate.reload': () => 'Reloading the page',
  'tabs.close': () => 'Closing the tab',
  'tabs.activate': () => 'Showing the tab',
  'tabs.reveal': () => 'Showing the tab',
  'tabs.list': () => 'Listing the tabs',
  'debug.detach': () => 'Releasing the page',
  'page.read': () => 'Reading the page',
  'page.wait': () => 'Waiting for the page',
  'page.screenshot': () => 'Taking a picture of the page',
  'page.console': () => 'Reading the page’s console',
  'net.start': () => 'Starting the network log',
  'net.stop': () => 'Stopping the network log',
  'net.read': () => 'Reading the network log',
  'record.start': () => 'Starting a recording',
  'record.stop': () => 'Stopping the recording',
  'record.mark': () => 'Marking the recording',
  'input.click': a => `Clicking ${quoted(a.name)}`,
  'input.click.plain': () => 'Clicking on the page',
  'input.type': a => `Typing into ${quoted(a.name)}`,
  'input.type.plain': () => 'Typing',
  'input.paste': a => `Pasting into ${quoted(a.name)}`,
  'input.paste.plain': () => 'Pasting',
  'input.press.named': a => `Pressing ${a.key === 'Up' || a.key === 'Down' || a.key === 'Left' || a.key === 'Right' ? a.key + ' arrow' : a.key}`,
  'input.press.other': () => 'Pressing a key',
  'input.hover': a => `Pointing at ${quoted(a.name)}`,
  'input.hover.plain': () => 'Pointing at the page',
  'input.scroll': () => 'Scrolling',
  'input.select': a => `Choosing in ${quoted(a.name)}`,
  'input.select.plain': () => 'Choosing an option',
  'input.fill': a => `Filling ${plural(a.n, 'field', 'fields')}`,
  'input.check': a => `Checking ${quoted(a.name)}`,
  'input.check.plain': () => 'Checking a box',
  'input.uncheck': a => `Unchecking ${quoted(a.name)}`,
  'input.uncheck.plain': () => 'Unchecking a box',
  'input.drag': a => `Dragging ${quoted(a.name)}`,
  'input.drag.plain': () => 'Dragging an item',
  'input.upload': a => `Uploading ${plural(a.n, 'file', 'files')}`,
  'page.fetch': a => `Sending a ${a.method} request`,
  'page.fetch.plain': () => 'Sending a request',
  'page.eval': () => 'Running a script in the page',
  'page.dialog.answer': () => 'Answering a page dialog',
  'page.dialog.check': () => 'Checking for a page dialog',
  'downloads.list': () => 'Checking downloads',
  'downloads.wait': () => 'Waiting for a download',
  command: () => 'Running a command'
};

// Imperative, for the list of decisions ("Click “Send invoice”", "Upload 2 files", "Go to partner.example"). Steps that are not
// listed here use the present tense text.
const IMPERATIVE = {
  'tabs.open': a => (a.site ? `Open ${a.site}` : 'Open a page'),
  'tabs.navigate.go': a => (a.site ? `Go to ${a.site}` : 'Go to a page'),
  'tabs.navigate.back': () => 'Go back',
  'tabs.navigate.forward': () => 'Go forward',
  'tabs.navigate.reload': () => 'Reload the page',
  'input.click': a => `Click ${quoted(a.name)}`,
  'input.click.plain': () => 'Click on the page',
  'input.type': a => `Type into ${quoted(a.name)}`,
  'input.type.plain': () => 'Type',
  'input.paste': a => `Paste into ${quoted(a.name)}`,
  'input.paste.plain': () => 'Paste',
  'input.press.named': a => `Press ${a.key === 'Up' || a.key === 'Down' || a.key === 'Left' || a.key === 'Right' ? a.key + ' arrow' : a.key}`,
  'input.press.other': () => 'Press a key',
  'input.hover': a => `Point at ${quoted(a.name)}`,
  'input.hover.plain': () => 'Point at the page',
  'input.select': a => `Choose in ${quoted(a.name)}`,
  'input.select.plain': () => 'Choose an option',
  'input.fill': a => `Fill ${plural(a.n, 'field', 'fields')}`,
  'input.check': a => `Check ${quoted(a.name)}`,
  'input.check.plain': () => 'Check a box',
  'input.uncheck': a => `Uncheck ${quoted(a.name)}`,
  'input.uncheck.plain': () => 'Uncheck a box',
  'input.drag': a => `Drag ${quoted(a.name)}`,
  'input.drag.plain': () => 'Drag an item',
  'input.upload': a => `Upload ${plural(a.n, 'file', 'files')}`,
  'page.fetch': a => `Send a ${a.method} request`,
  'page.fetch.plain': () => 'Send a request',
  'page.eval': () => 'Run a script in the page',
  'page.dialog.answer': () => 'Answer a page dialog'
};

function render(table, step) {
  const key = step && step.key;
  const args = (step && step.args) || {};
  const f = table[key] || NOW[key];
  if (!f) return String(key || '');
  // A name that arrives in args is cut again, so a step built anywhere obeys the same limit.
  return f(args.name !== undefined ? { ...args, name: stepName(args.name) } : args);
}

export function stepText(step) {
  return render(NOW, step);
}

export function stepImperative(step) {
  return render(IMPERATIVE, step);
}
