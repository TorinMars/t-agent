'use strict';
// The speech protocol is written three times (the page, the Android keyboard, the Mac input method). test-support/speech-protocol.json holds recorded
// exchanges that all three replay ("Voice input" in docs/design/input.md); this is the page's replay (public/js/voice-input.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRecognizer } = require('../public/js/voice-input');
const { cases } = require('../test-support/speech-protocol.json');

const pause = () => new Promise(resolve => setTimeout(resolve, 30));

function replay(item) {
  let socket;
  let sent = [];
  let events = [];
  class FakeSocket {
    constructor(url) { this.url = url; socket = this; }
    send(data) { sent.push(typeof data === 'string' ? { json: JSON.parse(data) } : { bytes: data.byteLength }); }
    close() {}
  }
  const recognizer = createRecognizer({
    ...item.config, WebSocketImpl: FakeSocket,
    callbacks: {
      onReady: () => events.push({ event: 'ready' }),
      onResult: result => events.push({ event: 'result', text: result.text, id: result.sentenceId, final: result.final }),
      onDone: () => events.push({ event: 'done' }),
      onError: message => events.push({ event: 'error', message }),
    },
  });
  return {
    socket: () => socket, recognizer,
    take() { const out = { sent, events }; sent = []; events = []; return out; },
  };
}

for (const item of cases) {
  test(`speech protocol: ${item.name}`, async () => {
    const run = replay(item);
    assert.equal(run.socket().url, item.url);
    for (const [index, step] of item.steps.entries()) {
      if (step.open) run.socket().onopen();
      else if (step.server) run.socket().onmessage({ data: JSON.stringify(step.server) });
      else if (step.audio) run.recognizer.sendAudio(new ArrayBuffer(step.audio));
      else if (step.finish) run.recognizer.finish();
      else if (step.socket === 'close') run.socket().onclose();
      else if (step.socket === 'error') run.socket().onerror();
      await pause(); // the Tencent pacing of what waited for the connection
      const { sent, events } = run.take();
      const withoutTask = sent.map(frame => (frame.json && frame.json.header ? { json: { ...frame.json, header: { ...frame.json.header, task_id: '*' } } } : frame));
      assert.deepEqual(withoutTask, step.sends, `step ${index}: what is sent`);
      assert.deepEqual(events, step.events.map(({ kind, ...rest }) => rest), `step ${index}: what is reported`);
    }
  });
}

test('the speech protocol cases cover both providers', () => {
  assert.ok(cases.some(item => item.config.provider === 'tencent'));
  assert.ok(cases.some(item => item.config.provider !== 'tencent'));
});
