// The More menu of the file viewer's header ("A file's actions in the viewer" in docs/design/page-files-and-settings.md): the path as the agent on that
// engine would use it, and what each item needs. Pure rules here; Design.jsx draws the menu and h5.js (`ui.actions.insertIntoDraft`) does the insert.

// The path of the shown file on the machine that holds it: the working directory of the task and the file's path inside it, or the absolute path of a
// file opened by its full path (then `dir` is empty and `path` is the Engine's own normalized path).
export function agentPath(dir, path) {
  const file = String(path || '');
  if (!dir || file.startsWith('/') || file.startsWith('~')) return file;
  return `${String(dir).replace(/\/+$/, '')}/${file.replace(/^\.\//, '')}`;
}

// The menu items: [{ id, label, disabled, reason }]. `design` is `state.design`, `ready` whether the file is shown, `hasSession` whether a session is shown
// that the path can go into.
export function fileMenu({ design, ready, hasSession }) {
  const loaded = Boolean(ready && design && (typeof design.content === 'string' || design.src));
  return [
    { id: 'copy', label: 'Copy path', disabled: false, reason: '' },
    { id: 'insert', label: 'Insert path into terminal', disabled: !hasSession, reason: hasSession ? '' : 'No session is shown to insert into' },
    { id: 'download', label: 'Download', disabled: !loaded, reason: loaded ? '' : 'The file is not loaded' },
  ];
}

// Saves the file the viewer shows: a text or code file from the text it already read (it works for a file of an Engine that is away now), a picture, PDF,
// audio or video file from its address. `doc` and `urls` are the page's document and URL object (a test hands in its own).
export function downloadFile({ name, content, src }, { doc = document, urls = URL } = {}) {
  const link = doc.createElement('a');
  let blobUrl = null;
  if (typeof content === 'string') { blobUrl = urls.createObjectURL(new Blob([content], { type: 'application/octet-stream' })); link.href = blobUrl; }
  else if (src) link.href = src;
  else return false;
  link.download = name || 'file';
  link.rel = 'noopener';
  link.style.display = 'none';
  doc.body.appendChild(link);
  link.click();
  link.remove();
  if (blobUrl) setTimeout(() => urls.revokeObjectURL(blobUrl), 10000);
  return true;
}
