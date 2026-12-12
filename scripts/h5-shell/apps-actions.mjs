// What the app menus do ("Built in step 5" in docs/design/apps-built-steps-1-5.md; AllApps.jsx, CommandBar.jsx): pin, unpin, turn on and turn off, each at once on the
// server (PUT /api/apps/<id>, the same calls as Manage apps) with a capsule that has Undo ("Deleting and undo" in docs/design/deleting-and-undo.md). The plans are the
// pure functions of all-apps-model.mjs. Requests and the capsule are handed in, so a Node test can run it with a made-up server (test/h5-apps-pin.test.js).
import { UNDO_MS } from './undoable-delete.mjs';
import { fullOrder, offText, pinOrder, pinText, placeOf, planPin, planUnpin, stepRequest, undoSteps, unpinText } from './all-apps-model.mjs';

// `api(method, url, body)`, `notify(text, kind, options)`, `translate(text)`, `describe(error)` (the person's text of an error), `wide()` (the layout now), `onData(answer)` (the
// page keeps the latest answer of GET /api/apps), `setLearn(on)` (Learn is one choice in two rows: the page follows it at once), `query` (the platform query of
// android-apps.mjs, added to every request so the answers keep listing the Android-only apps inside the Android app).
export function createAppActions({ query = '', api, notify, translate = text => text, describe = error => String((error && error.message) || error), wide = () => false, onData = () => {}, setLearn = () => {} }) {
  const titleIn = (data, id) => {
    const app = data && Array.isArray(data.apps) ? data.apps.find(item => item && item.id === id) : null;
    return app ? app.title : id;
  };
  const fail = error => notify(`${translate('Failed')}: ${describe(error)}`, 'error');
  const undoable = (text, undo) => notify(translate(text), 'info', { ms: UNDO_MS, action: { label: 'Undo', run: () => { void undo(); } } });

  // The steps one after the other; the last answer is the page's new data (null for no step).
  async function run(steps) {
    let answer = null;
    for (const step of steps) {
      const { path, body } = stepRequest(step, query);
      answer = await api('PUT', path, body);
    }
    return answer;
  }
  // Puts the pin list back as it was `before`, reading the list as it is now (the Undo of a pin or an unpin, also from a capsule whose page is gone).
  async function restore(before) {
    try {
      const fresh = await api('GET', `/api/apps${query}`);
      const answer = await run(undoSteps(pinOrder(fresh), before));
      onData(answer || fresh);
    } catch (error) { notify(`${translate('Could not undo')}: ${describe(error)}`, 'error'); }
  }

  // Pins `app` (a row of `appRows`) for this layout. `data`: the last answer of GET /api/apps. A refusal that names the pins (409 APP_PINS_FULL: another device pinned
  // meanwhile) is planned again once with the pins it names. Returns the new answer, or null when nothing changed or it failed.
  async function pin(app, data) {
    const before = pinOrder(data);
    const attempt = async order => {
      const plan = planPin(order, app.id, wide());
      if (plan.already) return { plan, answer: null };
      return { plan, answer: await run(plan.steps) };
    };
    try {
      let result;
      let order = before;
      try { result = await attempt(order); } catch (error) {
        const named = fullOrder(error);
        if (!named) throw error;
        order = named;
        result = await attempt(order);
      }
      if (!result.answer) return null;
      onData(result.answer);
      const dropped = result.plan.dropped ? titleIn(data, result.plan.dropped) : null;
      undoable(pinText(app.title, placeOf(wide()), dropped), () => restore(order));
      return result.answer;
    } catch (error) {
      fail(error);
      return null;
    }
  }

  async function unpin(app, data) {
    const before = pinOrder(data);
    const plan = planUnpin(before, app.id);
    if (!plan.steps.length) return null;
    try {
      const answer = await run(plan.steps);
      onData(answer);
      undoable(unpinText(app.title), () => restore(before));
      return answer;
    } catch (error) {
      fail(error);
      return null;
    }
  }

  async function setOn(app, on) {
    const answer = await api('PUT', `/api/apps/${encodeURIComponent(app.id)}${query}`, { on });
    if (app.id === 'learn') setLearn(on);
    onData(answer);
    return answer;
  }
  async function turnOn(app) {
    try { return await setOn(app, true); } catch (error) { fail(error); return null; }
  }
  // Turning off keeps the app's data and its pin (it comes back with Undo, and when it is turned on again).
  async function turnOff(app) {
    try {
      const answer = await setOn(app, false);
      undoable(offText(app.title), async () => { try { await setOn(app, true); } catch (error) { notify(`${translate('Could not undo')}: ${describe(error)}`, 'error'); } });
      return answer;
    } catch (error) { fail(error); return null; }
  }

  return { pin, unpin, turnOn, turnOff, restore, run };
}
