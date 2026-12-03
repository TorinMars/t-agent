// The waits of held browser commands ("Wire: approvals" in docs/design/browser-permissions.md): when a risky action waits for the person, the relay
// answers POST /cmd with 202 and a wait, and GET /cmd/:wait_id reads the result later. A wait is kept after it settles so a late poll still gets the
// answer. Nothing is cancelled when the client goes away: the person may still allow the action, and it then runs. Memory only, Node built-ins only.
const crypto = require('node:crypto');

function createBrowserWaits({ now = Date.now, keepMs = 60_000, max = 100, randomBytes = crypto.randomBytes } = {}) {
  const waits = new Map(); // wait id -> wait
  const watchers = new WeakMap(); // wait -> Set of the resolvers of settled()
  // Settled waits older than keepMs go, on every add and get.
  function prune() {
    const at = now();
    for (const [id, wait] of waits) if (wait.done && at - wait.settledAt >= keepMs) waits.delete(id);
  }
  function notify(wait) {
    const set = watchers.get(wait);
    if (!set) return;
    for (const resolve of [...set]) resolve(true);
    set.clear();
  }
  function finish(wait, ok, value) {
    wait.done = true;
    wait.ok = ok;
    if (ok) wait.result = value;
    else wait.error = value;
    wait.settledAt = now();
    notify(wait);
  }
  // A wait for the command behind `promise`, owned by `${task_id}|${terminal_id}`. Null when `max` waits are unsettled.
  function add(owner, promise, held = null) {
    prune();
    if (waits.size >= max) {
      // The oldest settled wait makes room; with none the caller leaves its request open instead.
      let oldest = null;
      for (const wait of waits.values()) if (wait.done && (!oldest || wait.settledAt < oldest.settledAt)) oldest = wait;
      if (!oldest) return null;
      waits.delete(oldest.id);
    }
    let id;
    do { id = `w_${randomBytes(8).toString('hex')}`; } while (waits.has(id));
    const wait = { id, owner, held: held || null, done: false, ok: false, result: undefined, error: undefined, settledAt: null };
    waits.set(id, wait);
    // The result is kept even when nobody polls.
    Promise.resolve(promise).then(result => { if (!wait.done) finish(wait, true, result); }, error => { if (!wait.done) finish(wait, false, error); });
    return wait;
  }
  // The wait of this id for this owner; null for another owner, an unknown id, or one dropped after keepMs.
  function get(id, owner) {
    prune();
    const wait = waits.get(id);
    return wait && wait.owner === owner ? wait : null;
  }
  function setHeld(wait, held) {
    if (wait) wait.held = held || null;
  }
  // What a 202 answer says: the approval as the page shows it, or null once the person answered and the command runs.
  function pendingOf(wait) {
    const held = wait.held;
    const brief = held && held.brief ? held.brief : {};
    return {
      wait_id: wait.id,
      approval: held ? {
        id: held.approval_id, verb: brief.verb, name: brief.name, n: brief.n, http_method: brief.http_method, site: brief.site,
        expires_at: held.expires_at, seconds_left: Math.max(0, Math.ceil((held.expires_at - now()) / 1000)),
      } : null,
    };
  }
  // Resolves true as soon as the wait settles, false after ms.
  function settled(wait, ms) {
    if (!wait) return Promise.resolve(false);
    if (wait.done) return Promise.resolve(true);
    return new Promise(resolve => {
      let timer = null;
      const done = value => {
        if (timer) clearTimeout(timer);
        const set = watchers.get(wait);
        if (set) set.delete(done);
        resolve(value);
      };
      const set = watchers.get(wait) || new Set();
      watchers.set(wait, set);
      set.add(done);
      timer = setTimeout(() => done(false), Math.max(0, Math.floor(Number(ms) || 0)));
    });
  }
  return { add, get, setHeld, pendingOf, settled, size: () => waits.size };
}

module.exports = { createBrowserWaits };
