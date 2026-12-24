// The web links of a task (docs/design/task-links.md): which URLs are accepted, the name a link gets on its own, and reading a pasted text. Used by
// the page (window.TaskLink), the server (services/task-links.js) and the unit tests. Pure functions, no state.
const TaskLink = (() => {
  const MAX_LINKS = 30;
  const MAX_URL = 2048;
  const MAX_NAME = 60;
  const DEFAULT_NAME_MAX = 28;
  const BLANK = /[\s\u0000-\u001f\u007f-\u009f]+/g;

  // The normalised URL, or '' when it is not allowed: http or https with a host, no user name or password, no white space or control characters.
  function clean(url) {
    if (typeof url !== 'string' || !url || url.length > MAX_URL || !/^https?:\/\/[^\s\u0000-\u001f\u007f-\u009f]+$/i.test(url)) return '';
    try {
      const parsed = new URL(url);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password) return '';
      return parsed.href.length > MAX_URL ? '' : parsed.href;
    } catch { return ''; }
  }

  // The host as it is shown, with the port when it is not the default one.
  function host(url) {
    const good = clean(url);
    return good ? new URL(good).host : '';
  }

  const decode = part => { try { return decodeURIComponent(part); } catch { return part; } };
  const cut = (text, max) => { const chars = [...text]; return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : text; };

  function defaultName(url) {
    const good = clean(url);
    if (!good) return '';
    const parsed = new URL(good);
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parsed.hostname.replace(/^www\./, '') === 'github.com') {
      const [, , kind, third, fourth] = parts;
      if (kind === 'pull' && /^\d+$/.test(third || '')) return `PR #${third}`;
      if (kind === 'issues' && /^\d+$/.test(third || '')) return `Issue #${third}`;
      if (kind === 'actions' && third === 'runs' && /^\d+$/.test(fourth || '')) return `CI run ${fourth}`;
    }
    const where = parsed.host.replace(/^www\./, '');
    const last = parts.length ? decode(parts[parts.length - 1]).replace(BLANK, ' ').trim() : '';
    return cut(last ? `${where} \u00b7 ${last}` : where, DEFAULT_NAME_MAX);
  }

  // A pasted text: one link a line, the URL first and, after white space, an optional name. Empty lines are skipped.
  function parseLines(text) {
    const links = [];
    const rejected = [];
    for (const raw of String(text || '').split(/\r\n|\r|\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const [, first, rest = ''] = line.match(/^(\S+)(?:\s+(.*))?$/);
      const url = clean(first);
      if (!url) { rejected.push(line); continue; }
      links.push({ url, name: [...rest.replace(BLANK, ' ').trim()].slice(0, MAX_NAME).join('').trim() });
    }
    return { links, rejected };
  }

  return { MAX_LINKS, MAX_URL, MAX_NAME, clean, defaultName, host, parseLines };
})();
if (typeof window !== 'undefined') window.TaskLink = TaskLink;
if (typeof module !== 'undefined' && module.exports) module.exports = TaskLink;
