'use strict';
// Item 2.3: input.drag, input.upload, input.fill, input.check, input.paste and `type --keys`, with the params, answers and error codes of the
// extension (extensions/chrome/actions.js). Trusted mouse and key events and the file input go through CDP; the rest is a page script.
// "Built: CDP methods (item 2.3)" in docs/design/browser-app-engine-connection.md.
const path = require('node:path');

const UPLOAD_MAX_FILES = 20;
const FILL_MAX_FIELDS = 100;
const PASTE_MAX = 1_048_576;
// A mouse move is answered only after the page drew a frame, which may be late: the event is on its way, so it is not waited for.
const MOVE_ACK_MS = 150;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const isTarget = t => Boolean(t) && typeof t === 'object' && !Array.isArray(t) && (typeof t.ref === 'string' || typeof t.selector === 'string' || typeof t.text === 'string' || (Number.isFinite(t.x) && Number.isFinite(t.y)));

// type --keys: one key press for each character (lib/browser-shared/keys.js `typingSteps`).
async function typeSteps(host, tabId, steps) {
  await host.show(tabId);
  for (const [method, params] of steps) await host.send(tabId, method, params);
}

// The handlers of the input methods. ctx: { host, resolve, guard, pageCall, fail } of bridge-commands.js.
function inputHandlers({ host, resolve, guard, pageCall, fail }) {
  async function tabFor(method, params, session) {
    const tab = resolve(params, session);
    await guard(method, params, tab, session);
    await host.show(tab.id);
    return tab;
  }
  const needTarget = params => { if (!isTarget(params.target)) fail('BAD_PARAMS', 'target is required'); };

  async function mouse(tabId, type, point, buttons) {
    const sent = host.send(tabId, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 }, type === 'mouseMoved' ? { timeout: MOVE_ACK_MS } : undefined);
    try { await sent; } catch (error) { if (type !== 'mouseMoved' || error.code !== 'TIMEOUT') throw error; }
  }

  return {
    'input.fill': async (params, session) => {
      if (!Array.isArray(params.fields) || !params.fields.length || params.fields.length > FILL_MAX_FIELDS) fail('BAD_PARAMS', `fields must be a list of 1 to ${FILL_MAX_FIELDS} { target, value }`);
      for (const field of params.fields) {
        if (!field || typeof field !== 'object' || !isTarget(field.target)) fail('BAD_PARAMS', 'Each field needs a target');
        const value = field.value;
        if (!(['string', 'boolean', 'number'].includes(typeof value) || (Array.isArray(value) && value.every(item => typeof item === 'string')))) fail('BAD_PARAMS', 'A field value is a string, true / false, or a list of strings (a multiple select)');
      }
      const tab = await tabFor('input.fill', params, session);
      return pageCall(tab, 'fill', { fields: params.fields.map((field, i) => ({ target: field.target, value: field.value, label: typeof field.label === 'string' ? field.label.slice(0, 200) : `field ${i + 1}` })) });
    },
    'input.check': async (params, session) => {
      needTarget(params);
      if (params.checked !== undefined && typeof params.checked !== 'boolean') fail('BAD_PARAMS', 'checked must be true or false');
      const tab = await tabFor('input.check', params, session);
      return pageCall(tab, 'check', { target: params.target, checked: params.checked !== false });
    },
    'input.paste': async (params, session) => {
      const { text, html } = params;
      if ((text !== undefined && typeof text !== 'string') || (html !== undefined && typeof html !== 'string')) fail('BAD_PARAMS', 'text and html must be strings');
      if (text === undefined && html === undefined) fail('BAD_PARAMS', 'text or html is required');
      if (String(text ?? '').length + String(html ?? '').length > PASTE_MAX) fail('BAD_PARAMS', 'The paste is larger than 1 MiB');
      const tab = await tabFor('input.paste', params, session);
      return pageCall(tab, 'paste', { target: params.target, text, html });
    },
    'input.drag': async (params, session) => {
      needTarget(params);
      if (!isTarget(params.to)) fail('BAD_PARAMS', 'to is required (a target, or x and y)');
      if (params.steps !== undefined && (!Number.isInteger(params.steps) || params.steps < 1 || params.steps > 100)) fail('BAD_PARAMS', 'steps must be 1 to 100');
      if (params.mode !== undefined && !['auto', 'mouse', 'html5'].includes(params.mode)) fail('BAD_PARAMS', 'mode must be auto, mouse or html5');
      const tab = await tabFor('input.drag', params, session);
      const points = await pageCall(tab, 'dragpoints', { target: params.target, to: params.to });
      const answer = { dragged: { from: points.source, to: points.target || { x: Math.round(points.to.x), y: Math.round(points.to.y) } } };
      if (params.mode === 'html5' || ((params.mode || 'auto') === 'auto' && points.html5)) return { ...answer, how: 'html5', ...await pageCall(tab, 'draghtml', { from: points.from, to: points.to }) };
      const steps = params.steps ?? 10;
      const { from, to } = points;
      await mouse(tab.id, 'mouseMoved', from, 0);
      await mouse(tab.id, 'mousePressed', from, 1);
      for (let i = 1; i <= steps; i += 1) {
        await mouse(tab.id, 'mouseMoved', { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }, 1);
        await wait(16);
      }
      await mouse(tab.id, 'mouseReleased', to, 0);
      return { ...answer, how: 'mouse' };
    },
    'input.upload': async (params, session) => {
      needTarget(params);
      // The engine took only the files named on tcli's command line and refused credentials (services/browser-upload.js).
      const { files } = params;
      if (!Array.isArray(files) || !files.length || files.length > UPLOAD_MAX_FILES) fail('BAD_PARAMS', `files must be a list of 1 to ${UPLOAD_MAX_FILES} paths`);
      if (files.some(file => typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\u0000') || file.length > 4096)) fail('BAD_PARAMS', 'files must be absolute paths');
      const tab = await tabFor('input.upload', params, session);
      const marker = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const marked = await pageCall(tab, 'uploadmark', { target: params.target, marker, count: files.length });
      try {
        const found = await host.send(tab.id, 'Runtime.evaluate', { expression: `document.querySelector('[data-tagent-upload="${marker}"]')`, returnByValue: false });
        if (!found || !found.result || !found.result.objectId) fail('ELEMENT_NOT_FOUND', 'The file input left the page');
        await host.send(tab.id, 'DOM.setFileInputFiles', { objectId: found.result.objectId, files });
      } finally {
        await pageCall(tab, 'uploadunmark', { marker }).catch(() => {});
      }
      return { uploaded: marked, files: files.map(file => path.basename(file)) };
    },
  };
}

module.exports = { inputHandlers, typeSteps, UPLOAD_MAX_FILES, FILL_MAX_FIELDS };
