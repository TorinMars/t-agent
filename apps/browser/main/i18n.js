'use strict';
// The language of the app: the choice of the Settings page (System, English, Chinese), and `t()` for what the main process shows itself (the menu
// bar, native menus and dialogs). The words are the dictionary the UI pages load (ui/dist/i18n.js, built from public/js/i18n-zh-ui.js), read here in
// a bare context, so there is one dictionary and the packaged app needs no other file. "Language" in docs/design/browser-app-shell.md.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DICTIONARY = path.join(__dirname, '..', 'ui', 'dist', 'i18n.js');

// 'system' follows the computer's language: Chinese for every zh*, else English.
function effectiveLanguage(choice, locale) {
  if (choice === 'en' || choice === 'zh') return choice;
  return /^zh\b|^zh[-_]/i.test(String(locale || '')) ? 'zh' : 'en';
}

let translator = null;
function loadTranslator() {
  const sandbox = { localStorage: { getItem: key => (key === 'ta-lang' ? 'zh' : null), setItem() {}, removeItem() {} } };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(DICTIONARY, 'utf8'), sandbox);
  return sandbox.I18n.t;
}

let language = 'en';
const listeners = new Set();

// The text in the current language; unknown text comes back as it is (English).
function t(text) {
  if (language !== 'zh') return text;
  try { translator ||= loadTranslator(); return translator(text); } catch { return text; }
}

function setLanguage(next) {
  const value = next === 'zh' ? 'zh' : 'en';
  if (value === language) return false;
  language = value;
  for (const listener of listeners) listener(value);
  return true;
}

// The listener hears the new language; returns a function that stops it.
function onLanguageChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

module.exports = { t, setLanguage, getLanguage: () => language, onLanguageChange, effectiveLanguage };
