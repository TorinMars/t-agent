// The popup ("The popup" in docs/design/browser-side-panel.md). A server with the side panel: "Open side panel" is the main button and the hand-over
// is made there, where the person picks the session. An older server (state.legacy): the amber note, "Open side panel" disabled, and the hand-over
// works as before (any session, by tab id).
const state = await chrome.runtime.sendMessage({ type: 'popup.state' });
const $ = id => document.getElementById(id);
const status = $('status'), side = $('side'), toggle = $('toggle'), handed = !!state.how;
const legacy = state.legacy === true, panelReady = state.side_panel === true && !legacy;

status.textContent = state.status === 'connected' ? `Connected to T-Agent${state.server_name ? ' on ' + state.server_name : ''}` : state.status || 'unknown';
status.textContent += state.recording ? ' · recording' : '';
$('connection').classList.toggle('off', state.status !== 'connected');

$('legacy').hidden = !legacy;
if (legacy) $('legacy-text').textContent = `${state.server_name || 'This T-Agent'} is too old for the side panel and session permissions. Handing over works as before: any session can use the tab. Update T-Agent to bind it to one session.`;
$('hint').hidden = !panelReady || handed;

side.disabled = !panelReady;
async function openPanel() {
  try {
    const win = await chrome.windows.getCurrent();
    await chrome.sidePanel.open({ windowId: win.id });
    window.close();
  } catch (e) {
    status.textContent = String((e && e.message) || e);
  }
}
side.onclick = openPanel;

toggle.textContent = handed ? 'Take back' : 'Let T-Agent use this tab';
toggle.disabled = !state.scriptable;
toggle.onclick = async () => {
  // New server: handing over is the panel's job (it asks which session). Older server: today's hand-over.
  if (!handed && panelReady) return openPanel();
  const response = await chrome.runtime.sendMessage({ type: handed ? 'takeback' : 'handover', tab_id: state.tab_id });
  if (response && response.error) status.textContent = response.error; else window.close();
};
$('settings').onclick = () => chrome.runtime.openOptionsPage();
