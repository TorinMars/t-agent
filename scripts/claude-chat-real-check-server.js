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
    const withListener = settings => {
      const hooks = { ...(settings && settings.hooks) };
      for (const [event, groups] of Object.entries(require('../lib/listener-install').listenerEntries())) hooks[event] = [...(hooks[event] || []), ...groups];
      return { ...settings, hooks };
    };
    const prepare = terminal.chatAdapter.prepare;
    terminal.chatAdapter.prepare = (taskId, terminalId) => {
      const launch = prepare(taskId, terminalId);
      const executable = process.env.TA_CHAT_CHECK_BIN || launch.executable;
      tell({ type: 'start', terminal: terminalId, resume: launch.resume, executable: executable || '' });
      // A given Claude home without the listener gets its hooks for this run only, with the settings of the start; nothing is written into the home.
      return { ...launch, executable, ...(process.env.TA_CHAT_CHECK_LISTENER === '1' ? { settings: withListener(launch.settings) } : {}) };
    };
    // Only the SDK module is another one: the host, its adapter and its defaults are those of the server.
    let person = null;
    if (process.env.TA_CHAT_CHECK_FAKE === '1') {
      const { createFakePerson } = require('../test-support/fake-claude-person');
      person = createFakePerson();
      require('../test-support/fake-pty').installFakePty(); // a switch to the terminal starts no program
      require('../lib/claude-sdk').loadSdk = process.env.TA_CHAT_CHECK_FAKE_FAIL === '1' ? async () => { throw new TypeError('loadSdk is not a function'); } : person.loadSdk;
    }
    let watched = null;
    terminal.onActivityChanged(() => {
      if (watched) tell({ type: 'activity', state: terminal.activitySnapshot([watched.task])[watched.task]?.[watched.terminal] || 'idle' });
    });
    process.on('message', message => {
      if (!message) return;
      // What the stand-in was given (the end-to-end browser test asserts on it); never with a real Claude.
      if (message.type === 'record' && person) {
        tell({ type: 'record', queries: person.queries.map(query => ({ hookUrl: query.options.env.TA_HOOK_URL || '', hookToken: query.options.env.TA_HOOK_TOKEN || '', closed: query.closed, calls: query.calls, answers: query.answers || [], received: query.received.map(item => item.message.content) })) });
      }
      if (message.type === 'watch') watched = { task: message.task, terminal: message.terminal };
      if (message.type === 'recycle') tell({ type: 'recycled', ok: terminal.chats().recycle(message.task, message.terminal) });
    });
  });
}

// The check that started this server is gone (killed): end with it, so that nothing is left running.
if (process.send) process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
