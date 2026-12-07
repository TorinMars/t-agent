// The permissions of a scheduled script ("Schedule grants" in docs/design/attention-schedule-runs.md): the requests (the one place that knows the routes of
// the grant API) and the texts of the Permissions part of the edit view. Pure logic, no DOM and no React; the requests take the page's request function
// (`api` of common.jsx) first, so a test gives its own (test/h5-attention-grants.test.js). Only AttentionGrant.jsx imports it.
import { GRANT_SCOPES } from './attention-schedule.mjs';

// What a script may use, in the words of the page (the checkboxes). `browser` also covers `tcli site`.
export const SCOPE_LABELS = { browser: 'Browser (tcli browser and tcli site)', oss: 'Files (tcli oss)', notify: 'Messages (tcli notify)', mindmap: 'Mind maps (tcli mindmap)' };
export const SCOPE_SHORT = { browser: 'browser', oss: 'files', notify: 'messages', mindmap: 'mind maps' };

export const grantUrl = (base, id, tail = '') => `${base}/${encodeURIComponent(id)}/grant${tail}`;
// GET <base>/:id/grant -> { item_id, action, state, engine?, scopes?, grant?, uses_session? }.
export async function fetchGrant(request, base, id) { return request('GET', grantUrl(base, id)); }
// POST <base>/:id/grant/revoke and /reissue -> the new state of the same shape.
export async function revokeGrant(request, base, id) { return request('POST', grantUrl(base, id, '/revoke'), {}); }
export async function reissueGrant(request, base, id) { return request('POST', grantUrl(base, id, '/reissue'), {}); }

// What a failed read means: 'unsupported' (an older engine without the route: the part says nothing), 'offline' (the engine that runs the script cannot be
// reached), else 'error'.
export function failureOf(error) {
  const status = error && error.status;
  const code = error && error.data && error.data.error;
  if (code === 'GRANT_ENGINE_OLD' || status === 404 || status === 501 || code === 'GRANT_UNSUPPORTED') return 'unsupported';
  if (code === 'GRANT_ENGINE_OFFLINE' || (status === 409 && code === 'ATTENTION_OWNER_OFFLINE')) return 'offline';
  return 'error';
}

const pad = n => String(n).padStart(2, '0');
const clock = date => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
// "10:42" for today, "12-07 10:42" for another day ('' when there is no time).
export function momentText(value, now = new Date()) {
  const at = Date.parse(value || '');
  if (!Number.isFinite(at)) return '';
  const date = new Date(at);
  const today = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return today ? clock(date) : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock(date)}`;
}
// The state line of an issued grant: { text, parts } where `key` names the English template for the translation.
//   active, used:   "Last used today 10:42 · browser"  /  "Last used 12-06 09:00 · browser"
//   active, unused: "Not used yet"
//   revoked:        "Revoked on 12-07 10:00: The script changed"
export function stateLine(grant, now = new Date()) {
  if (!grant) return null;
  if (grant.revoked_at) {
    return { key: 'Revoked on {1}: {2}', values: [momentText(grant.revoked_at, new Date(0)) || '', String(grant.revoked_reason || '')] };
  }
  if (!grant.last_used_at) return { key: 'Not used yet', values: [] };
  const when = momentText(grant.last_used_at, now);
  const today = Boolean(when) && !/^\d\d-\d\d /.test(when);
  const scope = grant.last_used_scope ? SCOPE_SHORT[grant.last_used_scope] || grant.last_used_scope : '';
  return { key: today ? 'Last used today {1}' : 'Last used {1}', values: [when], scope };
}
// The last refusal of an active grant: "Refused at 10:42: <message>" or null.
export function refusalLine(grant, now = new Date()) {
  const refusal = grant && grant.last_refusal;
  if (!refusal || !refusal.at) return null;
  return { key: 'Last refused at {1}: {2}', values: [momentText(refusal.at, now), String(refusal.message || '')] };
}
// The scopes of the form that are saved with the item, the other way round: the list the checkboxes start from.
export const scopesOf = list => (Array.isArray(list) ? GRANT_SCOPES.filter(scope => list.includes(scope)) : [...GRANT_SCOPES]);
export const toggleScope = (list, scope, on) => GRANT_SCOPES.filter(name => (name === scope ? on : (list || []).includes(name)));
