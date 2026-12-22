'use strict';
// Loaded into the server that scripts/claude-chat-real-check.js starts (`node -r`), and only there: it tells the script what reaches the server (hooks,
// activity, the start of a Claude process), ends an idle process when asked, and, for `--fake`, puts the scripted stand-in in the place of the Agent SDK.
if (process.env.TA_CHAT_CHECK === '1' && process.send) {
  const tell = message => { try { process.send(message); } catch { /* the script is gone */ } };
  // After server.js has loaded its modules and before it answers a request.
  setImmediate(() => {
    const terminal = require('../routes/terminal');
    const report = terminal.reportHook;
    terminal.reportHook = (taskId, terminalId, token, event, body, options = {}) => {
      const status = report(taskId, terminalId, token, event, body, options);
      tell({ type: 'hook', terminal: terminalId, event, kind: options.kind || '', via: options.via || '', status });
      return status;
    };
    const prepare = terminal.chatAdapter.prepare;
    terminal.chatAdapter.prepare = (taskId, terminalId) => {
      const launch = prepare(taskId, terminalId);
      const executable = process.env.TA_CHAT_CHECK_BIN || launch.executable;
      tell({ type: 'start', terminal: terminalId, resume: launch.resume, executable: executable || '' });
      return { ...launch, executable };
    };
    // Only the SDK module is another one: the host, its adapter and its defaults are those of the server.
    if (process.env.TA_CHAT_CHECK_FAKE === '1') {
      const { createFakePerson } = require('../test-support/fake-claude-person');
      const person = createFakePerson();
      require('../test-support/fake-pty').installFakePty(); // a switch to the terminal starts no program
      require('../lib/claude-sdk').loadSdk = process.env.TA_CHAT_CHECK_FAKE_FAIL === '1' ? async () => { throw new TypeError('loadSdk is not a function'); } : person.loadSdk;
    }
    let watched = null;
    terminal.onActivityChanged(() => {
      if (watched) tell({ type: 'activity', state: terminal.activitySnapshot([watched.task])[watched.task]?.[watched.terminal] || 'idle' });
    });
    process.on('message', message => {
      if (!message) return;
      if (message.type === 'watch') watched = { task: message.task, terminal: message.terminal };
      if (message.type === 'recycle') tell({ type: 'recycled', ok: terminal.chats().recycle(message.task, message.terminal) });
    });
  });
}

// The check that started this server is gone (killed): end with it, so that nothing is left running.
if (process.send) process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
