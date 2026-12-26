// Where is the input line of the program in a terminal, does the program show one at all, and does it already hold text? One recogniser for both questions,
// read from the xterm screen (the xterm 5.5 buffer API: `buffer.active`, `getLine`, `getCell`): the input row over the prompt (h5.js `readPromptRow`) takes the
// row from it, translate-and-send (h5.js `sendTranslation`) takes "is there text". The evidence order, the profile table, how to add a program and what was
// measured are under "Finding the program's input line" in docs/design/page-terminal-and-bottom-bar.md.
//
// `recognise(buffer, { cursorVisible, profiles })` -> { state, kind, row, firstRow, lastRow, column, hasText, profile }
// - state 'input': the program shows an input line. `row` is the screen row (0 is the first row of the live screen) that carries the prompt marker, `firstRow`
//   and `lastRow` the rows of the whole input, `column` where its text begins, `hasText` whether the program's own input holds text, `profile` the matched one.
// - kind of an input: 'prompt' (the program's main input), 'option' (the text field of an option in a dialog) or 'search' (a search field: the page does
//   nothing with it). Told apart by the profile. An option or search field is known only by a shown cursor.
// - state 'none': the program certainly shows no input line (a list, a dialog, a full-screen program). 'unknown': it cannot be told.
// Evidence, in order: (1) the cursor's row, while the cursor is shown (`cursorVisible` true, or null when it is not tracked); (2) a drawn frame: when the cursor
// is hidden only for the profiles whose older versions draw their own cursor (`hiddenCursor: 'frame'`), when it is not tracked for every framed profile;
// (3) else 'none' or 'unknown'. Cursor visibility is not in xterm's public state: `trackCursor(term)` follows it with parser hooks.
const TerminalInputLine = (() => {
  const MAX_ROWS = 40;
  const SCAN_ROWS = 80; // only this many rows at the bottom of the screen are searched for a frame: the work per redraw is bounded
  const HORIZONTAL = '─━═╌╍┄┅┈┉';
  const BORDER = new RegExp(`^[\\u256d\\u2570\\u250c\\u2514\\u251c\\u2552\\u2558\\u2554\\u255a]?[${HORIZONTAL}]{3,}`);
  const VERTICAL = new Set(['│', '┃', '║', '|']);
  const SIDE = /^\s*[│┃║|]\s*/;
  const WHITESPACE = /^\s*$/; // JavaScript's \s includes U+00A0 and the other Unicode spaces: Claude Code draws its pointer as U+276F + U+00A0

  // One entry per program family; the first that matches wins. To add a program, add one entry and a fixture: the logic below does not change.
  // family: 'agent' (the row may lie on its input) or 'shell'. markers: what an input line begins with. frame (null: none): `rule` the row above the input and the
  // row below it, `side` rows carry a vertical bar, `continuation` what a further row of the input looks like. anywhere: without a frame, the marker may stand
  // anywhere on the line (a shell's "user@host:~$ "), `startMarkers` only at its start. dimPlaceholder: faint or palette-8 text is a hint, not typed text.
  // hiddenCursor: what counts while the terminal's cursor is hidden. kind: what the field is (default 'prompt'). field (a field in a dialog, known only by a
  // shown cursor): `row` the row that begins it, `continuation` its further rows, `skipColoredLabel` a fixed label in another colour before the text ("No, ").
  const PROFILES = Object.freeze([
    { name: 'claude', family: 'agent', markers: ['❯', '!'], frame: { rule: /^─{4,}/, side: false, continuation: /^(?:\s|$)/ }, dimPlaceholder: true, hiddenCursor: 'frame' },
    { name: 'claude-boxed', family: 'agent', markers: ['>', '❯'], frame: { rule: BORDER, side: true, continuation: SIDE }, dimPlaceholder: true, hiddenCursor: 'frame' },
    { name: 'claude-option', family: 'agent', kind: 'option', field: { row: /^\s{1,4}❯\s*\d+\.\s+/, continuation: /^\s{4,}(?!\d+\.\s)\S/, skipColoredLabel: true }, dimPlaceholder: true, hiddenCursor: 'none' },
    { name: 'claude-search', family: 'agent', kind: 'search', field: { row: /^\s*(?:⌕|search prompts:)\s*/, continuation: null, skipColoredLabel: false }, dimPlaceholder: true, hiddenCursor: 'none' },
    { name: 'shell', family: 'shell', markers: ['$', '%', '#', '❯'], startMarkers: ['❯', '>'], frame: null, anywhere: true, dimPlaceholder: true, hiddenCursor: 'none' },
  ].map(Object.freeze));

  const blank = cell => !cell || WHITESPACE.test(cell.ch);
  function cellOf(cell, x, y) {
    const ch = cell.getChars() || ' ';
    const palette8 = typeof cell.isFgPalette === 'function' && cell.isFgPalette() && cell.getFgColor() === 8;
    const colored = typeof cell.isFgDefault === 'function' && !cell.isFgDefault();
    return { ch, x, y, colored, end: x + cell.getWidth(), faint: Boolean(cell.isDim()) || palette8, inverse: Boolean(cell.isInverse()) };
  }
  // The cells of one screen row, one entry per character (the second half of a wide character is skipped).
  function rowCells(buffer, y) {
    const line = buffer.getLine(y);
    if (!line) return null;
    const cells = [];
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      cells.push(cellOf(cell, x, y));
    }
    return cells;
  }
  const textOf = cells => cells.map(cell => cell.ch).join('');
  function rowText(buffer, y) {
    const line = buffer.getLine(y);
    if (!line) return null;
    return line.translateToString ? line.translateToString(true) : textOf(rowCells(buffer, y)).replace(/ +$/, '');
  }
  const isBorder = text => BORDER.test(text.trim().replace(/^[│┃║]\s*/, ''));
  const wrapped = (buffer, y) => Boolean(buffer.getLine(y) && buffer.getLine(y).isWrapped);

  // A row without its box: leading spaces, a left border and the spaces after it, and a right border with the spaces before it.
  function unbox(cells) {
    let start = 0;
    let end = cells.length;
    while (start < end && blank(cells[start])) start++;
    let boxed = false;
    if (start < end && VERTICAL.has(cells[start].ch)) {
      boxed = true;
      start++;
      while (start < end && blank(cells[start])) start++;
    }
    let last = end - 1;
    while (last >= start && blank(cells[last])) last--;
    if (boxed && last >= start && VERTICAL.has(cells[last].ch)) end = last;
    return cells.slice(start, end);
  }
  // A right prompt: the last run of text on the line's last row ends in the last two columns and has at least three blank cells before it.
  function withoutRightPrompt(cells, columns, row) {
    let last = cells.length - 1;
    while (last >= 0 && blank(cells[last])) last--;
    if (last < 0 || cells[last].y !== row || cells[last].end < columns - 1) return cells;
    for (let i = last; i >= 2; i--) {
      if (blank(cells[i]) && blank(cells[i - 1]) && blank(cells[i - 2])) return cells.slice(0, i - 2);
    }
    return cells;
  }
  function typed(cells, dimPlaceholder) {
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (blank(cell) || (dimPlaceholder && cell.faint)) continue;
      if (dimPlaceholder && cell.inverse && cells[i + 1] && cells[i + 1].faint) continue; // the drawn cursor on a placeholder's first letter
      return true;
    }
    return false;
  }
  // Does the text of a row begin with one of the markers (followed by a space or the end of the row)?
  function startsWithMarker(text, markers) {
    return markers.includes(text[0]) && (text.length === 1 || WHITESPACE.test(text[1]));
  }
  const markerRow = (profile, text) => (profile.frame.side ? SIDE.test(text) && startsWithMarker(text.replace(SIDE, ''), profile.markers) : startsWithMarker(text, profile.markers));
  const furtherRow = (buffer, profile, y, text) => wrapped(buffer, y) || profile.frame.continuation.test(text);

  // The framed input of `profile` whose marker is on row `at`, reaching at least down to row `from`: { marker, last } or null.
  function framed(buffer, profile, at, from, bottom) {
    const rule = text => profile.frame.rule.test(profile.frame.side ? text.trim() : text);
    if (at <= 0 || !markerRow(profile, rowText(buffer, at) || '') || !rule(rowText(buffer, at - 1) || '')) return null;
    for (let y = at + 1; y < Math.min(bottom, from + MAX_ROWS); y++) {
      const text = rowText(buffer, y);
      if (text === null) return null;
      if (y > from && rule(text)) return { marker: at, last: y - 1 };
      if (rule(text) || !furtherRow(buffer, profile, y, text)) return null;
    }
    return null;
  }
  // The result for a framed input.
  function boxResult(buffer, profile, { marker, last }, base) {
    const pieces = [];
    let column = 0;
    for (let y = marker; y <= last; y++) {
      const cells = unbox(rowCells(buffer, y) || []);
      if (y !== marker) { pieces.push(cells); continue; }
      const content = cells.slice(1);
      column = content.length ? content[0].x + (blank(content[0]) ? content[0].end - content[0].x : 0) : cells[0].end + 1;
      pieces.push(withoutRightPrompt(content, buffer.getLine(y).length, y));
    }
    return { state: 'input', kind: profile.kind || 'prompt', row: marker - base, firstRow: marker - base, lastRow: last - base, column, hasText: pieces.some(cells => typed(cells, profile.dimPlaceholder)), profile: profile.name };
  }
  // The framed input the cursor's row belongs to.
  function framedAtCursor(buffer, profile, y, base) {
    for (let at = y; at >= Math.max(base, y - MAX_ROWS); at--) {
      const box = framed(buffer, profile, at, y, buffer.length);
      if (box) return boxResult(buffer, profile, box, base);
      const text = rowText(buffer, at);
      if (text === null || isBorder(text) || !furtherRow(buffer, profile, at, text)) return null;
    }
    return null;
  }
  // The lowest framed input of the screen.
  function framedLowest(buffer, profile, base) {
    for (let at = buffer.length - 2; at >= Math.max(base + 1, buffer.length - SCAN_ROWS); at--) {
      const box = framed(buffer, profile, at, at, buffer.length);
      if (box) return boxResult(buffer, profile, box, base);
    }
    return null;
  }
  // A marker inside output is not a prompt: the "%" of a percentage ("45%", not "host2% ") and a "#" of a progress bar ("[####    ]", "|#    |").
  const PERCENT = /(?:^|[\s()[\]{}:=|,~/<>+*'"])\d+(?:[.,]\d+)*$/;
  function drawing(line, i) {
    const before = i > 0 ? line[i - 1].ch : '';
    if (line[i].ch === '#') return before === '#' || before === '[' || before === '|';
    return line[i].ch === '%' && PERCENT.test(textOf(line.slice(0, i)));
  }
  // The marker at the start of a line: one of `startMarkers` and a blank; ">>>" (Python) counts as ">".
  function startMarker(profile, inner) {
    if (!inner.length || !(profile.startMarkers || []).includes(inner[0].ch)) return -1;
    let last = 0;
    if (inner[0].ch === '>' && inner.length > 2 && inner[1].ch === '>' && inner[2].ch === '>') last = 2;
    return last + 1 >= inner.length || blank(inner[last + 1]) ? last : -1;
  }
  // An input without a frame (a shell's): the cursor's line, soft-wrapped rows included, which must hold a marker with the cursor behind it and its blank.
  function lineAtCursor(buffer, profile, y, base) {
    if (isBorder(rowText(buffer, y) || '')) return null;
    let top = y;
    while (top > 0 && wrapped(buffer, top)) top--;
    let bottom = y;
    while (wrapped(buffer, bottom + 1)) bottom++;
    let line = [];
    for (let row = top; row <= bottom; row++) line = line.concat(rowCells(buffer, row) || []);
    const inner = unbox(line);
    let marker = null;
    let content = null;
    const columns = buffer.getLine(y).length;
    const cursor = (y - top) * columns + buffer.cursorX;
    // The cursor of a prompt is behind the marker and its blank; on a line of output that ends in a marker it is right after the marker, or before it.
    const behind = cell => cursor >= (cell.y - top) * columns + cell.end + 1;
    const first = startMarker(profile, inner);
    if (first >= 0 && behind(inner[first])) {
      marker = inner[first];
      content = inner.slice(first + 1);
    }
    for (let i = 0; !marker && i < line.length - 1; i++) {
      if (profile.anywhere && profile.markers.includes(line[i].ch) && blank(line[i + 1]) && !drawing(line, i) && behind(line[i])) { marker = line[i]; content = line.slice(i + 1); }
    }
    if (!marker) return null;
    const hasText = typed(withoutRightPrompt(content, buffer.getLine(bottom).length, bottom), profile.dimPlaceholder);
    return { state: 'input', kind: profile.kind || 'prompt', row: marker.y - base, firstRow: top - base, lastRow: bottom - base, column: marker.end + 1, hasText, profile: profile.name };
  }

  // A field of a dialog at the cursor: the row that begins it is the cursor's, or above it with only continuation rows between.
  function fieldAtCursor(buffer, profile, y, base) {
    const { row, continuation, skipColoredLabel } = profile.field;
    for (let at = y; at >= Math.max(base, y - MAX_ROWS); at--) {
      const text = rowText(buffer, at);
      if (text === null) return null;
      const begins = row.exec(text);
      if (!begins) {
        if (continuation && continuation.test(text)) continue;
        return null;
      }
      const cells = rowCells(buffer, at);
      let length = 0; // the cells of the matched prefix
      let index = 0;
      while (index < cells.length && length < begins[0].length) length += cells[index++].ch.length;
      if (skipColoredLabel) {
        let after = index;
        while (after < cells.length && (cells[after].colored || (after > index && blank(cells[after]) && cells[after - 1].colored))) after++;
        if (after < cells.length) index = after;
      }
      const column = index < cells.length ? cells[index].x : begins[0].length;
      if (at === y && buffer.cursorX < column) return null;
      const pieces = [cells.slice(index)];
      let last = at;
      while (continuation && last + 1 < buffer.length && continuation.test(rowText(buffer, last + 1) || '')) pieces.push(unbox(rowCells(buffer, ++last)));
      if (last < y) return null;
      return { state: 'input', kind: profile.kind, row: at - base, firstRow: at - base, lastRow: last - base, column, hasText: pieces.some(piece => typed(piece, profile.dimPlaceholder)), profile: profile.name };
    }
    return null;
  }

  const nothing = state => ({ state, kind: null, row: null, firstRow: null, lastRow: null, column: null, hasText: false, profile: null });

  function recognise(buffer, { cursorVisible = null, profiles = PROFILES } = {}) {
    if (!buffer || typeof buffer.getLine !== 'function') return nothing('unknown');
    const base = buffer.baseY;
    const y = base + buffer.cursorY;
    if (!buffer.getLine(y)) return nothing('unknown');
    if (cursorVisible !== false) {
      for (const profile of profiles) {
        let found = null;
        if (profile.frame) found = framedAtCursor(buffer, profile, y, base);
        else if (!profile.field) found = lineAtCursor(buffer, profile, y, base);
        else if (cursorVisible === true) found = fieldAtCursor(buffer, profile, y, base);
        if (found) return found;
      }
    }
    if (cursorVisible !== true) {
      let lowest = null;
      for (const profile of profiles) {
        if (!profile.frame || (cursorVisible === false && profile.hiddenCursor !== 'frame')) continue;
        const found = framedLowest(buffer, profile, base);
        if (found && (!lowest || found.row > lowest.row)) lowest = found;
      }
      if (lowest) return lowest;
    }
    // Nothing claims the screen. Certain: the programs asked for are all known by their frame, the cursor is hidden, the screen is a full-screen program's, or
    // the cursor is away from a box that is on the screen.
    if (cursorVisible === false || buffer.type === 'alternate' || profiles.every(profile => profile.family !== 'shell')) return nothing('none');
    if (cursorVisible === true && profiles.some(profile => profile.frame && framedLowest(buffer, profile, base))) return nothing('none');
    return nothing('unknown');
  }

  // Does the input line already hold typed text? { known, hasText }: known is false when there is no input line to read (the caller then treats it as empty);
  // a search field is none.
  function read(buffer, options) {
    const found = recognise(buffer, options);
    const known = found.state === 'input' && found.kind !== 'search';
    return { known, hasText: known && found.hasText };
  }

  // Is the terminal's cursor shown (DECTCEM, CSI ? 25 h / l)? The hooks only watch (they return false, so xterm still handles the sequence). `reset` for a
  // terminal that is reset: a full reset (ESC c) and a soft reset (CSI ! p) show the cursor too. The replay of a session on reconnect carries the state (the
  // server's snapshot ends with ?25h or ?25l). One per terminal, set up before anything is written to it.
  function trackCursor(term) {
    let visible = true;
    const set = value => params => { if (params.includes(25)) visible = value; return false; };
    const show = () => { visible = true; return false; };
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, set(true));
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, set(false));
    term.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, show);
    term.parser.registerEscHandler({ final: 'c' }, show);
    return { visible: () => visible, reset: () => { visible = true; } };
  }

  return { recognise, read, trackCursor, PROFILES, MAX_ROWS, SCAN_ROWS };
})();
if (typeof window !== 'undefined') window.TerminalInputLine = TerminalInputLine;
if (typeof module !== 'undefined') module.exports = TerminalInputLine;
