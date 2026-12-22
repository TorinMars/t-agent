// What the parts of the Editor do with a path: copy it, put it into the terminal's draft box, download the file.
import { api, errorText, t } from './common.jsx';
import { copyText } from './copy-text.mjs';
import { agentPath, downloadFile } from './file-actions.mjs';
import { RAW_KINDS, kindOf } from './file-kinds.mjs';
import { baseName } from './editor-util.mjs';

export async function copyPath(ui, ws, path) {
  if (await copyText(agentPath(ws.target.dir, path))) ui.notify(t('Copied'), 'success'); else ui.notify(t('Could not copy'), 'error');
}
export function insertPath(ui, ws, path) {
  if (ui.actions.insertIntoDraft && ui.actions.insertIntoDraft(agentPath(ws.target.dir, path))) return;
  if (ui.actions.notSent) ui.actions.notSent(); else ui.notify(t('Not sent: the terminal is not connected'), 'error');
}
export async function downloadPath(ui, ws, path) {
  const kind = kindOf(path);
  const name = baseName(path);
  if (kind === 'image' || RAW_KINDS.has(kind)) { downloadFile({ name, src: `${ws.base}/${kind === 'image' ? 'image' : 'raw'}?path=${encodeURIComponent(path)}` }); return; }
  const doc = ws.doc(path);
  try {
    const content = doc && doc.status === 'ready' ? doc.state.doc.toString() : (await api('GET', `${ws.base}/content?path=${encodeURIComponent(path)}`)).content;
    downloadFile({ name, content });
  } catch (error) { ui.notify(`${t('Could not download the file')}: ${errorText(error)}`, 'error'); }
}
