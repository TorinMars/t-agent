// The upload row above the draft box ("Upload row" in docs/design/upload-oss.md): the texts of the row and the queue that keeps one upload going at a time.
// Pure, so test/h5-upload-model.test.js can run it.

// "3.1 of 7.4 MB": the bytes sent and the total, in the unit of the total (KB below 1 MB). null while the size is not known.
export function sizeText(loaded, total) {
  const all = Number(total);
  if (!(all > 0)) return '';
  const sent = Math.max(0, Math.min(all, Number(loaded) || 0));
  const mb = all >= 1024 * 1024;
  const unit = mb ? 1024 * 1024 : 1024;
  const show = value => (mb ? (value / unit).toFixed(1) : String(Math.round(value / unit)));
  return `${show(sent)} of ${show(all)} ${mb ? 'MB' : 'KB'}`;
}

// A file name cut in the middle when it is longer than `max` characters, keeping the start and the end (the extension): "screenshot-1…432.png".
export function middleCut(name, max = 28) {
  const chars = [...String(name || '')];
  if (chars.length <= max || max < 5) return chars.join('');
  const keep = max - 1;
  const tail = Math.ceil(keep / 2);
  const head = keep - tail;
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`;
}

// The line of the row: the name, with "2 of 3 · " before it when several files go up together (one row for the batch, not one per file).
export function rowLabel({ name, count }) {
  const cut = middleCut(name);
  return count && count.total > 1 ? `${count.index} of ${count.total} · ${cut}` : cut;
}

// The images of a paste or a drop into the text box: the files of type image/* of a DataTransfer (items first, as a paste has them; `files` for a drop
// whose items are not given). Text and other files give an empty list, so the box keeps its own paste for them.
export function imageFilesOf(data) {
  if (!data) return [];
  const fromItems = [...(data.items || [])].filter(entry => entry && entry.kind === 'file' && /^image\//i.test(entry.type || '')).map(entry => entry.getAsFile()).filter(Boolean);
  if (fromItems.length) return fromItems;
  return [...(data.files || [])].filter(file => file && /^image\//i.test(file.type || ''));
}

// Where the link of an uploaded file goes ("Where an uploaded file's link goes" in docs/design/page-terminal-and-bottom-bar.md): to the input that is active
// when the upload is delivered. `row` is the `data-block` of `#h5-bottom` (input-block.mjs `rowMode`; null: the classic bar), `hollow` its `data-hollow`
// (our empty row draws nothing over text typed into the terminal), `typedIn` which of the two inputs the person was last in, 'field' or 'terminal'; `both`: the row leaves the keyboard to the terminal
// (a shell on a computer), so the last one typed in counts.
export function activeInput({ row = null, hollow = false, typedIn = 'terminal', both = false } = {}) {
  if (row === 'chat') return 'field';
  if (row === 'open' && hollow) return 'terminal';
  if (row === 'open' && !both) return 'field';
  if (row === 'collapsed' || row === 'none') return 'terminal';
  return typedIn === 'field' ? 'field' : 'terminal'; // both inputs are in use: the classic bar, a shell's row on a computer
}

// 'field' (our input, at its caret), 'terminal' (pasted into the upload's own terminal) or 'retain' (kept on screen for copying). `shown`: the session shown is
// the upload's, so the field is its field; never another session's. `intoBox`: the files were pasted or dropped onto the field, which keeps them.
export function linkDestination({ active = 'terminal', shown = false, field = true, connected = false, intoBox = false } = {}) {
  if (shown && field && (intoBox || active === 'field')) return 'field';
  return connected ? 'terminal' : 'retain';
}

// One upload at a time: a batch started while another runs waits behind it. `run(job, signal)` does one job and may throw; `onChange({ running, waiting })` is called when
// the picture changes. `cancel()` aborts the running job only (the waiting ones start after it).
export function createUploadQueue({ run, onChange = () => {}, controller = () => new AbortController() }) {
  const waiting = [];
  let running = null;
  const tell = () => onChange({ running: running ? running.job : null, waiting: waiting.length });
  async function pump() {
    if (running) return;
    const job = waiting.shift();
    if (!job) { tell(); return; }
    running = { job, abort: controller() };
    tell();
    try { await run(job, running.abort.signal); } catch { /* the job reports its own failure */ }
    running = null;
    await pump();
  }
  return {
    add(job) { waiting.push(job); if (!running) void pump(); else tell(); },
    cancel() { if (!running) return false; running.abort.abort(); return true; },
    get busy() { return Boolean(running) || waiting.length > 0; },
    get waiting() { return waiting.length; },
  };
}
