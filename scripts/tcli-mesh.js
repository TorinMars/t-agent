'use strict';
// `tcli mesh ...`: the private network of this computer from a T-Agent terminal ("tcli" in docs/design/private-network.md), through the relay /api/tcli/mesh (routes/mesh.js).
// `status` and `members` read it, `ping` sends ICMP echo through the mesh from this computer's helper, `forward` makes a local TCP port that leads to a mesh address through the
// helper's local proxy (SOCKS5). Wired into scripts/tcli.js with one GROUPS.mesh line; it gets the shared helpers from there. Node built-ins only.
const net = require('node:net');

const HELP = `tcli mesh: the private network (the mesh of your devices through
the hub on your server). This computer is a member while the app
Private network is on; its helper holds its own network stack.

Usage: tcli mesh <command> [options]

  status [--json]
        the state, the subnet and hub, this computer's address,
        the last handshake, the traffic and the local proxy
  members [--json]
        the members with address, routes and last handshake
  ping <address> [--count N]
        ICMP echo through the mesh from this computer (1-10, default 3)
  forward <local port> <mesh address>:<port>
        listen on 127.0.0.1:<local port> and carry each connection
        to <mesh address>:<port> through the helper (stops with Ctrl-C)
  wake <member>
        ask a phone member (name, address or id) to bring its tunnel up
        and wait for its answer (up to 25 s). With its T-Agent VPN on,
        the phone goes through that VPN; otherwise it starts a VPN of its
        own, only when Android's consent was given and no other app's VPN
        is on (or the phone allows waking over another VPN)
  remove <member>
        remove a member on the hub and from the list (not this computer;
        a removed phone stops and forgets its registration)

The local proxy (SOCKS5 and HTTP CONNECT, 127.0.0.1) is in
"status": programs can use it to reach mesh addresses, for example
  curl --proxy socks5h://127.0.0.1:<port> http://10.8.8.1/
Only IP addresses are used inside the mesh (there are no names).

Exit codes: 0 ok, 1 usage, 2 not in a T-Agent terminal,
4 server, network, or the network is not running.
`;

const ADDRESS = /^\d{1,3}(\.\d{1,3}){3}$/;
const PORT = /^\d{1,5}$/;

// "12 s ago" for a handshake time in seconds since 1970; "never" for none.
const ago = (seconds, nowMs = Date.now()) => {
  if (!seconds) return 'never';
  const diff = Math.max(0, Math.round(nowMs / 1000 - seconds));
  if (diff < 90) return `${diff} s ago`;
  if (diff < 5400) return `${Math.round(diff / 60)} min ago`;
  return `${Math.round(diff / 3600)} h ago`;
};
const bytes = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

function formatStatus(status, nowMs = Date.now()) {
  const self = status.self || {};
  const lines = [
    `State: ${status.state}${status.error ? ` (${status.error})` : ''}${status.enabled ? '' : ' (the app is off)'}`,
    `Subnet: ${status.subnet}   Hub: ${status.hub ? `${status.hub.host}:${status.hub.port}` : '-'}`,
    `This computer: ${self.address || '-'}`,
  ];
  if (status.state === 'running') {
    lines.push(`Last handshake: ${ago(self.lastHandshake, nowMs)}   Traffic: received ${bytes(self.rxBytes || 0)}, sent ${bytes(self.txBytes || 0)}   Flows: ${self.flows || 0}`);
    if (self.proxy) lines.push(`Local proxy (SOCKS5 and HTTP): ${self.proxy}`);
  }
  lines.push(`Gateway routes: ${(self.gatewayRoutes || []).join(', ') || 'none'}`);
  return lines.join('\n');
}

const THROUGH_VPN = 'through the T-Agent VPN';
// What a phone last said about its tunnel; nothing for a member that is not a phone or has said nothing.
const phoneWord = member => (member.phone && member.phone.state ? `   ${member.phone.state}${member.phone.state === 'up' && member.phone.via === 'vpn' ? `, ${THROUGH_VPN}` : ''}` : '');

function formatMembers(members, nowMs = Date.now()) {
  if (!members.length) return 'No members yet.';
  return members.map(member => `${member.address.padEnd(12)} ${(member.name || member.id).padEnd(24)} ${member.kind.padEnd(7)} handshake ${ago(member.lastHandshake, nowMs)}${member.routes && member.routes.length ? `   routes ${member.routes.join(', ')}` : ''}${phoneWord(member)}${member.self ? '   (this computer)' : ''}`).join('\n');
}

// A SOCKS5 CONNECT to host:port through the proxy at proxyAddr ("127.0.0.1:13831"): resolves the connected socket.
function socksConnect(proxyAddr, host, port) {
  return new Promise((resolve, reject) => {
    const [proxyHost, proxyPort] = proxyAddr.split(':');
    const socket = net.connect(Number(proxyPort), proxyHost);
    let stage = 0;
    let buffer = Buffer.alloc(0);
    const fail = error => { socket.destroy(); reject(error); };
    socket.once('error', fail);
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])));
    socket.on('data', function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 0 && buffer.length >= 2) {
        if (buffer[1] !== 0) return fail(new Error('The proxy refused the connection'));
        buffer = buffer.subarray(2);
        stage = 1;
        const parts = host.split('.').map(Number);
        socket.write(Buffer.from([5, 1, 0, 1, ...parts, port >> 8, port & 255]));
      }
      if (stage === 1 && buffer.length >= 10) {
        if (buffer[1] !== 0) return fail(new Error(`The mesh did not accept the connection (SOCKS code ${buffer[1]})`));
        socket.removeListener('data', onData);
        socket.removeListener('error', fail);
        const rest = buffer.subarray(10);
        resolve({ socket, rest });
      }
    });
  });
}

function createMeshGroup({ parseArgs, callJson, usage, EXIT, CliError }) {
  async function status(ctx) { return callJson(ctx.relay(), 'GET', '/mesh'); }

  async function statusCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length) throw usage('Usage: tcli mesh status [--json]');
    const answer = await status(ctx);
    ctx.out(flags.json ? JSON.stringify(answer, null, 2) : formatStatus(answer));
    return EXIT.ok;
  }
  async function membersCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length) throw usage('Usage: tcli mesh members [--json]');
    const answer = await status(ctx);
    ctx.out(flags.json ? JSON.stringify(answer.members, null, 2) : formatMembers(answer.members || []));
    return EXIT.ok;
  }
  async function pingCommand(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['count'] });
    if (positional.length !== 1 || !ADDRESS.test(positional[0])) throw usage('Usage: tcli mesh ping <address> [--count N]');
    if (flags.count !== undefined && !/^(10|[1-9])$/.test(flags.count)) throw usage('--count is a whole number from 1 to 10');
    const answer = await callJson(ctx.relay(), 'POST', '/mesh/ping', { body: { address: positional[0], count: flags.count ? Number(flags.count) : 3 } });
    const rtts = answer.rtts || [];
    rtts.forEach((ms, index) => ctx.out(ms > 0 ? `${positional[0]}: seq=${index + 1} time=${ms.toFixed(1)} ms` : `${positional[0]}: seq=${index + 1} no reply`));
    const got = rtts.filter(ms => ms > 0);
    ctx.out(`${rtts.length} sent, ${got.length} received`);
    return got.length ? EXIT.ok : EXIT.server;
  }
  async function forwardCommand(ctx, argv) {
    const { positional } = parseArgs(argv, {});
    const target = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(positional[1] || '');
    if (positional.length !== 2 || !PORT.test(positional[0]) || !target || Number(positional[0]) > 65535 || Number(target[2]) > 65535 || Number(target[2]) < 1) {
      throw usage('Usage: tcli mesh forward <local port> <mesh address>:<port>');
    }
    const answer = await status(ctx);
    if (answer.state !== 'running' || !answer.self || !answer.self.proxy) throw new CliError(`The private network is not running here (state: ${answer.state})`, EXIT.server);
    const proxy = answer.self.proxy;
    const server = net.createServer(client => {
      socksConnect(proxy, target[1], Number(target[2])).then(({ socket, rest }) => {
        if (rest.length) client.write(rest);
        client.pipe(socket);
        socket.pipe(client);
        const end = () => { client.destroy(); socket.destroy(); };
        client.on('error', end); socket.on('error', end); client.on('close', end); socket.on('close', end);
      }, error => { ctx.stderr.write(`forward: ${error.message}\n`); client.destroy(); });
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(Number(positional[0]), '127.0.0.1', resolve); });
    ctx.out(`Forwarding 127.0.0.1:${positional[0]} to ${target[1]}:${target[2]} through the mesh (Ctrl-C stops)`);
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); server.once('close', resolve); });
    server.close();
    return EXIT.ok;
  }

  // A member by id, name (any case) or address; refuses an unknown or ambiguous one.
  async function memberArg(ctx, text, usageText) {
    if (!text) throw usage(usageText);
    const answer = await status(ctx);
    const wanted = String(text).toLowerCase();
    const found = (answer.members || []).filter(member => member.id.toLowerCase() === wanted || member.address === text || (member.name || '').toLowerCase() === wanted);
    if (found.length !== 1) throw new CliError(found.length ? `More than one member matches "${text}"; use the address` : `No member "${text}" (see tcli mesh members)`, EXIT.server);
    return found[0];
  }
  async function wakeCommand(ctx, argv) {
    const { positional } = parseArgs(argv, {});
    if (positional.length !== 1) throw usage('Usage: tcli mesh wake <member>');
    const member = await memberArg(ctx, positional[0], 'Usage: tcli mesh wake <member>');
    const answer = await callJson(ctx.relay(), 'POST', '/mesh/wake', { body: { member: member.id }, timeoutMs: 40000 });
    ctx.out(answer.ok ? `${member.name || member.id} (${member.address}) is up${answer.via === 'vpn' ? `, ${THROUGH_VPN}` : ''}` : `${member.name || member.id} (${member.address}): ${answer.state}${answer.reason ? ` - ${answer.reason}` : ''}`);
    return answer.ok ? EXIT.ok : EXIT.server;
  }
  async function removeCommand(ctx, argv) {
    const { positional } = parseArgs(argv, {});
    if (positional.length !== 1) throw usage('Usage: tcli mesh remove <member>');
    const member = await memberArg(ctx, positional[0], 'Usage: tcli mesh remove <member>');
    await callJson(ctx.relay(), 'DELETE', `/mesh/members/${encodeURIComponent(member.id)}`);
    ctx.out(`Removed ${member.name || member.id} (${member.address})`);
    return EXIT.ok;
  }

  const COMMANDS = { status: statusCommand, members: membersCommand, ping: pingCommand, forward: forwardCommand, wake: wakeCommand, remove: removeCommand };
  async function run(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "mesh ${commandName}"; see tcli mesh help`);
    return COMMANDS[commandName](ctx, rest);
  }
  return { help: HELP, run };
}

module.exports = { createMeshGroup, formatStatus, formatMembers, socksConnect, ago, HELP };
