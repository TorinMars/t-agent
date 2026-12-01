// The wire contract of the side panel, sessions and downloads work (section 3 of the plan; "Wire: sessions and requests" in
// docs/design/browser-permissions.md). Every feature name, message type and error code in one place, so the packages agree on spellings.
// Plain constants, no behaviour. Release 1 = extension 1.1.0; the block at the end is Release 2 (1.2.0) and is not used yet.

// Hello `features` of the extension, and `features` of the server's welcome.
export const FEATURE = Object.freeze({
  SESSION_BIND: 'session.bind',
  EXT_REQ: 'ext.req',
  TAB_STATE: 'tab.state',
  DOWNLOADS: 'downloads',
});

// Messages on the socket (besides hello, welcome, cmd, result, event, ping, pong, reload that exist today).
export const MSG = Object.freeze({
  REQ: 'req', // extension to server: { type, id: 'q_<n>', method, params }
  RES: 'res', // server to extension: { type, id, ok, result | error: { code, message } }
});

// Requests of the extension to the server (`req`).
export const REQ = Object.freeze({
  SESSIONS_LIST: 'sessions.list',
  SESSION_INTERRUPT: 'session.interrupt',
});

// Events of the extension (`event`).
export const EVENT = Object.freeze({
  TAB_HANDED: 'tab.handed', // gains session_key, site, mode
  TAB_STATE: 'tab.state',
});

// Tab states of `tab.state` and of the panel.
export const TAB_STATES = Object.freeze(['working', 'idle', 'waiting', 'paused', 'stopped']);

// Methods added by Release 1.
export const DOWNLOAD_METHOD_NAMES = Object.freeze(['downloads.list', 'downloads.wait']);

// Messages inside the extension (panel, popup, options, pill); section 3.10.
export const PANEL = Object.freeze({
  PORT: 'tagent-panel',
  HELLO: 'panel.hello',
  STATE: 'panel.state',
  SESSIONS: 'panel.sessions',
  TAB: 'panel.tab',
  HANDOVER: 'panel.handover',
  TAKEBACK: 'panel.takeback',
  STOP: 'panel.stop',
  RESUME: 'panel.resume',
  STOP_ALL: 'panel.stop_all',
  INTERRUPT: 'panel.interrupt',
  CROSSING: 'panel.crossing',
  CLOSE_TAB: 'panel.close_tab',
  SHOW_TAB: 'panel.show_tab',
  OPEN_TAGENT: 'panel.open_tagent',
});
export const PILL = Object.freeze({ STOP: 'pill.stop', RESUME: 'pill.resume', REVIEW: 'pill.review' });
export const CROSSING_ANSWERS = Object.freeze(['take_back', 'go_back', 'allow_once', 'allow_handover']);

// Error codes the extension answers in Release 1 (the alternation in background.js, EXTENSION_STATUS in services/browser-bridge.js,
// HINTS in lib/browser-error-hints.js).
export const CODE = Object.freeze({
  TAB_HANDED_TO_OTHER: 'TAB_HANDED_TO_OTHER',
  SITE_NOT_ALLOWED: 'SITE_NOT_ALLOWED',
  STOPPED_BY_USER: 'STOPPED_BY_USER',
  DOWNLOAD_NOT_FOUND: 'DOWNLOAD_NOT_FOUND',
  DOWNLOAD_NOT_READY: 'DOWNLOAD_NOT_READY',
});
// Answers of the server to a `req` (never tcli errors).
export const REQ_CODE = Object.freeze({ UNKNOWN_REQUEST: 'UNKNOWN_REQUEST', RATE_LIMITED: 'RATE_LIMITED', SESSION_NOT_FOUND: 'SESSION_NOT_FOUND' });

// Release 2 (extension 1.2.0), listed here so the names are reserved; nothing in Release 1 uses them.
export const RELEASE2 = Object.freeze({
  FEATURE: 'approval',
  EVENTS: Object.freeze(['cmd.held', 'cmd.resumed', 'approval.requested', 'approval.resolved']),
  MESSAGES: Object.freeze(['approval.answer', 'rules.changed']),
  CODES: Object.freeze(['ACTION_DENIED', 'ACTION_TIMEOUT', 'WAITING_FOR_USER', 'TARGET_CHANGED']),
});
