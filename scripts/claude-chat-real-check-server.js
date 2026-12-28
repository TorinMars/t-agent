'use strict';
// Loaded into the server that scripts/claude-chat-real-check.js starts (`node -r`), and only there: it tells the script what reaches the server (hooks,
// activity, the start of a Claude process, which SDK serves it), ends an idle process when asked, and, for `--fake`, puts the scripted stand-in in the
// place of the Agent SDK.
//
// All of it is in place before the server can do anything: a server that starts again sends the messages that waited as soon as it listens, before any
// timer or immediate of this file would run. What concerns the SDK is done here, while the file is loaded; what concerns the server's modules is done
// when the server calls listen(), which is after it loaded them and before its listen callback.
if (process.env.TA_CHAT_CHECK === '1' && process.send) {
  const tell = message => { try { process.send(message); } catch { /* the script is gone */ } };
  const fake = process.env.TA_CHAT_CHECK_FAKE === '1';
  const claudeSdk = require('../lib/claude-sdk');
  let person = null; // the stand-in of --fake, asked for its record
  let shells = null; // the fake PTYs of --fake

  if (fake) {
    // Stand-in only: neither the real SDK nor a program named claude can be started, whatever part of the server asks. The login of a Claude Code can be
    // outside the temporary folders (the macOS Keychain), so temporary homes alone do not keep a test away from the person's account.
    const refuse = what => {
      tell({ type: 'sdk', entry: 'real' });
      throw new Error(`the fake check must not start ${what}`);
    };
    const nodeModule = require('node:module');
    if (typeof nodeModule.registerHooks !== 'function') throw new Error('the fake check needs a Node.js with module.registerHooks (22.15 or newer)');
    nodeModule.registerHooks({
      resolve(specifier, context, next) {
        if (/^@anthropic-ai[\\/]claude-(agent-sdk|code)/.test(specifier) || /[\\/]@anthropic-ai[\\/]claude-(agent-sdk|code)/.test(specifier)) refuse('the real Claude Agent SDK');
        return next(specifier, context);
      },
    });
    const childProcess = require('node:child_process');
    // Only the program the check named (its stand-in) may run, under either spelling of its path (the temporary folder of macOS is a link).
    const real = file => { try { return require('node:fs').realpathSync(file); } catch { return String(file); } };
    const stub = process.env.TA_CHAT_CHECK_BIN ? real(process.env.TA_CHAT_CHECK_BIN) : null;
    for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
      const start = childProcess[name];
      childProcess[name] = function (file, ...rest) {
        if (/(^|[\\/])claude(\.exe|\.cmd)?$/.test(String(file)) && real(file) !== stub) refuse('a claude program');
        return start.call(this, file, ...rest);
      };
    }
    const { createFakePerson } = require('../test-support/fake-claude-person');
    person = createFakePerson();
    shells = require('../test-support/fake-pty').installFakePty(); // a switch to the terminal, or a restored one, starts no program
    claudeSdk.loadSdk = async () => {
      if (process.env.TA_CHAT_CHECK_FAKE_FAIL === '1') throw new TypeError('loadSdk is not a function');
      tell({ type: 'sdk', entry: 'scripted' });
      return person.loadSdk();
    };
  } else {
    const load = claudeSdk.loadSdk;
    claudeSdk.loadSdk = () => { tell({ type: 'sdk', entry: 'real' }); return load(); };
  }

  let watched = null;
  const attach = () => {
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
    terminal.onActivityChanged(() => {
      if (watched) tell({ type: 'activity', state: terminal.activitySnapshot([watched.task])[watched.task]?.[watched.terminal] || 'idle' });
    });
    process.on('message', message => {
      if (!message) return;
      // What the stand-in was given (the end-to-end browser test asserts on it); never with a real Claude.
      if (message.type === 'record' && person) {
        tell({ type: 'record', queries: person.queries.map(query => ({ hookUrl: query.options.env.TA_HOOK_URL || '', hookToken: query.options.env.TA_HOOK_TOKEN || '', cwd: query.options.cwd, attentionUrl: query.options.env.TA_ATTENTION_URL || '', attentionToken: query.options.env.TA_ATTENTION_TOKEN || '', closed: query.closed, permissionMode: query.options.permissionMode, allowBypass: query.options.allowDangerouslySkipPermissions === true, calls: query.calls, answers: query.answers || [], received: query.received.map(item => item.message.content) })) });
      }
      // The fake shell of a terminal session (scripts/test-h5-view-switch-browser.cjs): what was typed into it; `foreground` names what holds it, and
      // `event` is a hook of the Claude in it.
      if (message.type === 'shell' && shells) {
        const pty = [...shells.made].reverse().find(item => !item.ended && String(item.env.TA_HOOK_URL || '').includes(message.terminal));
        if (pty && message.foreground) pty.process = message.foreground;
        if (pty && message.say) pty.say(message.say);
        const status = pty && message.event ? terminal.reportHook(message.task, message.terminal, pty.env.TA_HOOK_TOKEN, message.event, undefined, message.kind ? { kind: message.kind } : {}) : null;
        tell({ type: 'shell', found: Boolean(pty), typed: pty ? pty.typed : '', status });
      }
      if (message.type === 'watch') watched = { task: message.task, terminal: message.terminal };
      if (message.type === 'recycle') tell({ type: 'recycled', ok: terminal.chats().recycle(message.task, message.terminal) });
    });
  };
  const net = require('node:net');
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function (...args) {
    // The server's own listen is the first one after its modules are loaded.
    if (require.cache[require.resolve('../routes/terminal')]?.loaded) {
      net.Server.prototype.listen = listen;
      attach();
    }
    return listen.apply(this, args);
  };
}

// The check that started this server is gone (killed): end with it, so that nothing is left running.
if (process.send) process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
