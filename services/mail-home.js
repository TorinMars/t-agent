'use strict';
// Where the mail accounts live ("Where the accounts live" in docs/design/mail.md): on the main engine, like the prototypes ("Storage and the main engine" in
// docs/design/prototypes.md, services/personal-home.js, feature `mail`, capability `mail:home`). The backend here has the methods of the service
// (services/mail.js) and decides per call where they run:
//   - `main`: this engine is the main one: its accounts are the person's, and it answers the other engines' requests (the router of routes/mail.js is mounted
//     in the second copy of the page's routers, `allowsHomeRequest` lists what it accepts);
//   - `through`: another engine is the main one: no account is kept or used here and every call goes to it ({ status, body } of its router is the answer; a
//     main that is away is 503 MAIL_MAIN_OFFLINE). Accounts left here from before are handed over to the main engine, then removed here;
//   - `none`: no main engine is marked (or the main is an older engine without `mail:home`, or the sync is off): this engine keeps its own accounts and
//     reads them itself; the page says so. The person's mailboxes move to the main engine when one is marked.
// The authorization codes cross the service link only in the sealed envelopes of services/personal-home.js (an account added on a page of another engine,
// the hand-over); a page or a command never gets one back.
const { Readable } = require('stream');
const { MailError } = require('./mail-imap');

const FEATURE = 'mail';
const CAPABILITY = 'mail:home';
const MIGRATE_GAP_MS = 60 * 1000;
const VIA_ATTACHMENT_BYTES = 10 * 1024 * 1024; // an attachment that goes through the link as base64 in a sealed answer
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const ID = '[A-Za-z0-9_-]{1,500}(?:\\.[A-Za-z0-9_-]{1,500}){3}';
const ACCOUNT = 'ma-[a-z0-9]{8}';
const HOME_ROUTES = [
  ['GET', /^\/mail\/status$/], ['PUT', /^\/mail\/enabled$/],
  ['GET', /^\/mail\/accounts$/], ['POST', /^\/mail\/accounts$/], ['PATCH', new RegExp(`^/mail/accounts/${ACCOUNT}$`)], ['DELETE', new RegExp(`^/mail/accounts/${ACCOUNT}$`)],
  ['POST', /^\/mail\/import$/],
  ['POST', /^\/mail\/folders$/], ['POST', /^\/mail\/messages\/list$/], ['POST', /^\/mail\/messages\/mark-(?:all|many)$/],
  ['GET', new RegExp(`^/mail/messages/${ID}$`)], ['GET', new RegExp(`^/mail/messages/${ID}/attachments/[^/]{1,300}/base64$`)],
  ['POST', new RegExp(`^/mail/messages/${ID}/(?:mark|archive|unarchive)$`)],
];
// The requests of the page's routes that the main engine runs for another engine (services/personal-home.js feature `mail`): nothing else.
function allowsHomeRequest(method, path) {
  return typeof path === 'string' && HOME_ROUTES.some(([verb, pattern]) => verb === method && pattern.test(path));
}
// An attachment passes through the main engine's sealed answer: a long time for a big one.
const timeoutMs = (method, path) => (/\/attachments\//.test(path) ? 120 * 1000 : null);

function createMailBackend({ service, home = null, enabled = () => true, log = message => console.warn(message), now = Date.now } = {}) {
  if (!service) throw new Error('createMailBackend needs the mail service');
  const where = () => (enabled() && home ? home.home({ needs: [CAPABILITY] }) : { mode: 'none' });

  function mode() {
    const at = where();
    if (at.mode === 'self') return 'main';
    if (at.mode === 'other') return at.reason === 'UNSUPPORTED' ? 'none' : 'through';
    return 'none';
  }
  async function ready() {
    if (!enabled() || !home) return;
    try { await home.reach({ needs: [CAPABILITY] }); } catch { /* mode() says what is known */ }
  }
  function describe() {
    const at = where();
    const current = mode();
    return { mode: current, main: at.mode === 'none' ? null : { instance_id: at.instance_id || null, name: at.name || null, self: at.mode === 'self', online: at.mode === 'self' || !at.reason }, local: current === 'none' };
  }

  async function viaMain(method, path, body) {
    const at = where();
    let answer;
    try {
      if (at.reason) throw Object.assign(new Error(`MAIL_MAIN_${at.reason}`), { statusCode: 503 });
      answer = await home.call(FEATURE, { method, path, body });
    } catch (error) {
      const name = at.name ? `The main engine ${at.name}` : 'The main engine';
      if (error && error.statusCode === 501) throw new MailError(503, 'MAIL_MAIN_OFFLINE', `${name} needs an update before mail can be read there`);
      throw new MailError(503, 'MAIL_MAIN_OFFLINE', `${name} is not reachable, and the mail accounts live there`);
    }
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    const { error: code, message, ...extra } = isObject(answer.body) ? answer.body : {};
    // A main engine that does not know this request yet.
    if (code === 'PERSONAL_HOME_NOT_ALLOWED') throw new MailError(503, 'MAIL_MAIN_OFFLINE', `${at.name ? `The main engine ${at.name}` : 'The main engine'} needs an update before mail can be read there`);
    throw new MailError(answer.status, typeof code === 'string' ? code : 'MAIL_SERVER_ERROR', typeof message === 'string' ? message : 'The mail request failed', extra);
  }
  const through = async () => { await ready(); return mode() === 'through'; };
  const e = encodeURIComponent;

  // ---- The hand-over of accounts left on an engine that is not the main one ----
  let migrating = null;
  let migratedAt = 0;
  async function migrate({ force = false } = {}) {
    if (mode() !== 'through') return;
    if (migrating) return migrating;
    if (!force && now() - migratedAt < MIGRATE_GAP_MS) return;
    migratedAt = now();
    migrating = (async () => {
      let accounts = [];
      try { accounts = service.exportAccounts(); } catch { return; }
      if (!accounts.length) return;
      try {
        const answer = await viaMain('POST', '/mail/import', { accounts });
        const accepted = Array.isArray(answer && answer.accepted) ? answer.accepted.filter(id => typeof id === 'string') : [];
        if (accepted.length) service.releaseAccounts(accepted);
      } catch (error) { log(`[mail] the accounts were not handed over to the main engine (${error.code || error.name})`); }
    })().finally(() => { migrating = null; });
    return migrating;
  }
  const background = () => { migrate().catch(() => {}); };

  return {
    mode, describe, migrate, allowsHomeRequest,
    presetList: () => service.presetList(),
    async status() {
      if (await through()) { background(); return { ...(await viaMain('GET', '/mail/status')), where: describe() }; }
      return { ...service.status(), where: describe() };
    },
    async setEnabled(value) { return (await through()) ? viaMain('PUT', '/mail/enabled', { enabled: value }) : { enabled: service.setEnabled(value) }; },
    async addAccount(body) { return (await through()) ? viaMain('POST', '/mail/accounts', body) : service.addAccount(body); },
    async updateAccount(id, body) { return (await through()) ? viaMain('PATCH', `/mail/accounts/${e(id)}`, body) : service.updateAccount(id, body); },
    async removeAccount(id) { if (await through()) { await viaMain('DELETE', `/mail/accounts/${e(id)}`); return; } service.removeAccount(id); },
    async importAccounts(list) { return { accepted: service.importAccounts(list) }; },
    async folders(input) { return (await through()) ? viaMain('POST', '/mail/folders', input) : service.folders(input); },
    async messages(input) { return (await through()) ? viaMain('POST', '/mail/messages/list', input) : service.messages(input); },
    async message(id) { return (await through()) ? viaMain('GET', `/mail/messages/${e(id)}`) : service.message(id); },
    // `sink({ filename, contentType, size, stream })`: on the main engine the stream comes from the server; through it, from a sealed answer of up to 10 MB.
    async attachment(id, selector, sink) {
      if (!(await through())) return service.attachment(id, selector, sink);
      const answer = await viaMain('GET', `/mail/messages/${e(id)}/attachments/${e(selector)}/base64`);
      if (!isObject(answer) || typeof answer.data !== 'string') throw new MailError(502, 'MAIL_SERVER_ERROR', 'The main engine answered with something that is not an attachment');
      return sink({ filename: String(answer.filename || 'attachment'), contentType: String(answer.contentType || 'application/octet-stream'), size: Number(answer.size) || 0, stream: Readable.from([Buffer.from(answer.data, 'base64')]) });
    },
    async mark(id, read) { return (await through()) ? viaMain('POST', `/mail/messages/${e(id)}/mark`, { read }) : service.mark(id, read); },
    async markAll(input) { return (await through()) ? viaMain('POST', '/mail/messages/mark-all', input) : service.markAll(input); },
    async markMany(ids, read) { return (await through()) ? viaMain('POST', '/mail/messages/mark-many', { ids, read }) : service.markMany(ids, read); },
    async archive(id) { return (await through()) ? viaMain('POST', `/mail/messages/${e(id)}/archive`, {}) : service.archive(id); },
    async unarchive(id, folder) { return (await through()) ? viaMain('POST', `/mail/messages/${e(id)}/unarchive`, { folder }) : service.unarchive(id, folder); },
  };
}

let shared = null;
function getMailBackend() {
  if (shared) return shared;
  const settingsSync = require('./settings-sync');
  shared = createMailBackend({
    service: require('./mail').getMailService(),
    home: require('./personal-home').getPersonalHome(),
    enabled: () => settingsSync.syncEnabled(),
  });
  return shared;
}

module.exports = { createMailBackend, getMailBackend, allowsHomeRequest, timeoutMs, FEATURE, CAPABILITY, VIA_ATTACHMENT_BYTES };
