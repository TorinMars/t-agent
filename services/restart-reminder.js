// The T-Attention task of a restart that left sessions waiting for the person ("The reminder that stays" in docs/design/terminals.md). One task per boot,
// made when the restore has ended, set to done by the server once every session it lists is settled, or when a newer restart comes. The notifiers send
// it by the person's own rules, like any task that enters `waiting_user`; nothing here sends a message. The task is kept by the T-Attention service (the
// main engine when the tasks live there), so no state of its own is stored.
const { NEEDS_PERSON } = require('../lib/terminal-restore');

const SOURCE = 'restart';
const PREFIX = 'restart:';
const SETTLED_NOTE = 'All sessions were opened or continued';
const REPLACED_NOTE = 'A newer restart replaced this one';
const REASON_MAX = 500;
const FINISHED = ['done', 'cancelled', 'failed'];

// "a, b, c" cut to the limit, with "and N more" for the names that do not fit.
function reasonOf(names, max = REASON_MAX) {
  const all = names.join(', ');
  if (all.length <= max) return all;
  let shown = names.length - 1;
  const cut = () => `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;
  while (shown > 1 && cut().length > max) shown -= 1;
  return cut().slice(0, max);
}

const titleOf = (count, engine) => `${count === 1 ? 'Service restarted: 1 session needs you' : `Service restarted: ${count} sessions need you`}${engine ? ` · ${engine}` : ''}`;

function ownInstanceId() {
  const row = require('../db').prepare("SELECT value FROM engine_identity WHERE key = 'instance_id'").get();
  return row ? row.value : 'engine';
}
// This engine's name when its tasks are kept by another (main) engine; '' when they are its own, which need no name in the title.
function otherMainEngineName() {
  if (require('./attention-main').getAttentionMain().mode() !== 'through') return '';
  return require('./engine-name').engineNameState(require('../db')).name || '';
}
// Creating and updating go through the writer of services/attention-main.js (kept and sent later while the main engine cannot be reached), the listing
// through its reader.
function defaultAttention() {
  const main = require('./attention-main').getAttentionMain();
  const local = require('./attention').defaultService();
  const writer = main.writer(local);
  const reader = main.reader(local);
  return { list: options => reader.list(options), create: (body, options) => writer.create(body, options), update: (id, body, options) => writer.update(id, body, options) };
}

// attention: () => { create, update, list }. instanceId / engineName: this engine.
function createRestartReminder({
  attention = defaultAttention,
  instanceId = ownInstanceId,
  engineName = otherMainEngineName,
  log = console,
} = {}) {
  let chain = Promise.resolve();
  let made = null; // { bootId, id, done }
  const queue = work => {
    chain = chain.then(work).catch(error => log.warn(`[restart-reminder] ${String((error && error.message) || error).slice(0, 200)}`));
    return chain;
  };
  const own = () => `${PREFIX}${instanceId()}:`;
  const finish = (service, id, note) => service.update(id, { status: 'done', result: note, activity: { kind: 'note', text: note } }, { actor: SOURCE });

  return {
    // Closes the tasks of this engine's earlier restarts. `bootId`: the boot that runs now.
    replaceOlder(bootId) {
      return queue(async () => {
        const service = attention();
        const mine = own();
        for (const item of await service.list({ limit: 1000 })) {
          if (!item || item.source !== SOURCE || FINISHED.includes(item.status)) continue;
          const ref = String(item.external_ref || '');
          if (ref.startsWith(mine) && ref !== `${mine}${bootId}`) await finish(service, item.id, REPLACED_NOTE);
        }
      });
    },
    // `rows`: [{ outcome, settled, name }] of the interrupted sessions of this boot, once the restore has ended (and after each change).
    update(bootId, rows) {
      const need = rows.filter(row => !row.settled && NEEDS_PERSON.includes(row.outcome)).map(row => row.name);
      return queue(async () => {
        const service = attention();
        if (!made || made.bootId !== bootId) {
          if (!need.length) return;
          const id = instanceId();
          const item = await service.create({
            title: titleOf(need.length, engineName()), status: 'waiting_user', attention_reason: reasonOf(need),
            link_url: `/?restartList=${encodeURIComponent(id)}`, link_label: 'Show the sessions', external_ref: `${own()}${bootId}`, source: SOURCE,
          }, { actor: SOURCE, defaultSource: SOURCE });
          made = { bootId, id: item.id, done: false };
        } else if (!need.length && !made.done) {
          made.done = true;
          await finish(service, made.id, SETTLED_NOTE);
        }
      });
    },
    idle: () => chain,
  };
}

module.exports = { createRestartReminder, reasonOf, titleOf, SOURCE, SETTLED_NOTE, REPLACED_NOTE };
