// The speak-and-send places that have no input box (a tile of the Recent row, an assignee of T-Attention): they can only send, so of "When you release the
// mic" they follow whether it translates ("Send rules" in docs/design/page-terminal-and-bottom-bar.md). The rules are TerminalTranslate
// (public/js/terminal-translate.js).

// -> the words to send, or null: nothing is to be sent (the person was told, or cancelled the review). `say`: { t, tfill, keep, errorText } of common.jsx;
// `confirm`: confirmAsk, the review of a translation that has no box to lie in.
export async function spokenForSending({ api, ui, say, name, text, title = '', confirm, rules = window.TerminalTranslate, collect = window.LearnCollect }) {
  const { t, tfill, keep, errorText } = say;
  const refused = error => { ui.notify(`${tfill('Not sent to {1}', keep(name))}: ${errorText(error)}`, 'error'); return null; };
  let config = null;
  let unread = null;
  try { config = await api('GET', '/api/translate/config'); } catch (error) { unread = error; }
  const translates = config ? rules.sendFirst(config).release.startsWith('translate-') : String(ui.get().voiceRelease || '').startsWith('translate-');
  if (!translates || !rules.translatable(text)) return text;
  if (unread) return refused(unread);
  let result;
  try {
    result = await api('POST', '/api/translate', title ? { text, context: { title, recent: '' } } : { text });
    if (!result || !String(result.text || '').trim()) throw new Error(t('Translation result is empty'));
  } catch (error) { return refused(error); }
  if (result.translated === false) return result.text;
  if (config.review_before_send === true && !(await confirm({ title: t('Send this translation?'), body: [{ raw: result.text }], confirmLabel: t('Send') }))) return null;
  if (collect) collect.sentence(result.text, text, title);
  return result.text;
}
