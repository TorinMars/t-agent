'use strict';
// How the menus of context-menu.js, tab-menus.js and bookmark-menus.js reach the screen. Each of those files has a pure function that returns a
// template: items { label, vars?, user?, action?, args?, enabled?, checked?, type?, submenu? }. Here the labels are translated by the window's own UI
// page (the same dictionary and language as the rest of the browser's UI), and the native menu is built and shown.
//   label   English; `{1}`, `{2}` are filled from `vars` after the translation
//   user    true: the label is the person's own text (a tab or bookmark title) and is never translated
// In a test run (TAGENT_BROWSER_HEADLESS=1) no menu is shown: the built menu is kept in globalThis.__taMenus for the test to read and click.

const MAX_LABEL = 60;

// One line, at most `max` characters.
function shorten(text, max = MAX_LABEL) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : line;
}

const fill = (label, vars) => String(label).replace(/\{(\d+)\}/g, (all, n) => (vars && vars[n - 1] !== undefined ? vars[n - 1] : all));

function labelsOf(items, out = []) {
  for (const item of items) {
    if (item.label !== undefined && !item.user) out.push(item.label);
    if (item.submenu) labelsOf(item.submenu, out);
  }
  return out;
}

// Electron's template. `words` maps an English label to its translation; `run(action, args, event)` does what an item says.
function toElectron(items, words, run) {
  return items.map(item => {
    if (item.type === 'separator') return { type: 'separator' };
    const translated = item.user ? item.label : fill(words.get(item.label) ?? item.label, item.vars);
    const out = { label: translated.replace(/&/g, '&&'), enabled: item.enabled !== false };
    if (item.checked !== undefined) { out.type = 'checkbox'; out.checked = item.checked; }
    if (item.id) out.id = item.id;
    if (item.submenu) out.submenu = toElectron(item.submenu, words, run);
    else if (item.action) out.click = (_menuItem, _window, event) => run(item.action, item.args || [], event || {});
    return out;
  });
}

// The translations of `labels` as the UI page of the window gives them; English when it cannot be asked.
async function translations(win, labels) {
  const words = new Map();
  if (!labels.length || !win || win.isDestroyed() || win.webContents.isDestroyed()) return words;
  try {
    const answer = await win.webContents.executeJavaScript(`${JSON.stringify(labels)}.map(label => (window.I18n ? window.I18n.t(label) : label))`);
    labels.forEach((label, at) => words.set(label, answer[at]));
  } catch { /* the page is loading: English */ }
  return words;
}

// createPopup({ electron, headless }) -> popup({ win, kind, template, run, point }); an empty template shows nothing.
function createPopup({ electron, headless }) {
  return async function popup({ win, kind, template, run, point = null }) {
    if (!template.length) return false;
    const words = await translations(win, labelsOf(template));
    if (win.isDestroyed()) return false;
    const built = toElectron(template, words, (action, args, event) => {
      try { run(action, args, event); } catch (error) { console.error('A menu action failed:', error && error.message); }
    });
    if (headless) {
      (globalThis.__taMenus ||= []).push({ kind, items: built });
      return true;
    }
    electron.Menu.buildFromTemplate(built).popup({ window: win, ...(point ? { x: point.x, y: point.y } : {}) });
    return true;
  };
}

module.exports = { shorten, fill, labelsOf, toElectron, createPopup };
