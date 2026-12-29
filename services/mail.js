'use strict';
// The mail reader's accounts and operations ("Accounts and where they live" in docs/design/mail.md). One `system_state` row, `mail_accounts_v1`, holds
// { enabled, accounts } sealed as a whole with the session secret (lib/token-crypto.js, like the other secrets): the accounts with their authorization
// codes. A password is read here for the login and never leaves: what the page and the commands get is `publicAccount` ({ password: { set: true } }).
// The operations (folders, a merged page of messages, search, one message, an attachment, mark, archive, move back) run on the IMAP layer
// (services/mail-imap.js); this module adds the accounts, the on/off switch, the merge of several accounts and the paging cursor.
// The accounts live on the main engine, or on each engine while none is marked (services/mail-home.js decides where a call runs).
const crypto = require('crypto');
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const presets = require('../lib/mail-presets');
const ids = require('../lib/mail-ids');
const { createMailImap, MailError } = require('./mail-imap');

const KEY = 'mail_accounts_v1';
const PAGE_DEFAULT = 30;
const PAGE_MAX = 100;
const TEXT_QUERY = 200;
const MARK_MAX = 500; // one "Mark all as read", over every account it covers

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const newAccountId = () => `ma-${Array.from(crypto.randomBytes(8), byte => presets.ID_CHARS[byte % presets.ID_CHARS.length]).join('')}`;

function createMail({ db, sessionSecret, imap = createMailImap(), now = Date.now, makeId = newAccountId } = {}) {
  if (!db || !sessionSecret) throw new Error('createMail needs the database and the session secret');

  // ---- The stored state ----
  function read() {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(KEY);
    if (!row) return { enabled: true, accounts: [] };
    try {
      const value = JSON.parse(decryptToken(row.value, sessionSecret));
      return { enabled: value.enabled !== false, accounts: Array.isArray(value.accounts) ? value.accounts.filter(account => isObject(account) && presets.ACCOUNT_ID.test(account.id || '')) : [] };
    } catch { return { enabled: true, accounts: [] }; }
  }
  function write(state) {
    if (state.enabled !== false || state.accounts.length) {
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(KEY, encryptToken(JSON.stringify(state), sessionSecret));
    } else db.prepare('DELETE FROM system_state WHERE key = ?').run(KEY);
  }

  const disabled = () => new MailError(403, 'MAIL_DISABLED', 'Mail is turned off. Turn it on in Settings, Apps and plugins, Mail.');
  const requireOn = () => { const state = read(); if (!state.enabled) throw disabled(); return state; };
  const accountOf = (state, id) => {
    const account = state.accounts.find(item => item.id === id);
    if (!account) throw new MailError(404, 'MAIL_ACCOUNT_NOT_FOUND', 'This mail account does not exist: tcli mail accounts lists them');
    return account;
  };
  const publicList = state => state.accounts.map((account, index) => presets.publicAccount(account, index));
  const nextColor = accounts => presets.COLORS.find(color => !accounts.some(account => account.color === color)) || presets.COLORS[accounts.length % presets.COLORS.length];

  // ---- Accounts ----
  const presetList = () => ({
    presets: presets.PRESETS.map(({ id, label, host, port, security, hint, custom, idCommand }) => ({ id, label, host, port, security, hint, custom: Boolean(custom), idCommand: Boolean(idCommand) })),
    unsupported: presets.UNSUPPORTED.map(item => ({ ...item })),
  });
  function status() {
    const state = read();
    return { enabled: state.enabled, accounts: publicList(state) };
  }
  function setEnabled(value) {
    if (typeof value !== 'boolean') throw new MailError(400, 'MAIL_INVALID', 'enabled must be true or false');
    const state = read();
    state.enabled = value;
    write(state);
    if (!value) imap.closeAll();
    return value;
  }

  // A new account: the fields are checked, the login is tried on the server, and only a login that works is stored.
  async function addAccount(input) {
    const fields = presets.normalizeAccount(input);
    const state = requireOn();
    if (state.accounts.length >= presets.MAX_ACCOUNTS) throw new MailError(409, 'MAIL_LIMIT', `At most ${presets.MAX_ACCOUNTS} mail accounts`);
    if (state.accounts.some(account => account.address.toLowerCase() === fields.address.toLowerCase())) throw new MailError(409, 'MAIL_ACCOUNT_EXISTS', 'This mailbox is added already');
    const account = { id: makeId(), createdAt: new Date(now()).toISOString(), color: nextColor(state.accounts), label: fields.label || fields.address, ...fields };
    presets.connectionOf(account); // refuses a combination that cannot be used (no encryption to a remote server)
    const result = await imap.test(account);
    state.accounts.push(account);
    write(state);
    return { account: presets.publicAccount(account, state.accounts.length - 1), test: result };
  }

  async function updateAccount(id, input) {
    const fields = presets.normalizeAccount(input, { partial: true });
    const state = requireOn();
    const account = accountOf(state, id);
    if (fields.address && fields.address.toLowerCase() !== account.address.toLowerCase()) throw new MailError(400, 'MAIL_INVALID', 'The address of an account cannot change: add the other mailbox as a new account');
    delete fields.address;
    const next = { ...account, ...fields };
    const loginChanged = ['password', 'host', 'port', 'security', 'username', 'preset'].some(key => fields[key] !== undefined && fields[key] !== account[key]);
    presets.connectionOf(next);
    let result = null;
    if (loginChanged) result = await imap.test(next);
    state.accounts[state.accounts.indexOf(account)] = next;
    write(state);
    if (loginChanged) imap.dropAccount(id);
    return { account: presets.publicAccount(next, state.accounts.indexOf(next)), test: result };
  }

  function removeAccount(id) {
    const state = read();
    const account = accountOf(state, id);
    state.accounts.splice(state.accounts.indexOf(account), 1);
    write(state);
    imap.dropAccount(id);
  }

  // Handing the accounts of an engine that is not the main one over to the main engine (services/mail-home.js): only the main's own import route and this
  // engine's migration call these, never a page route.
  const exportAccounts = () => read().accounts.map(account => ({ ...account }));
  function importAccounts(list) {
    if (!Array.isArray(list)) throw new MailError(400, 'MAIL_INVALID', 'accounts must be a list');
    const state = read();
    const accepted = [];
    for (const item of list) {
      if (!isObject(item) || !presets.ACCOUNT_ID.test(item.id || '') || typeof item.password !== 'string') continue;
      let fields;
      try { fields = presets.normalizeAccount({ ...item, preset: item.preset || 'custom' }); } catch { continue; }
      if (state.accounts.length >= presets.MAX_ACCOUNTS) break;
      if (state.accounts.some(account => account.id === item.id || account.address.toLowerCase() === fields.address.toLowerCase())) { accepted.push(item.id); continue; } // there already: the copy here may go
      state.accounts.push({ id: item.id, createdAt: item.createdAt || new Date(now()).toISOString(), color: presets.COLORS.includes(item.color) ? item.color : nextColor(state.accounts), label: fields.label || fields.address, ...fields });
      accepted.push(item.id);
    }
    write(state);
    return accepted;
  }
  function releaseAccounts(accepted) {
    const state = read();
    state.accounts = state.accounts.filter(account => !accepted.includes(account.id));
    write(state);
    for (const id of accepted) imap.dropAccount(id);
  }

  // ---- Reading ----
  const accountFor = (state, wanted) => accountOf(state, wanted);
  async function folders({ account: id }) {
    const state = requireOn();
    const account = accountFor(state, id);
    return { account: id, folders: await imap.folders(account) };
  }

  const cursorOf = text => {
    if (!text) return null;
    try {
      const value = JSON.parse(Buffer.from(String(text), 'base64url').toString('utf8'));
      if (!isObject(value)) return null;
      const out = {};
      for (const [key, uid] of Object.entries(value)) if (presets.ACCOUNT_ID.test(key) && Number.isInteger(uid) && uid >= 0) out[key] = uid;
      return out;
    } catch { return null; }
  };
  const encodeCursor = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  function queryOf(input) {
    const query = {};
    if (input.unread === true || input.unread === '1' || input.unread === 'true') query.unread = true;
    for (const [key, name] of [['q', 'text'], ['from', 'from'], ['to', 'to'], ['subject', 'subject']]) {
      if (input[key] === undefined || input[key] === '') continue;
      if (typeof input[key] !== 'string' || input[key].length > TEXT_QUERY) throw new MailError(400, 'MAIL_INVALID', `${key} must be text of at most ${TEXT_QUERY} characters`);
      query[name] = input[key];
    }
    for (const key of ['since', 'before']) if (input[key] !== undefined && input[key] !== '') query[key] = input[key];
    return Object.keys(query).length ? query : null;
  }

  // One page of messages, newest first. One account: its folder (INBOX by default). No account: the INBOX of every account, merged by date.
  async function messages(input = {}) {
    const state = requireOn();
    const limit = Math.min(Math.max(Number.parseInt(input.limit, 10) || PAGE_DEFAULT, 1), PAGE_MAX);
    const query = queryOf(input);
    const cursor = cursorOf(input.cursor);
    if (input.account) {
      const account = accountFor(state, input.account);
      const folder = typeof input.folder === 'string' && input.folder ? input.folder : 'INBOX';
      const page = await imap.messages(account, { folder, limit, beforeUid: cursor ? cursor[account.id] || 0 : 0, query });
      return { messages: page.messages.map(item => ({ ...item, accountLabel: account.label || account.address, accountColor: account.color })), nextCursor: page.nextBeforeUid ? encodeCursor({ [account.id]: page.nextBeforeUid }) : null, errors: [], ...(page.unread === undefined ? {} : { unread: page.unread }) };
    }
    const wanted = state.accounts.filter(account => !cursor || Object.hasOwn(cursor, account.id));
    const settled = await Promise.all(wanted.map(async account => {
      const before = cursor ? cursor[account.id] || 0 : 0;
      try { return { account, before, page: await imap.messages(account, { folder: 'INBOX', limit, beforeUid: before, query }) }; } catch (error) { return { account, before, error }; }
    }));
    const errors = settled.filter(item => item.error).map(errorOf);
    if (!settled.some(item => item.page) && settled.length) throw allFailed(settled, errors);
    const all = settled.filter(item => item.page).flatMap(item => item.page.messages.map(message => ({ ...message, accountLabel: item.account.label || item.account.address, accountColor: item.account.color })));
    all.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.uid - a.uid);
    const shown = all.slice(0, limit);
    const next = {};
    for (const item of settled) {
      if (!item.page) continue;
      const mine = shown.filter(message => message.account === item.account.id);
      const hiddenMore = item.page.messages.length > mine.length;
      if (!hiddenMore && !item.page.nextBeforeUid) continue;
      next[item.account.id] = mine.length ? Math.min(...mine.map(message => message.uid)) : item.before;
    }
    // The unread count of the inboxes that answered (first page only).
    const counts = settled.filter(item => item.page && item.page.unread !== undefined).map(item => item.page.unread);
    return { messages: shown, nextCursor: Object.keys(next).length ? encodeCursor(next) : null, errors, ...(counts.length ? { unread: counts.reduce((sum, count) => sum + count, 0) } : {}) };
  }
  const errorOf = item => ({ account: item.account.id, label: item.account.label || item.account.address, code: item.error.code || 'MAIL_SERVER_ERROR', message: item.error.message });
  const allFailed = (settled, errors) => Object.assign(new MailError(settled[0].error.statusCode || 502, settled[0].error.code || 'MAIL_SERVER_ERROR', errors.map(item => `${item.label}: ${item.message}`).join(' ')), { extra: { errors } });

  // "Mark all as read": the unread messages that match the list's filters (one account and folder, or every inbox), the newest MARK_MAX of them.
  // -> { ids, limit, capped, errors }: `ids` are exactly the messages changed, so Undo can mark them unread again.
  async function markAll(input = {}) {
    const state = requireOn();
    const query = queryOf(input);
    const accounts = input.account ? [accountFor(state, input.account)] : state.accounts;
    const folder = input.account && typeof input.folder === 'string' && input.folder ? input.folder : 'INBOX';
    const done = [];
    const failed = [];
    let capped = false;
    let answered = 0;
    for (const account of accounts) {
      try {
        const result = await imap.markAllRead(account, { folder, query, max: MARK_MAX - done.length });
        answered += 1;
        done.push(...result.ids);
        if (result.total > result.ids.length) capped = true;
      } catch (error) { failed.push({ account, error }); }
    }
    if (failed.length && !answered) throw allFailed(failed, failed.map(errorOf));
    return { ids: done, limit: MARK_MAX, capped, errors: failed.map(errorOf) };
  }

  // Several messages marked at once (the Undo of markAll). -> { ids, errors }
  async function markMany(list, read) {
    if (typeof read !== 'boolean') throw new MailError(400, 'MAIL_INVALID', 'read must be true or false');
    if (!Array.isArray(list) || list.length > MARK_MAX) throw new MailError(400, 'MAIL_INVALID', `ids must be a list of at most ${MARK_MAX} message ids`);
    const state = requireOn();
    const groups = new Map();
    for (const id of list) {
      const parsed = typeof id === 'string' ? ids.parseId(id) : null;
      if (!parsed) throw new MailError(400, 'MAIL_INVALID_ID', 'This is not a message id: take it from a list');
      const key = JSON.stringify([parsed.account, parsed.folder, String(parsed.uidValidity)]);
      if (!groups.has(key)) groups.set(key, { account: accountFor(state, parsed.account), ids: [] });
      groups.get(key).ids.push(id);
    }
    const done = [];
    const failed = [];
    for (const group of groups.values()) {
      try { done.push(...(await imap.setSeenMany(group.account, group.ids, read)).ids); } catch (error) { failed.push({ account: group.account, error }); }
    }
    if (failed.length && !done.length) throw allFailed(failed, failed.map(errorOf));
    return { ids: done, errors: failed.map(errorOf) };
  }

  function accountOfId(id) {
    const parsed = ids.parseId(id);
    if (!parsed) throw new MailError(400, 'MAIL_INVALID_ID', 'This is not a message id: take it from a list');
    return accountFor(requireOn(), parsed.account);
  }
  async function message(id) {
    const account = accountOfId(id);
    const result = await imap.message(account, id);
    return { ...result, accountLabel: account.label || account.address, accountColor: account.color };
  }
  const attachment = (id, selector, sink) => imap.attachment(accountOfId(id), id, selector, sink);
  async function mark(id, read) {
    if (typeof read !== 'boolean') throw new MailError(400, 'MAIL_INVALID', 'read must be true or false');
    return imap.setSeen(accountOfId(id), id, read);
  }
  const archive = id => imap.archive(accountOfId(id), id);
  const unarchive = (id, folder) => imap.move(accountOfId(id), id, typeof folder === 'string' && folder ? folder : 'INBOX');

  return { presetList, status, setEnabled, addAccount, updateAccount, removeAccount, exportAccounts, importAccounts, releaseAccounts, folders, messages, message, attachment, mark, markAll, markMany, archive, unarchive, isEnabled: () => read().enabled, hasAccounts: () => read().accounts.length > 0, imap, KEY };
}

let shared = null;
function getMailService() {
  if (shared) return shared;
  const config = require('../config');
  shared = createMail({ db: require('../db'), sessionSecret: config.sessionSecret });
  return shared;
}

module.exports = { createMail, getMailService, MailError, KEY };
