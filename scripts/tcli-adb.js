'use strict';
// `tcli adb ...`: use adb on the user's Android phone from this computer over the internet ("tcli adb" in docs/design/android-remote-adb.md), through the relay
// /api/tcli/adb/* (routes/remote-adb.js). The phone's T-Agent app (Remote ADB) forwards its adb daemon to the main engine; on the main engine `adb connect`
// goes to its listener, on another linked engine this engine opens a local listener that goes to the main engine's. Wired into scripts/tcli.js with one
// GROUPS.adb line; it gets the shared helpers from there. Node built-ins only.
const { execFile } = require('child_process');

const HELP = `tcli adb: use adb on the user's Android phone from this
computer, over the internet, with no extra app on the phone
beyond T-Agent. It works only while "Remote ADB" is on in the
T-Agent app on the phone and Wireless debugging is on in its
Developer options.

Usage: tcli adb <command>

  status
        is the phone connected, the ports, the connections
  connect [--port N]
        run "adb connect 127.0.0.1:<port>" for the phone's adb
        daemon (on another linked engine this opens a local
        forwarder first; --port N is the local port to use)
  pair <code> [--port N]
        run "adb pair 127.0.0.1:<port> <code>": the code and the
        pairing port are those the phone shows in Wireless
        debugging > Pair device with pairing code (do it once
        for each computer; the pairing port exists only while
        that dialog is open)
  tcpip [port]
        keep adb reachable when the phone has no Wi-Fi (only
        mobile data). Run it once while the phone is connected
        over Wi-Fi with Wireless debugging on (and connected
        with tcli adb connect): it runs "adb tcpip <port>" on
        the phone (default 5555, set in the Remote ADB settings
        of the engine), waits until the phone reports TCP mode,
        and connects again. It then works on mobile data until
        the phone restarts. The phone may ask "Allow USB
        debugging?": tick "Always allow". Pairing is not needed
        in this mode, and Wireless debugging goes away.
  stop
        stop the forwarder of this engine (the main engine has
        none) and run nothing else

The listeners are on 127.0.0.1 only. adb's own pairing keys still
apply: nothing can use the phone without the pairing. The program
adb must be installed on this computer (or set ADB to its path).
Ask the user before you pair, and never run commands on the phone
they did not ask for.

Exit codes: 0 ok, 1 usage or the phone is not ready (the message
says what the user must do on the phone), 2 not in a T-Agent
terminal, 4 server, network or adb failed.
`;

function createAdbGroup({
  parseArgs, callJson, usage, EXIT, CliError, run = execFile,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), tcpWaitMs = 20_000, tcpPollMs = 1_000,
}) {
  const adbProgram = env => env.ADB || 'adb';

  function runAdb(ctx, args) {
    return new Promise((resolve, reject) => {
      run(adbProgram(ctx.env || process.env), args, { timeout: 30_000, encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error && error.code === 'ENOENT') return reject(new CliError('adb is not installed on this computer (install Android platform-tools, or set ADB to its path)', EXIT.usage));
        const text = `${stdout || ''}${stderr || ''}`.trim();
        if (text) ctx.out(text);
        if (error) return reject(new CliError(`adb failed: ${text || error.message}`, EXIT.server));
        resolve(text);
      });
    });
  }

  // The failure of the relay with its message, as a usage problem when the phone is not ready (409), else as it comes.
  const portFlag = flags => {
    if (flags.port === undefined) return undefined;
    if (!/^\d{4,5}$/.test(flags.port) || Number(flags.port) > 65535 || Number(flags.port) < 1024) throw usage('--port is a number from 1024 to 65535');
    return Number(flags.port);
  };

  async function endpoint(ctx, kind, port) {
    return callJson(ctx.relay(), 'POST', '/adb/endpoint', { body: { kind, ...(port ? { port } : {}) }, timeoutMs: 30_000 });
  }

  async function statusCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length) throw usage('Usage: tcli adb status [--json]');
    const status = await callJson(ctx.relay(), 'GET', '/adb/status');
    if (flags.json) { ctx.out(JSON.stringify(status, null, 2)); return EXIT.ok; }
    const lines = [];
    lines.push(status.online ? `The phone is connected${status.device ? ` (${status.device})` : ''}.` : 'The phone is not connected. Turn on Remote ADB in the T-Agent app on the phone.');
    if (status.online) {
      const mode = status.mode || (status.phone.connect_port ? 'wireless' : 'none');
      if (mode === 'tcp') lines.push(`Mode: TCP (adb tcpip, port ${status.phone.connect_port}): works without Wi-Fi until the phone restarts.`);
      else if (mode === 'wireless') lines.push(`Mode: Wireless debugging, port ${status.phone.connect_port}. For use without Wi-Fi run: tcli adb tcpip`);
      else lines.push('Mode: none (turn on Wireless debugging in Developer options, or run adb tcpip once)');
      lines.push(`Pairing: ${status.phone.pair_port ? `the phone shows a pairing code (port ${status.phone.pair_port})` : 'no pairing dialog is open on the phone'}`);
      lines.push(`Active adb connections: ${status.connections}`);
    }
    if (status.main_here) lines.push(`This is the main engine: adb connects to ${status.host}:${status.connect_port || status.wanted.connect_port}.`);
    else lines.push(`Main engine: ${status.main_name}. ${status.relays.length ? `Local forwarders here: ${status.relays.map(item => `${item.kind} ${item.host}:${item.port}`).join(', ')}.` : 'No local forwarder yet: tcli adb connect opens one.'}`);
    ctx.out(lines.join('\n'));
    return EXIT.ok;
  }

  async function connectCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['port'] });
    if (positional.length) throw usage('Usage: tcli adb connect [--port N]');
    const at = await endpoint(ctx, 'connect', portFlag(flags));
    await runAdb(ctx, ['connect', `${at.host}:${at.port}`]);
    return EXIT.ok;
  }

  async function pairCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['port'] });
    if (positional.length !== 1 || !/^\d{6}$/.test(positional[0])) throw usage('Usage: tcli adb pair <6-digit code> [--port N]');
    const at = await endpoint(ctx, 'pair', portFlag(flags));
    await runAdb(ctx, ['pair', `${at.host}:${at.port}`, positional[0]]);
    return EXIT.ok;
  }

  // "Without Wi-Fi" in docs/design/android-remote-adb.md: switch the phone's adb daemon to TCP mode through the connection that exists now.
  async function tcpipCommand(ctx, argv) {
    const { positional } = parseArgs(argv, {});
    if (positional.length > 1 || (positional.length === 1 && !/^\d{4,5}$/.test(positional[0]))) throw usage('Usage: tcli adb tcpip [port]');
    const first = await callJson(ctx.relay(), 'GET', '/adb/status');
    const wantedPort = (first.wanted && first.wanted.tcp_port) || 5555;
    const port = positional.length ? Number(positional[0]) : wantedPort;
    if (port < 1024 || port > 65535) throw usage('The port is a number from 1024 to 65535');
    if (port !== wantedPort) throw usage(`The phone looks for TCP mode on port ${wantedPort}: change it in the Remote ADB settings of the engine first, or leave the port out`);
    if (!first.online) throw new CliError('The phone is not connected. Turn on Remote ADB in the T-Agent app on the phone.', EXIT.usage);
    const mode = first.mode || (first.phone && first.phone.connect_port ? 'wireless' : 'none');
    if (mode === 'none') throw new CliError('The phone has no adb to switch: turn on Wireless debugging in Developer options and run tcli adb connect first.', EXIT.usage);
    const before = await endpoint(ctx, 'connect');
    const serial = `${before.host}:${before.port}`;
    if (mode === 'tcp') {
      ctx.out(`The phone is in TCP mode already (port ${first.phone.connect_port}).`);
    } else {
      await runAdb(ctx, ['-s', serial, 'tcpip', String(port)]).catch(error => {
        if (error instanceof CliError && error.exit === EXIT.server) throw new CliError(`${error.message}\nIs the phone connected? Run tcli adb connect first.`, EXIT.server);
        throw error;
      });
      let reached = false;
      for (let waited = 0; waited <= tcpWaitMs; waited += tcpPollMs) {
        if (waited) await sleep(tcpPollMs);
        let now = null;
        try { now = await callJson(ctx.relay(), 'GET', '/adb/status'); } catch { now = null; }
        if (now && now.online && now.mode === 'tcp') { reached = true; break; }
      }
      if (!reached) throw new CliError(`The phone did not switch to TCP mode within ${Math.round(tcpWaitMs / 1000)} seconds. Keep Remote ADB on in the T-Agent app and try again.`, EXIT.server);
    }
    const after = await endpoint(ctx, 'connect');
    await runAdb(ctx, ['disconnect', serial]).catch(() => {});
    await runAdb(ctx, ['connect', `${after.host}:${after.port}`]);
    ctx.out('The phone is in TCP mode: adb works without Wi-Fi now, until the phone restarts.\nThe phone may ask "Allow USB debugging?": tick "Always allow" and tap Allow.');
    return EXIT.ok;
  }

  async function stopCommand(ctx, argv) {
    const { positional } = parseArgs(argv, {});
    if (positional.length) throw usage('Usage: tcli adb stop');
    await callJson(ctx.relay(), 'POST', '/adb/stop', { body: {} });
    ctx.out('The local forwarder is stopped.');
    return EXIT.ok;
  }

  const COMMANDS = { status: statusCommand, connect: connectCommand, pair: pairCommand, tcpip: tcpipCommand, stop: stopCommand };
  async function runGroup(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "adb ${commandName}"; see tcli adb help`);
    return COMMANDS[commandName](ctx, rest);
  }
  return { help: HELP, run: runGroup };
}

module.exports = { createAdbGroup, HELP };
