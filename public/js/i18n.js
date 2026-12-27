// UI language switch: English (default) / Chinese.
// All source text is English. When Chinese is selected, this module translates it:
//   1. a MutationObserver translates DOM text nodes and title / placeholder / aria-label ... attributes
//      (static HTML, content rendered later by JS, and toasts are all covered);
//   2. alert / confirm / prompt are wrapped;
//   3. I18n.t() is available for text that does not go through the DOM (terminal output, downloads).
// Dictionaries live in i18n-zh-*.js as I18n.add({ 'English text': '<Chinese text>' }). A key may contain {1}, {2} ... placeholders
// for the variable parts of a sentence; the same placeholders appear in the Chinese value and may be reordered.
// Text without an entry is shown unchanged. Switching the language reloads the page so everything is rendered again.
// The language is also kept in the `ta-lang` cookie, so the server leaves the dictionaries out of the pages for English readers (lib/static-assets.js).
// When Chinese is wanted and the page came without them (the cookie was not set yet), they are fetched here and the page is translated again.
// User content (Markdown documents, terminals, the editor, task / file names ...) is never translated: it is excluded by
// the SKIP selector below or by translate="no" (no exact key and no pattern of any dictionary applies to such a node), and where it is only a part of a
// translated string (a sentence or a label that names it) by I18n.keep().
(() => {
  const KEY = 'ta-lang';
  const LANGS = ['en', 'zh'];
  const HAS_DOM = typeof document !== 'undefined';
  const LETTER = /[A-Za-z]/;
  // Browser storage only through its registry (public/js/local-keys.js, loaded first); without it (a page that does not load it) English.
  const keys = () => (typeof TALocalKeys !== 'undefined' ? TALocalKeys : null);
  const readStored = () => { const store = keys(); return store ? store.get(KEY) : null; };
  let lang = LANGS.includes(readStored()) ? readStored() : 'en';

  const exact = new Map();
  const templates = []; // { regex, slots, value, weight }
  const cache = new Map();
  const norm = text => text.replace(/\s+/g, ' ');
  const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function add(entries) {
    for (const [source, target] of Object.entries(entries)) {
      const key = norm(source).trim();
      if (!/\{\d+\}/.test(key)) { exact.set(key, target); continue; }
      const slots = [];
      const parts = key.split(/(\{\d+\})/);
      // A template with almost no fixed text (such as "{1}s" for a duration) must only match numbers, otherwise it would
      // also match unrelated words ("docs" -> "doc" + "s").
      const weight = parts.reduce((sum, part) => sum + (/^\{\d+\}$/.test(part) ? 0 : part.trim().length), 0);
      const capture = weight < 4 ? '(\\d+(?:\\.\\d+)?)' : '([\\s\\S]*?)';
      const pattern = parts.map(part => {
        const slot = /^\{(\d+)\}$/.exec(part);
        if (slot) { slots.push(slot[1]); return capture; }
        return escapeRegex(part);
      }).join('');
      templates.push({ regex: new RegExp(`^${pattern}$`), slots, value: target, weight });
    }
    templates.sort((a, b) => b.weight - a.weight);
    cache.clear();
    if (afterAdd) afterAdd();
  }
  let afterAdd = null;

  function translateCore(core, depth) {
    const hit = exact.get(core);
    if (hit !== undefined) return hit;
    if (depth > 2) return core;
    for (const template of templates) {
      const match = template.regex.exec(core);
      if (!match) continue;
      return template.value.replace(/\{(\d+)\}/g, (all, number) => {
        const index = template.slots.indexOf(number);
        return index < 0 ? all : translateCore(match[index + 1].trim(), depth + 1);
      });
    }
    // "A · B · C" is assembled from separately translatable parts (status lines, version labels ...).
    if (core.includes(' \u00b7 ')) {
      const parts = core.split(' \u00b7 ');
      const translated = parts.map(part => translateCore(part, depth + 1));
      if (translated.some((part, index) => part !== parts[index])) return translated.join(' \u00b7 ');
    }
    return core;
  }

  // The person's own words inside a string that is translated (a name in a sentence, a title composed with a label). keep() puts an invisible mark
  // (U+2063) around them; t() takes the marked part out before any dictionary looks at the string and puts it back as it was, marks included, so a
  // second pass over the same text (the observer sees its own change) leaves it alone too. In English nothing is marked.
  const MARK = '\u2063';
  const MARKED = /\u2063([^\u2063]*)\u2063/g;
  const keep = value => (lang === 'zh' && value !== undefined && value !== null && value !== '' ? `${MARK}${String(value).split(MARK).join('')}${MARK}` : value);

  function t(text) {
    if (lang !== 'zh' || typeof text !== 'string' || !LETTER.test(text)) return text;
    const cached = cache.get(text);
    if (cached !== undefined) return cached;
    const kept = [];
    const masked = text.includes(MARK) ? text.replace(MARKED, whole => `${MARK}${kept.push(whole) - 1}${MARK}`) : text;
    const [, lead, core, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(masked);
    const translated = translateCore(norm(core), 0);
    const rebuilt = translated === norm(core) ? masked : lead + translated + tail;
    const result = kept.length ? rebuilt.replace(MARKED, (all, index) => kept[Number(index)]) : rebuilt;
    if (cache.size > 3000) cache.clear();
    cache.set(text, result);
    return result;
  }

  // The cookie tells the server which page to send (with or without the Chinese dictionaries); it holds the language only.
  const COOKIE = /(?:^|;\s*)ta-lang=zh(?:;|$)/;
  function writeCookie(value) {
    if (!HAS_DOM) return;
    try { document.cookie = value === 'zh' ? `${KEY}=zh; path=/; max-age=31536000; SameSite=Lax` : `${KEY}=; path=/; max-age=0; SameSite=Lax`; } catch { /* cookies blocked */ }
  }

  function set(next) {
    if (!LANGS.includes(next) || next === lang) return;
    if (keys()) keys().set(KEY, next); // private mode: not remembered, the next load falls back to English
    // The language is the person's on every device and engine (docs/design/shared-page-state.md): the shared page state takes it too.
    if (HAS_DOM && window.TAPageState) window.TAPageState.store.setItem(KEY, next);
    writeCookie(next);
    if (HAS_DOM) location.reload();
    lang = next;
  }

  // The text of a failed request, from its JSON body: its `error`, except for a code that needs a detail of the body to make sense to the person.
  // Translate, speech and upload call the server from separate scripts with no shared request helper, so they all come here.
  const errorOf = body => (body && body.error === 'LINKED_PROVIDER_OFFLINE' && body.provider ? `${body.provider} is offline, so this is not available right now` : body && body.error);

  // A sentence in Chinese whatever the language of the page is: a message the page writes for the person follows the language of what it answers
  // ("Decisions that wait for the person", docs/design/claude-chat-decisions.md). `loadZh` fetches the dictionary for a page that came without it and
  // resolves whether it is there; `zh` returns the English text until then.
  const zh = text => translateCore(norm(text).trim(), 0);
  let zhAsked = null;
  const loadZh = () => {
    if (!HAS_DOM || exact.size) return Promise.resolve(exact.size > 0);
    zhAsked = zhAsked || new Promise(resolve => {
      const script = document.createElement('script');
      const src = '/js/i18n-zh-ui.js';
      script.src = typeof window.TAAsset === 'function' ? window.TAAsset(src) : src;
      script.onload = () => resolve(true);
      script.onerror = () => { zhAsked = null; script.remove(); resolve(false); };
      document.head.append(script);
    });
    return zhAsked;
  };

  const api = { t, keep, add, set, zh, loadZh, get: () => lang, toggle: () => set(lang === 'en' ? 'zh' : 'en'), languages: () => LANGS.slice(), errorOf };

  if (HAS_DOM) {
    const ATTRS = ['title', 'placeholder', 'aria-label', 'data-tip', 'alt'];
    const SKIP = 'script,style,.xterm,.markdown-body,.md-code-block,[translate="no"]';
    const skipped = el => !!(el && el.closest && el.closest(SKIP));

    const fixText = node => {
      const value = node.nodeValue;
      if (!value || !LETTER.test(value) || !node.parentNode || node.parentNode.nodeName === 'TEXTAREA' || skipped(node.parentElement)) return; // no parent: already removed again
      const next = t(value);
      if (next !== value) node.nodeValue = next;
    };
    const fixAttrs = el => {
      if (!el.getAttribute || skipped(el)) return;
      for (const name of ATTRS) {
        const value = el.getAttribute(name);
        if (value && LETTER.test(value)) { const next = t(value); if (next !== value) el.setAttribute(name, next); }
      }
    };
    const walk = root => {
      if (root.nodeType === 3) return fixText(root);
      if (root.nodeType !== 1 || skipped(root)) return;
      fixAttrs(root);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: node => (node.nodeType === 1 && node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === 3) fixText(node); else fixAttrs(node);
      }
    };

    // Toggle buttons show the name of the OTHER language (the names themselves are never translated).
    const wireToggles = () => {
      document.querySelectorAll('[data-lang-toggle]').forEach(button => {
        button.setAttribute('translate', 'no');
        const text = `${button.dataset.langIcon || ''}${lang === 'en' ? '\u4e2d\u6587' : 'English'}`;
        if (button.textContent !== text) button.textContent = text;
        button.title = lang === 'en' ? 'Switch to Chinese' : '\u5207\u6362\u4e3a\u82f1\u6587 (Switch to English)';
        if (!button.dataset.langBound) { button.dataset.langBound = '1'; button.addEventListener('click', () => api.toggle()); }
      });
    };

    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    if (lang === 'zh') {
      // What the person selects and copies leaves the page without the marks of keep(). A copy that a part of the page handles itself (the
      // terminal, the editor) is left alone.
      window.addEventListener('copy', event => {
        if (event.defaultPrevented || !event.clipboardData) return;
        const text = String(document.getSelection() || '');
        if (!text.includes(MARK)) return;
        event.clipboardData.setData('text/plain', text.split(MARK).join(''));
        event.preventDefault();
      });
      // Observe while the document is still being parsed, so the first paint is already in Chinese.
      const observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'childList') record.addedNodes.forEach(walk);
          else if (record.type === 'characterData') fixText(record.target);
          else if (record.type === 'attributes') fixAttrs(record.target);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
      for (const fn of ['alert', 'confirm', 'prompt']) {
        const original = window[fn];
        if (typeof original === 'function') window[fn] = (message, ...rest) => original.call(window, t(String(message === undefined ? '' : message)), ...rest);
      }
    }
    let cookieZh = false;
    try { cookieZh = COOKIE.test(document.cookie); } catch { /* cookies blocked */ }
    if (cookieZh !== (lang === 'zh')) writeCookie(lang);
    // Chinese, but the page came without the dictionaries: fetch them, and translate the page again as each one arrives. They are asked for by the
    // hash of their content when the page carries it (window.TAAsset, lib/static-assets.js: cached for a year), else by their plain address.
    const DICTIONARIES = ['/js/i18n-zh-ui.js', '/js/i18n-zh-server.js', '/js/i18n-zh-extra.js'];
    const loadDictionaries = () => {
      let pending = 0;
      afterAdd = () => { if (!pending) pending = setTimeout(() => { pending = 0; walk(document.documentElement); }, 0); };
      for (const src of DICTIONARIES) {
        const script = document.createElement('script');
        script.src = typeof window.TAAsset === 'function' ? window.TAAsset(src) : src;
        script.async = false;
        document.head.append(script);
      }
    };
    const ready = () => {
      if (lang === 'zh' && !document.querySelector('script[src^="/js/i18n-zh-"]')) loadDictionaries();
      if (lang === 'zh') walk(document.documentElement);
      wireToggles();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
  }

  if (typeof window !== 'undefined') window.I18n = api;
  // The Android app's native screens follow the person's choice ("The Android app" in docs/design/interface-language.md): each load tells the app's own
  // listener (WebView puts `tagentApp` on the window; the iPhone app's handler is elsewhere and gets nothing) the chosen language as fixed words, and
  // nothing while the person never chose, so the app keeps the phone's language. A language chosen on another device reloads the page, which tells it again.
  if (typeof window !== 'undefined') {
    try {
      const chosen = readStored();
      const app = Object.prototype.hasOwnProperty.call(window, 'tagentApp') ? window.tagentApp : null;
      if (LANGS.includes(chosen) && app && app !== window && typeof app.postMessage === 'function') app.postMessage(`lang:${chosen}`);
    } catch { /* not in the app, or storage blocked */ }
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
