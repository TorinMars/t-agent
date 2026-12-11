'use strict';
// The mailbox providers of the mail reader ("Presets" in docs/design/mail.md): the IMAP server of each, where the person gets the authorization code,
// and the checks of an account's fields. Pure: no Node module, no DOM, so the page (scripts/h5-shell/Mail.jsx) and the server share it.

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ACCOUNT_ID = /^ma-[a-z0-9]{8}$/;
const MAX_ACCOUNTS = 10;
const SECURITY = Object.freeze(['ssl', 'starttls', 'none']);
const COLORS = Object.freeze(['blue', 'teal', 'orange', 'pink', 'purple', 'green', 'amber', 'cyan']);

// `idCommand`: the server wants the IMAP ID command before it lets a client open a folder (163 and 126 answer "Unsafe Login" without it); imapflow sends
// it when the server offers it, with the client name below. `archive: 'all'`: Gmail has no archive folder, archiving takes a message out of the inbox
// and keeps it in All Mail.
const PRESETS = Object.freeze([
  { id: 'qq', label: 'QQ Mail', host: 'imap.qq.com', port: 993, security: 'ssl', hint: 'On mail.qq.com open Settings, then Account, turn on IMAP/SMTP and generate an authorization code. Enter that code, not your QQ password.' },
  { id: '163', label: '163 Mail', host: 'imap.163.com', port: 993, security: 'ssl', idCommand: true, hint: 'On mail.163.com open Settings, then POP3/SMTP/IMAP, turn on IMAP and copy the authorization code it shows. Enter that code, not your login password.' },
  { id: '126', label: '126 Mail', host: 'imap.126.com', port: 993, security: 'ssl', idCommand: true, hint: 'On mail.126.com open Settings, then POP3/SMTP/IMAP, turn on IMAP and copy the authorization code it shows. Enter that code, not your login password.' },
  { id: 'gmail', label: 'Gmail', host: 'imap.gmail.com', port: 993, security: 'ssl', archive: 'all', hint: 'Turn on 2-Step Verification for the Google account, then create an app password at https://myaccount.google.com/apppasswords and enter it here. Your Google password does not work.' },
  { id: 'icloud', label: 'iCloud Mail', host: 'imap.mail.me.com', port: 993, security: 'ssl', hint: 'At appleid.apple.com open Sign-In and Security, create an app-specific password and enter it here. Your Apple ID password does not work.' },
  { id: 'exmail', label: 'Tencent Exmail', host: 'imap.exmail.qq.com', port: 993, security: 'ssl', hint: 'In Exmail open Settings, then Account, turn on IMAP and create a client-specific password (or use the authorization code your administrator allows). Enter it here.' },
  { id: 'aliyun', label: 'Aliyun Mail', host: 'imap.aliyun.com', port: 993, security: 'ssl', hint: 'In Aliyun Mail turn on IMAP in the settings and enter your mailbox password, or the independent password it creates. For a company mailbox use Other with imap.qiye.aliyun.com.' },
  { id: 'custom', label: 'Other', host: '', port: 993, security: 'ssl', custom: true, hint: 'Enter the IMAP server, port and encryption from your provider\'s help page. Most providers want an app password or an authorization code here, not the login password.' },
]);
// Listed, not usable: the reason is shown instead of pretending it works.
const UNSUPPORTED = Object.freeze([
  { id: 'outlook', label: 'Outlook.com and Hotmail', reason: 'Microsoft no longer allows a password over IMAP for Outlook.com and Hotmail: it needs a sign-in with OAuth, which is not supported yet.' },
]);
const CLIENT_INFO = Object.freeze({ name: 'T-Agent', version: '1.0', vendor: 'T-Agent' });

const presetOf = id => PRESETS.find(preset => preset.id === id) || null;
const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])$/i;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const ADDRESS = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,255}$/;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function bad(message) { return Object.assign(new Error(message), { code: 'MAIL_INVALID', statusCode: 400 }); }

// The fields of an account from a request body -> { label, address, username, preset, host, port, security, password? } (the password only when it was sent),
// or throws MAIL_INVALID (400). `partial`: an edit, where every field is optional.
function normalizeAccount(input, { partial = false } = {}) {
  if (!isObject(input)) throw bad('The account is not valid');
  const out = {};
  const text = (name, max) => {
    if (input[name] === undefined) return undefined;
    if (typeof input[name] !== 'string') throw bad(`${name} must be text`);
    const value = input[name].trim();
    if (value.length > max) throw bad(`${name} is too long`);
    return value;
  };
  const address = text('address', 320);
  if (address !== undefined) { if (!ADDRESS.test(address)) throw bad('Enter the email address of the mailbox'); out.address = address; } else if (!partial) throw bad('Enter the email address of the mailbox');
  const preset = text('preset', 20);
  if (preset !== undefined) {
    if (UNSUPPORTED.some(item => item.id === preset)) throw bad(UNSUPPORTED.find(item => item.id === preset).reason);
    if (!presetOf(preset)) throw bad('Choose one of the mailbox providers');
    out.preset = preset;
  } else if (!partial) out.preset = 'custom';
  const label = text('label', 60);
  if (label !== undefined) out.label = label;
  const username = text('username', 320);
  if (username !== undefined) out.username = username;
  const password = input.password;
  if (password !== undefined) {
    if (typeof password !== 'string' || !password || password.length > 512 || /[\r\n\0]/.test(password)) throw bad('Enter the authorization code or app password');
    out.password = password;
  } else if (!partial) throw bad('Enter the authorization code or app password');
  const chosen = presetOf(out.preset || (isObject(input) && typeof input.preset === 'string' ? input.preset : ''));
  const custom = !chosen || chosen.custom;
  if (custom || input.host !== undefined) {
    const host = text('host', 253);
    if (host !== undefined) {
      if (!HOST.test(host) && !LOCAL_HOST.test(host)) throw bad('Enter the IMAP server name, for example imap.example.com');
      out.host = host.toLowerCase();
    } else if (!partial && custom) throw bad('Enter the IMAP server name, for example imap.example.com');
  }
  if (input.port !== undefined && input.port !== null && input.port !== '') {
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('The port must be a number from 1 to 65535');
    out.port = port;
  }
  if (input.security !== undefined) {
    if (!SECURITY.includes(input.security)) throw bad('The encryption must be ssl, starttls or none');
    out.security = input.security;
  }
  return out;
}

// The connection of a stored account: its preset's server unless it names its own. 'none' (no encryption) only for a server on this computer: a password never crosses a network in clear.
function connectionOf(account) {
  const preset = presetOf(account.preset) || presetOf('custom');
  const host = preset.custom ? (account.host || preset.host) : preset.host; // a provider's server is its own: a host sent with it is not used
  const security = account.security || preset.security;
  const port = Number(account.port) || (security === 'ssl' ? 993 : 143);
  if (security === 'none' && !LOCAL_HOST.test(host)) throw bad('An unencrypted connection is only allowed to a server on this computer');
  return { host, port, security, username: account.username || account.address, idCommand: Boolean(preset.idCommand), archive: preset.archive || null, hint: preset.hint };
}

// What the page and the commands may see of an account: never the password.
function publicAccount(account, index = 0) {
  const connection = (() => { try { return connectionOf(account); } catch { return null; } })();
  return {
    id: account.id, label: account.label || account.address, address: account.address, preset: account.preset, username: account.username || '',
    host: connection ? connection.host : account.host || '', port: connection ? connection.port : null, security: connection ? connection.security : account.security || 'ssl',
    color: account.color || COLORS[index % COLORS.length], createdAt: account.createdAt || null, password: { set: Boolean(account.password) },
  };
}

module.exports = { PRESETS, UNSUPPORTED, CLIENT_INFO, ACCOUNT_ID, MAX_ACCOUNTS, SECURITY, COLORS, ID_CHARS, LOCAL_HOST, presetOf, normalizeAccount, connectionOf, publicAccount };
