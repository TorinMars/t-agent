// The gate of the worker: which session may use which tab and site, which risky actions wait for the person, and Stop ("The gate: session,
// site, stop" and "The gate: questions, rules, modes" in docs/design/browser-permissions.md). State and decisions only: Chrome and the clock
// are injected, so every rule is unit-testable (test/gate.test.cjs, test/gate-approvals.test.cjs). background.js owns the Chrome calls and
// calls the functions below at the places its run() passes.
//
// What it keeps per tab id: the handover (the session, its sites, the mode), the sessions that were stopped, who opened an owned tab, the
// open `site` question (the crossing) and the allow-once of it, the open action question (`approval`), the time of its last allowed download,
// the queue of acting commands, and the steps with the tab's state. Besides the tabs: the rules of each session, the local additions of
// "always" answers and the decisions.
import { FEATURE } from './wire.js';
import { NEVER_ALWAYS } from './risk.js';

export const NO_SESSION = '';
export const LIMITS = Object.freeze({
  steps: 30, // kept in memory per tab
  stepsPersisted: 10,
  stepsPanel: 10,
  queue: 20, // commands waiting in one tab's queue
  approvals: 20, // open action questions per browser
  approvalMs: 300000, // how long a question waits for the person (5 minutes, fixed)
  decisions: 50, // kept, newest first
  downloadOkMs: 10000, // a download starting after an allowed download question on the same tab
  idleMs: 3 * 60000, // a tab is "working" for this long after its last command
  sites: 10, // per handover
  owners: 500,
  activityTabs: 50,
  name: 60,
  title: 80,
  url: 300
});
const RULE_SESSIONS = 200; // rule lists kept per session key; the least recently noted goes first
const RULE_ITEMS = 50; // items kept in one session's rule list
const DECISION_RESULTS = Object.freeze(['allowed_once', 'allowed_always', 'denied', 'no_answer']);
const AGENTS = ['claude', 'codex', 'opencode'];
// Commands that never read or act on a page: they may come without a session (the bridge's tab care, the desktop window, the tab list).
const SESSIONLESS = new Set(['tabs.reveal', 'tabs.list']);
// Commands that only read (they never wait in the queue). Everything else acts and takes the tab's queue ("The checks of a command" in docs/design/browser-permissions.md).
const READS = new Set(['page.snapshot', 'page.query', 'page.wait', 'page.screenshot', 'page.console', 'net.start', 'net.stop', 'net.list', 'net.get', 'record.start', 'record.stop', 'debug.detach', 'tabs.activate', 'downloads.list', 'downloads.wait']);
export const isRead = (method, p = {}) => READS.has(method) || method === 'page.dialog' && (p.action === undefined || p.action === 'status');
// T-Agent's own tab care and the desktop window need no session.
export const isSessionless = (method, p = {}) => SESSIONLESS.has(method) || method === 'tabs.close' && p.auto === true;

const fail = (code, message) => {
  throw new Error(`${code}: ${message}`);
};
const text = (value, n) => typeof value === 'string' && value ? value.slice(0, n) : null;
// The session of a command as the bridge proved it (never from the command's params): plain strings, cut to their limits.
export function cleanSession(s) {
  if (!s || typeof s !== 'object' || typeof s.key !== 'string' || !s.key || s.key.length > 200) return null;
  return {
    key: s.key,
    task_id: text(s.task_id, 40),
    terminal_id: text(s.terminal_id, 80),
    name: text(s.name, LIMITS.name),
    task_title: text(s.task_title, LIMITS.title),
    agent: AGENTS.includes(s.agent) ? s.agent : null,
    engine: text(s.engine, 40)
  };
}
export const labelOf = s => s?.name || s?.task_title || 'another session';
const keyOf = meta => meta?.session?.key || NO_SESSION;
const siteBrief = site => site ? {
  key: site.key,
  label: site.label
} : null;
const randomId = () => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789',
    bytes = new Uint8Array(10);
  (globalThis.crypto || {}).getRandomValues?.(bytes);
  return 'ap_' + Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
};
export const stoppedError = () => new Error('STOPPED_BY_USER: The person stopped this session in the browser.');

// deps: now(), siteOf, inSites, stepOf, stepText, stepImperative (the sites and steps modules), emit(name, data) (events to the bridge, called
// only while the server speaks `session.bind`), onState(tabId, state, info) (a tab's state changed), onChange() (anything the panel draws
// changed), onMute(tabId, muted) (a paused tab's capture drops what the page does), setTimer / clearTimer.
export function createGate(deps) {
  const {
    now = Date.now,
    siteOf,
    stepOf,
    stepText,
    stepImperative = stepText,
    emit = () => {},
    onState = () => {},
    onChange = () => {},
    onMute = () => {},
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = h => clearTimeout(h)
  } = deps;
  const handovers = new Map(), // tab id -> { session | null, sites: [{ key, label }], mode, since, last_allowed_url }
    stops = new Map(), // tab id -> Set of session keys ('*' = every session)
    stopInfo = new Map(), // tab id -> { at, cancelled, refused }
    owners = new Map(), // tab id -> session (who opened an owned tab)
    tabs = new Map(); // tab id -> runtime state
  const rules = new Map(), // session key -> [{ site, kinds }] (the cmd.rules of its last command)
    localRules = new Map(), // session key + '|' + site key -> Set of kinds (the "always" answers of this worker)
    decisions = []; // { at, tab_id, session_key, text, result, verb, name }, newest first
  const conn = {
    on: false,
    approval: false,
    features: [],
    engine: null,
    ownOrigins: []
  };
  const runtime = id => {
    let t = tabs.get(id);
    if (!t) tabs.set(id, t = {
      steps: [],
      seq: 0,
      slot: null,
      waiting: [],
      running: new Set(),
      lastEnd: 0,
      crossing: null,
      allowOnce: null,
      approval: null,
      downloadOk: 0,
      lastState: null,
      timer: null
    });
    return t;
  };

  // ---- The server's features ------------------------------------------------------------------------------------------------------------
  function configure(welcome) {
    const features = Array.isArray(welcome?.features) ? welcome.features.filter(f => typeof f === 'string').slice(0, 40) : [];
    conn.features = features;
    conn.on = features.includes(FEATURE.SESSION_BIND);
    conn.approval = features.includes('approval');
    // A new connection knows nothing of the "always" answers of the old one: they are dropped here and come again with the commands.
    localRules.clear();
    conn.engine = welcome?.engine && typeof welcome.engine === 'object' ? {
      instance_id: text(welcome.engine.instance_id, 80),
      name: text(welcome.engine.name, 40)
    } : null;
    conn.ownOrigins = (Array.isArray(welcome?.own_origins) ? welcome.own_origins : []).filter(o => typeof o === 'string').slice(0, 10);
    onChange();
  }
  const events = {
    emit: (name, data) => {
      if (conn.on) emit(name, data);
    }
  };

  // ---- Handovers, owners ----------------------------------------------------------------------------------------------------------------
  // A handover bound to a session and to the site of the tab's address now (`panel.handover`).
  function handOver(id, {
    session,
    url,
    mode = 'ask'
  }) {
    const site = siteOf(url);
    if (!site) fail('TAB_NOT_SCRIPTABLE', 'This page cannot be controlled');
    const s = cleanSession(session);
    if (!s) fail('BAD_PARAMS', 'A session is required');
    const h = {
      session: s,
      sites: [siteBrief(site)],
      mode: mode === 'free' ? 'free' : 'ask',
      since: now(),
      last_allowed_url: String(url).slice(0, 2000)
    };
    handovers.set(id, h);
    stops.delete(id);
    stopInfo.delete(id);
    const t = runtime(id);
    if (t.crossing) closeCrossing(id, 'cancelled', 'taken_back');
    if (t.approval) closeApproval(id, 'cancelled', 'taken_back');
    t.allowOnce = null;
    refresh(id);
    return h;
  }
  const handoverOf = id => handovers.get(id) || null;
  const boundSession = id => handovers.get(id)?.session || owners.get(id) || null;
  // The mode of a bound handover ("The mode of a handover" in docs/design/browser-permissions.md): `ask` or `free`.
  function setMode(id, mode) {
    const h = handovers.get(id);
    if (!h?.session) fail('BAD_PARAMS', 'This tab is not handed to a session');
    if (mode !== 'ask' && mode !== 'free') fail('BAD_PARAMS', 'Unknown mode');
    h.mode = mode;
    refresh(id);
    return h;
  }
  // The live handovers that act without asking (`options.rules`; "Modes, saved permissions and the default" in docs/design/browser-permissions.md).
  function freeHandovers() {
    const out = [];
    for (const [id, h] of handovers) if (h.session && h.mode === 'free') out.push({
      tab_id: id,
      session: {
        name: h.session.name,
        task_title: h.session.task_title,
        agent: h.session.agent
      },
      site: h.sites[0]?.label || '',
      since: h.since
    });
    return out;
  }
  function setOwner(id, session) {
    const s = cleanSession(session);
    if (!s) return;
    owners.set(id, s);
    for (const key of [...owners.keys()]) if (owners.size > LIMITS.owners) owners.delete(key);else break;
  }
  const ownerOf = id => owners.get(id) || null;
  // A tab the recorded page opened, from a handed tab: bound like its opener ("The site of an address").
  function inherit(from, to) {
    const h = handovers.get(from);
    if (!h?.session) return false;
    handovers.set(to, {
      ...h,
      sites: h.sites.map(s => ({ ...s }))
    });
    return true;
  }
  // Another session's tab: a command with no named tab skips it.
  function foreign(id, session) {
    const bound = boundSession(id);
    return !!bound && !!session && bound.key !== session.key;
  }

  // ---- The policy, the rules and the local additions (sections B and 3.8) ----------------------------------------------------------------
  // Whether this risky action of this session on this tab waits for the person. risk: { kind, can_always } from classify; where: { handed,
  // siteKey }. A tab with a bound handover asks in mode `ask` and never in mode `free` (except the NEVER kinds); a legacy handover without a
  // session always asks; a tab a session opened does not ask for a script (only the page it acts on is protected there).
  function asks(id, session, risk, where = {}) {
    if (!conn.on || !conn.approval) return false;
    if (!session?.key || !risk?.kind) return false;
    const kind = String(risk.kind).split(':')[0];
    if (NEVER_ALWAYS.includes(kind)) return true;
    const covered = () => covers(session.key, where.siteKey, risk.kind);
    const h = handovers.get(id);
    if (h?.session) return h.mode === 'free' ? false : !covered();
    if (where.handed) return !covered();
    return kind === 'script' ? false : !covered();
  }
  // The rules kept for a session plus the local additions of this worker, for one site key and one exact kind ('request:POST' does not
  // cover 'request:PUT'). A NEVER kind is never covered, whatever the rules say.
  function covers(sessionKey, siteKey, kind) {
    if (typeof sessionKey !== 'string' || !sessionKey) return false;
    if (typeof siteKey !== 'string' || !siteKey) return false;
    if (typeof kind !== 'string' || !kind) return false;
    if (NEVER_ALWAYS.includes(kind.split(':')[0])) return false;
    const kept = rules.get(sessionKey);
    if (kept?.some(r => r.site === siteKey && r.kinds.includes(kind))) return true;
    return localRules.get(sessionKey + '|' + siteKey)?.has(kind) || false;
  }
  // The cmd.rules of a command: replaces what is kept for that session key (items with a string site and an array of string kinds).
  function noteRules(session, list) {
    const key = session?.key;
    if (typeof key !== 'string' || !key) return;
    const clean = (Array.isArray(list) ? list : []).map(r => r && typeof r === 'object' && typeof r.site === 'string' && Array.isArray(r.kinds) ? {
      site: r.site,
      kinds: r.kinds.filter(k => typeof k === 'string')
    } : null).filter(Boolean).slice(0, RULE_ITEMS);
    rules.delete(key);
    rules.set(key, clean);
    while (rules.size > RULE_SESSIONS) rules.delete(rules.keys().next().value);
  }
  // The local additions of "always" answers, dropped on `rules.changed` and with a new welcome.
  function dropLocalRules() {
    localRules.clear();
  }
  function addLocalRule(sessionKey, siteKey, kind) {
    if (typeof sessionKey !== 'string' || !sessionKey || typeof siteKey !== 'string' || !siteKey || typeof kind !== 'string' || !kind) return;
    if (NEVER_ALWAYS.includes(kind.split(':')[0])) return;
    const key = sessionKey + '|' + siteKey;
    let set = localRules.get(key);
    if (!set) localRules.set(key, set = new Set());
    set.add(kind);
  }

  // ---- The checks of one command (4.1 steps 1 to 3) --------------------------------------------------------------------------------------
  const allowedSite = (id, h, key) => h.sites.some(s => s.key === key) || runtime(id).allowOnce?.site === key;
  const isGo = p => !['back', 'forward', 'reload'].includes(p?.action);
  // Throws the refusal, or returns. `tab` is the tab as Chrome has it now. Synchronous on purpose: the caller registers the command in the same
  // tick, so a Stop cannot fall between the check and the registration.
  function preflight(meta, method, p, tab) {
    if (isSessionless(method, p)) return;
    const id = tab.id,
      key = keyOf(meta),
      h = handovers.get(id);
    if (h?.session && h.session.key !== key) fail('TAB_HANDED_TO_OTHER', `This page was handed to another session (${labelOf(h.session)}). Only that session may use it`);
    if (isStopped(id, key)) throw stoppedError();
    // Nothing runs in a tab while the person decides about it (reads and acting commands alike; sessionless commands left above).
    if (tabs.get(id)?.approval) fail('WAITING_FOR_USER', 'A question to the person is open for this tab; nothing else runs there until they answer');
    if (!h?.session) return;
    const url = tab.url || tab.pendingUrl,
      here = siteOf(url);
    if (here) {
      if (allowedSite(id, h, here.key)) {
        if (h.sites.some(s => s.key === here.key)) h.last_allowed_url = String(url).slice(0, 2000);
        const c = runtime(id).crossing;
        if (c?.navigated) closeCrossing(id, 'cancelled', 'navigated_back');
      } else {
        if (!runtime(id).crossing) raise(id, h, {
          url,
          site: here,
          cause: 'page',
          navigated: true
        });
        // While the question is open the session may still leave the page or close it: `tabs.close`, and `tabs.navigate` to an allowed site.
        if (method === 'tabs.close') return;
        const to = method === 'tabs.navigate' && isGo(p) && p?.url ? siteOf(p.url) : null;
        if (to && allowedSite(id, h, to.key)) return;
        fail('SITE_NOT_ALLOWED', `The page is on ${here.label}, which this handover does not cover. Waiting for the person to allow it.`);
      }
    }
    // A go to another site is refused before the tab moves (the same question as a redirect).
    if (method === 'tabs.navigate' && isGo(p) && p?.url) {
      const to = siteOf(p.url);
      if (to && !allowedSite(id, h, to.key)) {
        raise(id, h, {
          url: p.url,
          site: to,
          cause: 'agent',
          navigated: false
        });
        fail('SITE_NOT_ALLOWED', `The page is on ${to.label}, which this handover does not cover. Waiting for the person to allow it.`);
      }
    }
  }
  // After an acting command, and when the tab's address changed (tabs.onUpdated): the handed tab left its sites?
  function settle(id, url, {
    afterStep = null
  } = {}) {
    const h = handovers.get(id);
    if (!h?.session) return null;
    const here = siteOf(url);
    if (!here) return null;
    const c = runtime(id).crossing;
    if (allowedSite(id, h, here.key)) {
      if (h.sites.some(s => s.key === here.key)) h.last_allowed_url = String(url).slice(0, 2000);
      if (c?.navigated) closeCrossing(id, 'cancelled', 'navigated_back');
      return null;
    }
    if (c) {
      if (afterStep && !c.after_step) c.after_step = afterStep;
      if (c.navigated) {
        c.to = {
          site: siteBrief(here),
          url: String(url).slice(0, LIMITS.url)
        };
        // The target of the open question changed in place: the server updates the request with the same id ("The gate: questions, rules, modes" in docs/design/browser-permissions.md).
        if (conn.approval) events.emit('approval.requested', crossingEvent(id, c, h));
      }
      return c;
    }
    return raise(id, h, {
      url,
      site: here,
      cause: 'page',
      navigated: true,
      afterStep
    });
  }
  const siteDenied = (id, url) => {
    const h = handovers.get(id),
      here = siteOf(url);
    return !!(h?.session && here && !allowedSite(id, h, here.key));
  };

  // ---- The crossing: the `site` question -------------------------------------------------------------------------------------------------
  // The `approval.requested` data of a `site` question (the object raise() emits; announce() and a changed target send it again).
  const crossingEvent = (id, c, h) => ({
    ...c,
    tab_id: id,
    session_key: h.session.key,
    cmd_id: null
  });
  function raise(id, h, {
    url,
    site,
    cause,
    navigated,
    afterStep = null
  }) {
    const t = runtime(id);
    const from = siteOf(h.last_allowed_url);
    const to = {
      site: siteBrief(site),
      url: String(url).slice(0, LIMITS.url)
    };
    if (t.crossing) {
      // The agent asked for yet another address while the question is open: the question is about the latest (the server treats the
      // request with a known id as an update; "The gate: questions, rules, modes" in docs/design/browser-permissions.md).
      if (!t.crossing.navigated) {
        t.crossing.to = to;
        if (conn.approval) events.emit('approval.requested', crossingEvent(id, t.crossing, h));
      }
      return t.crossing;
    }
    t.crossing = {
      id: randomId(),
      kind: 'site',
      from: {
        site: siteBrief(from),
        url: String(h.last_allowed_url).slice(0, LIMITS.url)
      },
      to,
      cause,
      after_step: afterStep,
      navigated,
      created_at: now(),
      expires_at: null,
      answers: ['take_back', 'go_back', 'allow_once', 'allow_handover']
    };
    onMute(id, true);
    if (conn.approval) events.emit('approval.requested', crossingEvent(id, t.crossing, h));
    refresh(id);
    return t.crossing;
  }
  function closeCrossing(id, outcome, reason, scope = null, by = 'system') {
    const t = tabs.get(id);
    if (!t?.crossing) return null;
    const c = t.crossing;
    t.crossing = null;
    onMute(id, false);
    if (conn.approval) events.emit('approval.resolved', {
      id: c.id,
      outcome,
      scope,
      by,
      reason,
      resolved_at: now()
    });
    refresh(id);
    return c;
  }
  // The person's answer. Returns what the worker must do in Chrome: { take_back: true } or { go_back: url }.
  function answerCrossing(id, answer, by = 'panel') {
    const t = tabs.get(id),
      h = handovers.get(id);
    if (!t?.crossing || !h) fail('BAD_PARAMS', 'No question is open for this tab');
    const c = t.crossing;
    if (!c.answers.includes(answer)) fail('BAD_PARAMS', 'Unknown answer');
    // A site question the person answers is a decision ("Decisions today"; "Decisions" in docs/design/browser-permissions.md); one that closes by itself is not. It is recorded
    // only once the answer takes effect (a handover full of sites refuses `allow_handover` before anything changes).
    const decide = result => addDecision({
      at: now(),
      tab_id: id,
      session_key: h.session?.key || null,
      text: `Go to ${c.to.site.label}`,
      result,
      verb: 'go',
      name: null
    });
    if (answer === 'take_back') {
      decide('denied');
      closeCrossing(id, 'cancelled', 'taken_back', null, by);
      return {
        take_back: true
      };
    }
    if (answer === 'go_back') {
      decide('denied');
      closeCrossing(id, 'cancelled', 'navigated_back', null, by);
      return c.navigated ? {
        go_back: h.last_allowed_url
      } : {};
    }
    if (answer === 'allow_once') {
      // `landed`: the tab is on that page already (a redirect); a navigation the session asked for has not happened yet.
      t.allowOnce = {
        site: c.to.site.key,
        landed: c.navigated
      };
      decide('allowed_once');
      closeCrossing(id, 'allowed', null, 'once', by);
      return {};
    }
    if (!h.sites.some(s => s.key === c.to.site.key)) {
      if (h.sites.length >= LIMITS.sites) fail('BAD_PARAMS', `A handover covers at most ${LIMITS.sites} sites`);
      h.sites.push(siteBrief(c.to.site));
    }
    if (c.navigated) h.last_allowed_url = c.to.url;
    decide('allowed_always');
    closeCrossing(id, 'allowed', null, 'handover', by);
    return {};
  }
  // A main frame committed a document: the allow-once of the page it was given for ends with the next one.
  function committed(id, url) {
    const t = tabs.get(id);
    if (!t?.allowOnce) return false;
    const here = siteOf(url);
    if (!t.allowOnce.landed && here && here.key === t.allowOnce.site) {
      t.allowOnce.landed = true;
      refresh(id);
      return false;
    }
    t.allowOnce = null;
    refresh(id);
    return true;
  }
  const crossingOf = id => tabs.get(id)?.crossing || null;
  const mutes = id => !!tabs.get(id)?.crossing;
  // The sites a page script may run on for this tab, or null when the tab has no site rule (the guard of "The real target").
  function guardOf(id) {
    const h = handovers.get(id);
    if (!h?.session) return null;
    const once = tabs.get(id)?.allowOnce;
    return {
      keys: [...h.sites.map(s => s.key), ...(once ? [once.site] : [])]
    };
  }

  // ---- The action question: a held command or a paused download waits for the person ------------------------------------------------------
  // The decisions ("Decisions today"; "Decisions" in docs/design/browser-permissions.md): one list for the browser, newest first, at most LIMITS.decisions.
  function addDecision(item) {
    decisions.unshift(item);
    if (decisions.length > LIMITS.decisions) decisions.length = LIMITS.decisions;
  }
  // The text of a decision: the imperative of the step, or the one sentence a download has (steps.js knows no `download` key).
  const decisionText = step => !step ? '' : step.key === 'download' ? `Download “${step.args?.name || ''}”` : stepImperative(step);
  const decisionResult = (outcome, scope) => outcome === 'allowed' ? scope === 'always' ? 'allowed_always' : 'allowed_once' : outcome === 'denied' ? 'denied' : 'no_answer';
  // The open action questions of the browser (a download question counts too).
  function openCount() {
    let n = 0;
    for (const t of tabs.values()) if (t.approval) n++;
    return n;
  }
  // One question per tab and at most LIMITS.approvals in a browser. `meta` is the held command; it is null for a download, which holds none.
  // q: { risk, method, action, target, site, url, can_always, ring, step? } -> { approval: the public question, done: Promise<{ outcome,
  // scope, reason }> } (`done` never rejects). Only the public fields go into events; the command, the timer, the step and the ring stay here.
  function openApproval(id, meta, q) {
    const t = runtime(id);
    if (t.approval) fail('WAITING_FOR_USER', 'A question to the person is open for this tab; nothing else runs there until they answer');
    if (openCount() >= LIMITS.approvals) fail('WAITING_FOR_USER', 'Too many questions to the person are open in this browser');
    // The commands waiting behind this one would time out long before the person answers: they are refused here, at once.
    const busy = new Error('WAITING_FOR_USER: A question to the person is open for this tab; nothing else runs there until they answer');
    for (const w of t.waiting.splice(0)) {
      endStep(w.meta, 'refused');
      w.reject(busy);
    }
    const kind = String(q?.risk || '').split(':')[0];
    const canAlways = q?.can_always === true && !NEVER_ALWAYS.includes(kind);
    const at = now();
    const question = {
      id: randomId(),
      kind: 'action',
      cmd_id: meta?.cmd_id || null,
      tab_id: id,
      session_key: meta?.session?.key || q?.session_key || null,
      risk: q?.risk ?? null,
      method: q?.method ?? null,
      action: q?.action ?? null,
      target: q?.target ?? null,
      site: siteBrief(q?.site),
      url: q?.url ?? null,
      created_at: at,
      expires_at: at + LIMITS.approvalMs,
      can_always: canAlways,
      answers: canAlways ? ['deny', 'allow_once', 'allow_always'] : ['deny', 'allow_once']
    };
    // The step a decision names is copied: the command's step (renamed after the action at times) or the download's own.
    const step = meta?.step ? {
      key: meta.step.key,
      args: { ...(meta.step.args || {}) }
    } : q?.step || null;
    let resolve = null;
    const done = new Promise(r => {
      resolve = r;
    });
    t.approval = {
      question,
      meta: meta || null,
      step,
      ring: q?.ring || null,
      timer: null,
      resolve
    };
    meta?.hold?.();
    if (meta?.step && meta.step.state === 'running') meta.step.state = 'waiting';
    events.emit('approval.requested', { ...question });
    if (question.cmd_id) events.emit('cmd.held', {
      id: question.cmd_id,
      approval_id: question.id,
      expires_at: question.expires_at,
      brief: {
        verb: question.action?.verb ?? null,
        name: question.action?.name ?? null,
        n: question.action?.n ?? null,
        http_method: question.action?.http_method ?? null,
        site: question.site?.label ?? null
      }
    });
    t.approval.timer = setTimer(() => closeApproval(id, 'expired', null, null, 'timer'), LIMITS.approvalMs);
    refresh(id);
    return {
      approval: question,
      done
    };
  }
  // Closes the tab's question, whichever way (`id` is the tab id). In this order: the timer, the command, the events, the decision, and the
  // caller's promise; the panel is refreshed last.
  function closeApproval(id, outcome, reason = null, scope = null, by = 'system') {
    const t = tabs.get(id),
      a = t?.approval;
    if (!a) return null;
    const q = a.question;
    clearTimer(a.timer);
    t.approval = null;
    if (outcome === 'allowed') {
      a.meta?.unhold?.();
      if (a.meta?.step?.state === 'waiting') a.meta.step.state = 'running';
      if (String(q.risk || '').split(':')[0] === 'download') t.downloadOk = now();
      if (scope === 'always') addLocalRule(q.session_key, q.site?.key, q.risk);
    }
    events.emit('approval.resolved', {
      id: q.id,
      outcome,
      scope,
      by,
      reason,
      resolved_at: now()
    });
    if (outcome === 'allowed' && q.cmd_id) events.emit('cmd.resumed', {
      id: q.cmd_id
    });
    // A cancelled question (Stop, the tab gone, the page changed, the socket closed) is not a decision of the person.
    if (outcome !== 'cancelled') addDecision({
      at: now(),
      tab_id: id,
      session_key: q.session_key,
      text: decisionText(a.step),
      result: decisionResult(outcome, scope),
      verb: q.action?.verb ?? null,
      name: q.action?.name ?? null
    });
    a.resolve({ outcome, scope, reason });
    refresh(id);
    return { ...q };
  }
  // The person's answer (panel, page or pill): the first one wins; a later one finds no open question and does nothing.
  function answerApproval(approvalId, answer, by = 'panel') {
    let tabId = null,
      a = null;
    for (const [id, t] of tabs) if (t.approval?.question.id === approvalId) {
      tabId = id;
      a = t.approval;
      break;
    }
    if (tabId === null) return {
      won: false,
      outcome: null,
      scope: null
    };
    if (!a.question.answers.includes(answer)) fail('BAD_PARAMS', 'This question cannot be answered with that');
    if (answer === 'deny') {
      closeApproval(tabId, 'denied', null, null, by);
      return {
        won: true,
        outcome: 'denied',
        scope: null
      };
    }
    const scope = answer === 'allow_once' ? 'once' : 'always';
    closeApproval(tabId, 'allowed', null, scope, by);
    return {
      won: true,
      outcome: 'allowed',
      scope
    };
  }
  // The tab's main frame committed a new document: the question about the old one is cancelled; a download question is not about the
  // document the command acts on and stays.
  function pageChanged(id) {
    if (tabs.get(id)?.approval?.question.cmd_id) closeApproval(id, 'cancelled', 'page_changed');
  }
  function approvalOf(id) {
    const a = tabs.get(id)?.approval;
    return a ? {
      ...a.question,
      ring: a.ring
    } : null;
  }
  // Whose question this id is: an action question or the crossing, or null.
  function findApproval(approvalId) {
    for (const [id, t] of tabs) {
      if (t.approval?.question.id === approvalId) return {
        tab_id: id,
        kind: 'action'
      };
      if (t.crossing?.id === approvalId) return {
        tab_id: id,
        kind: 'site'
      };
    }
    return null;
  }
  function cancelAll(reason) {
    for (const id of [...tabs.keys()]) if (tabs.get(id)?.approval) closeApproval(id, 'cancelled', reason);
  }
  // A new server ("The gate: questions, rules, modes" in docs/design/browser-permissions.md): the `site` questions are sent again under their own ids; the server treats a known id as an update.
  function announce() {
    if (!conn.approval) return;
    for (const [id, t] of tabs) {
      const h = handovers.get(id);
      if (t.crossing && h?.session) events.emit('approval.requested', crossingEvent(id, t.crossing, h));
    }
  }
  // A download that a command started ("A download (`askDownload(info)`)" in docs/design/browser-permissions.md): 'allowed' at once when nothing needs asking; else a question without a held command.
  // info: { tab_id, session_key, filename, bytes, url, site_url } -> Promise<'allowed' | 'denied' | 'expired' | 'cancelled'>.
  function askDownload(info) {
    info = info && typeof info === 'object' ? info : {};
    if (!conn.on || !conn.approval) return Promise.resolve('allowed');
    if (typeof info.session_key !== 'string') return Promise.resolve('allowed');
    // The site of the question and of the rule is the page the download belongs to (the tab's address), not the file's own address.
    const site = siteOf(typeof info.site_url === 'string' && info.site_url ? info.site_url : info.url);
    if (!site) return Promise.resolve('allowed');
    const id = info.tab_id;
    if (now() - runtime(id).downloadOk < LIMITS.downloadOkMs) return Promise.resolve('allowed');
    if (!asks(id, { key: info.session_key }, { kind: 'download', can_always: true }, {
      handed: handovers.has(id) || info.handed === true,
      siteKey: site.key
    })) return Promise.resolve('allowed');
    let handle;
    try {
      handle = openApproval(id, null, {
        session_key: info.session_key,
        risk: 'download',
        method: 'download',
        action: {
          verb: 'download',
          name: text(info.filename, 80),
          n: null,
          http_method: null,
          why: 'download'
        },
        target: {
          tag: null,
          role: null,
          name: text(info.filename, 80),
          context: null,
          place: null,
          href: null,
          files: [{
            name: text(info.filename, 80),
            bytes: Number.isFinite(info.bytes) ? info.bytes : null
          }],
          dir: null,
          request: null,
          script: null,
          dialog: null
        },
        site: siteBrief(site),
        url: '',
        can_always: true,
        ring: null,
        step: {
          key: 'download',
          args: { name: text(info.filename, 40) }
        }
      });
    } catch {
      // A question already open on the tab (or too many in the browser): the download is not allowed to start.
      return Promise.resolve('denied');
    }
    return handle.done.then(r => r.outcome);
  }

  // ---- Stop, Resume ----------------------------------------------------------------------------------------------------------------------
  function isStopped(id, key) {
    const set = stops.get(id);
    return !!set && (set.has('*') || set.has(key));
  }
  const stoppedTab = id => stops.has(id);
  // Stop on one tab: the running commands end at once, the waiting ones are refused, later ones are refused until Resume. Returns the counts.
  function stop(id, by = 'panel') {
    // The question goes first: the command it holds is then one of the running commands below and is aborted as they are.
    closeApproval(id, 'cancelled', 'stopped', null, by);
    const t = runtime(id),
      keys = new Set(stops.get(id) || []);
    for (const m of t.running) keys.add(keyOf(m));
    for (const w of t.waiting) keys.add(keyOf(w.meta));
    const bound = boundSession(id);
    if (bound) keys.add(bound.key);
    // A tab no session owns (a legacy handover): any session.
    if (!bound) keys.add('*');
    stops.set(id, keys);
    let cancelled = 0,
      refused = 0;
    const queued = new Set(t.waiting.map(w => w.meta));
    for (const m of [...t.running]) {
      if (queued.has(m) || !keys.has('*') && !keys.has(keyOf(m))) continue;
      if (m.abort && !m.cancelled) {
        m.abort(stoppedError());
        cancelled++;
        endStep(m, 'cancelled');
      }
    }
    for (const w of t.waiting.splice(0)) {
      if (!keys.has('*') && !keys.has(keyOf(w.meta))) {
        t.waiting.push(w);
        continue;
      }
      refused++;
      endStep(w.meta, 'refused');
      w.meta.abort?.(stoppedError());
      w.reject(stoppedError());
    }
    stopInfo.set(id, {
      at: now(),
      cancelled,
      refused
    });
    refresh(id, {
      by,
      cancelled,
      refused
    });
    return {
      cancelled,
      refused
    };
  }
  function resume(id) {
    const had = stops.delete(id);
    stopInfo.delete(id);
    if (had) refresh(id, {
      by: 'panel'
    });
    return had;
  }

  // ---- The commands: arm, register, queue, steps ----------------------------------------------------------------------------------------
  // Gives a command what Stop needs: `cancel` (a promise that rejects when it is stopped, which the race of the caller waits on), `check()`
  // (called before every page script, debugger call and polling turn of the command) and `abort(error)`.
  function armMeta(meta) {
    if (meta.abort) return meta;
    meta.session = cleanSession(meta.session);
    meta.cancelled = null;
    meta.cancel = new Promise((_, reject) => {
      meta.abort = error => {
        meta.cancelled ||= error;
        reject(error);
      };
    });
    meta.cancel.catch(() => {});
    meta.check = () => {
      if (meta.cancelled) throw meta.cancelled;
    };
    return meta;
  }
  // The command uses tab `id` from now on (after the checks passed). Throws when the session is stopped there.
  function attach(meta, id) {
    if (isStopped(id, keyOf(meta))) throw stoppedError();
    runtime(id).running.add(meta);
    meta.gateTab = id;
  }
  // Acting commands of a tab run one at a time, in arrival order. Resolves when it is this command's turn.
  function enter(meta, id) {
    const t = runtime(id);
    if (!t.slot) {
      t.slot = meta;
      return Promise.resolve();
    }
    if (t.waiting.length >= LIMITS.queue) fail('TIMEOUT', 'Too many commands are waiting on this tab');
    return new Promise((resolve, reject) => {
      t.waiting.push({
        meta,
        resolve,
        reject
      });
      refresh(id);
      onChange();
    });
  }
  // The command ended (any way): the next one in the queue starts.
  function leave(meta) {
    const id = meta.gateTab;
    if (!Number.isInteger(id)) return;
    const t = tabs.get(id);
    if (!t) return;
    t.running.delete(meta);
    const at = t.waiting.findIndex(w => w.meta === meta);
    if (at >= 0) t.waiting.splice(at, 1);
    if (t.slot === meta) {
      t.slot = null;
      const next = t.waiting.shift();
      if (next) {
        t.slot = next.meta;
        next.resolve();
      }
    }
    meta.gateTab = null;
  }
  // A command that gave up while waiting in the queue (its timeout): it leaves the queue and never runs.
  function dropQueued(meta, error) {
    const t = tabs.get(meta.gateTab);
    const at = t ? t.waiting.findIndex(w => w.meta === meta) : -1;
    if (at < 0) return false;
    const [w] = t.waiting.splice(at, 1);
    endStep(meta, 'refused');
    w.reject(error);
    return true;
  }
  const queuedIn = id => tabs.get(id)?.waiting.length || 0;
  const slotBusy = id => !!tabs.get(id)?.slot;
  const runningOf = id => [...(tabs.get(id)?.running || [])];
  // The session a tab belongs to: its handover's, the one that opened it, or the one running a command there.
  const sessionOf = id => boundSession(id) || runningOf(id).map(m => m.session).find(Boolean) || null;

  function begin(meta, id, method, p, waiting) {
    const t = runtime(id),
      step = stepOf(method, p || {}, {});
    const s = {
      seq: ++t.seq,
      at: now(),
      key: step.key,
      args: step.args || {},
      text: stepText(step),
      state: waiting ? 'waiting' : 'running'
    };
    meta.step = s;
    meta.stepTab = id;
    meta.stepMethod = method;
    meta.stepParams = p;
    t.steps.unshift(s);
    if (t.steps.length > LIMITS.steps) t.steps.length = LIMITS.steps;
    refresh(id);
    return s;
  }
  function startStep(meta) {
    if (meta.step && meta.step.state === 'waiting') {
      meta.step.state = 'running';
      refresh(meta.gateTab);
    }
  }
  // The name of what was clicked is known only afterwards. The worker names the step before the site check that follows an acting
  // command, so that a question about a page the click led to says which click it was.
  function nameStep(meta, result) {
    const s = meta.step;
    if (!s || !result?.clicked?.name) return;
    const named = stepOf(meta.stepMethod, meta.stepParams || {}, {
      name: result.clicked.name
    });
    s.key = named.key;
    s.args = named.args || {};
    s.text = stepText(named);
  }
  function endStep(meta, state, result) {
    const s = meta.step;
    if (!s || !['running', 'waiting'].includes(s.state)) return;
    s.state = state;
    const id = meta.gateTab ?? meta.stepTab;
    if (state === 'done') nameStep(meta, result);
    const t = Number.isInteger(id) ? tabs.get(id) : null;
    if (t) {
      t.lastEnd = now();
      clearTimer(t.timer);
      t.timer = setTimer(() => refresh(id), LIMITS.idleMs + 50);
      refresh(id);
    }
  }
  
  // ---- The tab's state ---------------------------------------------------------------------------------------------------------------------
  function stateOf(id) {
    const t = tabs.get(id);
    if (stops.has(id)) return 'stopped';
    if (t?.crossing) return 'paused';
    if (t?.approval) return 'waiting';
    if (t && (t.running.size || t.waiting.length || t.lastEnd && now() - t.lastEnd < LIMITS.idleMs)) return 'working';
    return 'idle';
  }
  // The state may have changed: tell who needs to know (the bridge only on a change of the state itself, never per step).
  function refresh(id, extra = {}) {
    if (!Number.isInteger(id)) return;
    const t = runtime(id),
      state = stateOf(id);
    const changed = state !== t.lastState;
    t.lastState = state;
    if (changed || extra.by) {
      const session = boundSession(id) || [...t.running].map(m => m.session).find(Boolean) || null;
      events.emit('tab.state', {
        tab_id: id,
        session_key: session?.key || null,
        state,
        ...(extra.by ? {
          by: extra.by
        } : {}),
        ...(Number.isInteger(extra.cancelled) ? {
          cancelled: extra.cancelled
        } : {}),
        ...(Number.isInteger(extra.refused) ? {
          refused: extra.refused
        } : {})
      });
    }
    onState(id, state, {
      changed
    });
    onChange();
  }
  // What the panel draws for one tab.
  function view(id) {
    const t = tabs.get(id),
      h = handovers.get(id),
      state = stateOf(id),
      steps = (t?.steps || []).slice(0, LIMITS.stepsPanel).map(s => ({
        seq: s.seq,
        at: s.at,
        text: s.text,
        key: s.key,
        state: s.state
      }));
    const current = (t?.steps || []).find(s => s.state === 'running') || t?.steps[0] || null;
    return {
      session: h?.session || owners.get(id) || null,
      handover: h?.session ? {
        sites: h.sites.map(s => ({ ...s })),
        mode: h.mode,
        since: h.since
      } : null,
      state,
      idle_since: state === 'idle' ? t?.lastEnd ? t.lastEnd + LIMITS.idleMs : h?.since || null : null,
      step_no: t?.seq || 0,
      queued: t?.waiting.length || 0,
      current: current ? {
        seq: current.seq,
        at: current.at,
        text: current.text,
        key: current.key,
        state: current.state
      } : null,
      steps,
      stop: stopInfo.get(id) ? { ...stopInfo.get(id) } : null,
      crossing: t?.crossing ? {
        ...t.crossing
      } : null,
      approval: t?.approval ? {
        ...t.approval.question,
        ring: t.approval.ring
      } : null,
      decisions: decisions.filter(d => d.tab_id === id).map(d => ({
        at: d.at,
        text: d.text,
        result: d.result,
        verb: d.verb,
        name: d.name
      }))
    };
  }
  const tabIds = () => [...new Set([...handovers.keys(), ...owners.keys(), ...tabs.keys(), ...stops.keys()])];

  // ---- Moving, closing, saving -------------------------------------------------------------------------------------------------------------
  // A tab id was replaced: everything the old id carried moves to the new one.
  function move(from, to) {
    if (![handovers, stops, stopInfo, owners, tabs].some(map => map.has(from))) return;
    for (const map of [handovers, stops, stopInfo, owners, tabs]) if (map.has(from)) {
      map.set(to, map.get(from));
      map.delete(from);
    }
    const t = tabs.get(to);
    if (t) {
      for (const m of [...t.running, ...t.waiting.map(w => w.meta)]) if (m.gateTab === from) m.gateTab = to;
      // A replaced tab is a new document: a page that was allowed once is not the same page any more.
      if (t.allowOnce) t.allowOnce = null;
      // A replaced tab is a new document for a held command too; a download question is not about that document and moves with the tab.
      if (t.approval) {
        if (t.approval.question.cmd_id) closeApproval(to, 'cancelled', 'page_changed');
        else t.approval.question.tab_id = to;
      }
    }
    for (const d of decisions) if (d.tab_id === from) d.tab_id = to;
    refresh(to);
  }
  // What a closed tab leaves for a late onReplaced.
  function snapshotTab(id) {
    const h = handovers.get(id);
    return h || owners.has(id) ? {
      handover: h ? JSON.parse(JSON.stringify(h)) : null,
      owner: owners.get(id) || null,
      stops: stops.has(id) ? [...stops.get(id)] : null
    } : null;
  }
  function restoreTab(id, snap) {
    if (!snap) return;
    if (snap.handover) handovers.set(id, snap.handover);
    if (snap.owner) owners.set(id, snap.owner);
    if (snap.stops) stops.set(id, new Set(snap.stops));
    refresh(id);
  }
  // The tab closed or was taken back: its commands fail, its state goes.
  function forget(id, error = null) {
    const t = tabs.get(id);
    if (t) {
      closeCrossing(id, 'cancelled', error ? 'tab_closed' : 'taken_back');
      // The tab's runtime goes below: the question is closed while its timer and its command can still be reached.
      closeApproval(id, 'cancelled', error ? 'tab_closed' : 'taken_back');
      clearTimer(t.timer);
      for (const w of t.waiting.splice(0)) {
        endStep(w.meta, 'refused');
        w.reject(error || new Error('TAB_NOT_ALLOWED: The person took this tab back'));
      }
      onMute(id, false);
    }
    for (const map of [handovers, stops, stopInfo, owners, tabs]) map.delete(id);
    onState(id, 'idle', {
      changed: true,
      gone: true
    });
    onChange();
  }
  function snapshot() {
    const activity = [...tabs].filter(([, t]) => t.steps.length).slice(-LIMITS.activityTabs).map(([id, t]) => [id, t.steps.slice(0, LIMITS.stepsPersisted).map(s => ({ ...s,
      state: ['running', 'waiting'].includes(s.state) ? 'cancelled' : s.state
    }))]);
    return {
      handovers: [...handovers].map(([id, h]) => [id, h]),
      stops: [...stops].map(([id, set]) => [id, [...set]]),
      owners: [...owners].slice(-LIMITS.owners),
      activity,
      decisions: decisions.map(d => ({ ...d }))
    };
  }
  function restore(...sources) {
    const restored = new Map();
    for (const s of sources) {
      if (!s) continue;
      for (const [id, h] of s.handovers || []) if (Number.isInteger(id) && h && Array.isArray(h.sites)) handovers.set(id, {
        session: cleanSession(h.session),
        sites: h.sites.slice(0, LIMITS.sites).filter(x => x && typeof x.key === 'string'),
        mode: h.mode === 'free' ? 'free' : 'ask',
        since: Number.isFinite(h.since) ? h.since : now(),
        last_allowed_url: typeof h.last_allowed_url === 'string' ? h.last_allowed_url : ''
      });
      for (const [id, keys] of s.stops || []) if (Number.isInteger(id) && Array.isArray(keys)) stops.set(id, new Set(keys.filter(k => typeof k === 'string')));
      for (const [id, o] of s.owners || []) if (Number.isInteger(id) && cleanSession(o)) owners.set(id, cleanSession(o));
      for (const [id, steps] of s.activity || []) if (Number.isInteger(id) && Array.isArray(steps)) {
        const t = runtime(id);
        t.steps = steps.slice(0, LIMITS.stepsPersisted);
        t.seq = Math.max(0, ...t.steps.map(x => x.seq || 0));
      }
      // The decisions of both places (the session storage and reload_state) are one list: newest first, the same one once.
      for (const d of Array.isArray(s.decisions) ? s.decisions : []) {
        if (!d || typeof d !== 'object' || !Number.isFinite(d.at) || typeof d.text !== 'string' || !DECISION_RESULTS.includes(d.result)) continue;
        const item = {
          at: d.at,
          tab_id: Number.isInteger(d.tab_id) ? d.tab_id : null,
          session_key: typeof d.session_key === 'string' ? d.session_key : null,
          text: d.text,
          result: d.result,
          verb: typeof d.verb === 'string' ? d.verb : null,
          name: typeof d.name === 'string' ? d.name : null
        };
        restored.set(`${item.at}|${item.tab_id}|${item.text}|${item.result}`, item);
      }
    }
    decisions.splice(0, decisions.length, ...[...restored.values()].sort((a, b) => b.at - a.at).slice(0, LIMITS.decisions));
  }
  const idsOf = () => ({
    handovers: [...handovers.keys()],
    stops: [...stops.keys()],
    owners: [...owners.keys()]
  });
  return {
    conn,
    configure,
    handOver,
    handoverOf,
    boundSession,
    setOwner,
    ownerOf,
    inherit,
    foreign,
    setMode,
    freeHandovers,
    asks,
    covers,
    noteRules,
    dropLocalRules,
    preflight,
    settle,
    siteDenied,
    answerCrossing,
    closeCrossing,
    committed,
    crossingOf,
    mutes,
    guardOf,
    openApproval,
    closeApproval,
    answerApproval,
    pageChanged,
    approvalOf,
    findApproval,
    openCount,
    cancelAll,
    announce,
    askDownload,
    isStopped,
    stoppedTab,
    stop,
    resume,
    armMeta,
    attach,
    enter,
    leave,
    dropQueued,
    queuedIn,
    slotBusy,
    runningOf,
    sessionOf,
    begin,
    startStep,
    endStep,
    nameStep,
    stateOf,
    refresh,
    view,
    tabIds,
    move,
    snapshotTab,
    restoreTab,
    forget,
    snapshot,
    restore,
    idsOf,
    runtime
  };
}
