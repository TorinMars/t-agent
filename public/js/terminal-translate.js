// Helpers of the page's translate-and-send (public/js/h5.js): `sanitize` cleans a translation before it is typed into a terminal, and `context` makes the
// session context that goes with the request ("Session context" in docs/design/page-terminal-and-bottom-bar.md). Translation itself runs on the Client
// (POST /api/translate), so remote terminals work too. The old desktop translate form that lived here was removed in 2.88.1.
const TerminalTranslate = (() => {
  // Control characters (including ESC) in the translation must not go into the terminal as-is, otherwise a translation result could inject key sequences; multiple lines are collapsed into one so nothing is submitted early.
  const CONTROLS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g');
  const sanitize = value => String(value).replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim();

  // The tail of the terminal that goes with a translation as reference. At most RECENT_CHARS of plain text (the server cuts at 4,000 as well).
  const RECENT_CHARS = 2000;
  // A line that looks like it holds a secret is not sent. Conservative: a line that only might be one is dropped too (a lost line costs a little context,
  // a leaked key costs much more). The kinds: a private key block, a JWT, a bearer token, a known key prefix, a secret-named assignment (`TOKEN=...`,
  // `password: ...`), and a long run of letters and digits (an opaque key).
  const SECRET_LINE = [
    /-----BEGIN [A-Z ]*PRIVATE KEY/i,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
    /\bBearer\s+[\w.~+/=-]{8,}/i,
    /\b(?:sk|pk|rk)[_-](?:live|test|prod|ant|proj)?[_-]?[A-Za-z0-9_-]{16,}/,
    /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[baprs]|shpat|npm|AKIA|ASIA|AIza|ya29)[_-]?[A-Za-z0-9_-]{12,}/,
    /(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|cookie)s?["']?\s*[:=]\s*["']?[^\s"']{4,}/i,
  ];
  const LONG_TOKEN = /(?:^|[^A-Za-z0-9_-])([A-Za-z0-9_-]{32,})(?:$|[^A-Za-z0-9_-])/;
  function looksSecret(line) {
    if (SECRET_LINE.some(pattern => pattern.test(line))) return true;
    const run = line.match(LONG_TOKEN);
    if (!run || !/[A-Za-z]/.test(run[1]) || !/[0-9]/.test(run[1])) return false;
    // A long kebab-case or snake_case name of several lowercase words (a file or test name) is not a key.
    return run[1].split(/[-_]/).filter(word => /^[a-z]{3,}$/.test(word)).length < 3;
  }
  // Plain text of the end of an xterm buffer (the xterm 5.5 buffer API: `length`, `getLine`, `translateToString`): whole lines from the bottom up until
  // RECENT_CHARS are there, soft-wrapped rows joined, trailing blank lines dropped. Cells carry no escape sequences, so the text is ANSI-free.
  function tail(buffer, limit = RECENT_CHARS) {
    if (!buffer || typeof buffer.getLine !== 'function') return '';
    const lines = [];
    let size = 0;
    let wrapped = ''; // the rows of a wrapped line seen so far, read from the bottom up
    let continued = false; // a wrapped row follows the row being read: its trailing spaces are real text
    for (let y = buffer.length - 1; y >= 0 && size < limit; y--) {
      const row = buffer.getLine(y);
      if (!row) continue;
      const text = row.translateToString(!continued);
      if (row.isWrapped) { wrapped = text + wrapped; continued = true; continue; }
      const line = (text + wrapped).replace(/\s+$/, '');
      wrapped = '';
      continued = false;
      if (!lines.length && !line) continue; // blank lines at the end
      lines.unshift(line);
      size += line.length + 1;
    }
    if (wrapped.trim()) lines.unshift(wrapped.replace(/\s+$/, '')); // the first row left in the buffer is the middle of a line
    return lines.join('\n');
  }
  // The `context` of POST /api/translate: { title, recent }, or null when there is nothing to send. `recent` is the end of `buffer` without the lines that look
  // like secrets, at most RECENT_CHARS long.
  function context(buffer, title) {
    let recent = '';
    try { recent = tail(buffer).split('\n').filter(line => !looksSecret(line)).join('\n'); } catch { recent = ''; }
    recent = recent.slice(-RECENT_CHARS).replace(/^\s*\n/, '').replace(/\s+$/, '');
    const name = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    return name || recent ? { title: name, recent } : null;
  }
  // Does the text contain Chinese (a CJK ideograph)? A reviewed translation that has some again must be translated again, one without is sent as it is.
  const CJK = new RegExp('[\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff]');
  const hasChinese = value => CJK.test(String(value));
  // "When you press Send" (`typed`: 'typed', 'translated' or 'box') and "When you release the mic" (`release`, a voice outcome
  // '<translate|spoken>-<send|box>'), as they act: while no translator is there (this engine's, or a linked one) nothing is translated, and a translated
  // release is its as-spoken form.
  const RELEASES = { send_translated: 'translate-send', send_spoken: 'spoken-send', box_translated: 'translate-box', box_spoken: 'spoken-box' };
  const sendFirst = config => {
    const there = Boolean(config && (config.shared_from || (config.enabled && config.hasApiKey)));
    const typed = there && (config.typed_send === 'translated' || config.typed_send === 'box') ? config.typed_send : 'typed';
    const release = (config && RELEASES[config.voice_release]) || 'spoken-send';
    return { typed, release: there ? release : release.replace('translate-', 'spoken-') };
  };
  // Is there something a send translates on its own: Chinese, and not a command ("/...", "!...")?
  const translatable = text => hasChinese(text) && !/^\s*[/!]/.test(text);
  // What a typed send does under the choice. `other`: the second control (the EN button, Option/Alt+Enter): as typed while the choice translates, else
  // translate and send. -> { translate, toBox } (`toBox` true: into the box, nothing sent; undefined: "Review before sending" decides).
  const typedPlan = (choice, other, text) => {
    const translating = choice === 'translated' || choice === 'box';
    if (other) return { translate: !translating };
    return { translate: translating && translatable(text), ...(choice === 'box' && translatable(text) ? { toBox: true } : {}) };
  };
  return { sanitize, looksSecret, tail, context, hasChinese, sendFirst, translatable, typedPlan, RECENT_CHARS };
})();
if (typeof window !== 'undefined') window.TerminalTranslate = TerminalTranslate;
