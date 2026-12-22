'use strict';
// The words of what the main process shows itself (the permission question, the error pages, the leave question, the sign-in window), in the
// language of the browser's own pages. It evaluates the built dictionary the UI loads (ui/dist/i18n.js), so there is one set of translations.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DICTIONARY = path.join(__dirname, '..', 'ui', 'dist', 'i18n.js');

// language() returns 'zh' or anything else (English). Returns t(sentence).
function createText({ language = () => 'en', read = () => fs.readFileSync(DICTIONARY, 'utf8') } = {}) {
  const engines = new Map();
  const engineFor = lang => {
    if (engines.has(lang)) return engines.get(lang);
    let engine = null;
    try {
      // The built file brings its own key registry, which reads the language from localStorage.
      const sandbox = { localStorage: { getItem: key => (key === 'ta-lang' ? lang : null), setItem() {}, removeItem() {} } };
      sandbox.window = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(read(), sandbox);
      engine = sandbox.I18n || null;
    } catch { /* English */ }
    engines.set(lang, engine);
    return engine;
  };
  return sentence => {
    if (language() !== 'zh') return sentence;
    const engine = engineFor('zh');
    return engine ? engine.t(sentence) : sentence;
  };
}

module.exports = { createText };
