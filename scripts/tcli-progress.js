'use strict';
// `tcli progress <done> <total>`: a long command says how far it is, and the chat view shows a bar on its background task
// ("Progress of a long command" in docs/design/claude-chat.md, "tcli" in docs/design/tcli.md). Wired into scripts/tcli.js with one GROUPS.progress
// line. It never fails its caller: whatever happens it ends with exit code 0.
const report = require('./progress-report');

const HELP = `tcli progress: say how far a long command is. The chat
view shows a bar on the background task, the count and
the time left, and the percentage under the input box.

Usage: tcli progress <done> <total> [options]

  --label <word>      what is counted (at most 40 letters)
  --failed <n>        how many of them failed
  --fail-item <name>  one that failed (repeat; at most 10)
  --running <text>    what runs long now (repeat; at most 5)
  --eta <time>        time left: seconds, or 90s, 6m, 1h

Call it from inside a command that Claude Code runs in
the background, as often as you like; each call says the
whole state. It works when the command sends its own
output to a file. Outside such a command, or outside a
T-Agent session, it does nothing. It always exits 0.

Example:
  for i in $(seq 1 20); do step "$i"
    tcli progress "$i" 20 --label Steps
  done
`;

const count = value => (/^\d{1,9}$/.test(value || '') ? Number(value) : null);
function seconds(value) {
  const found = /^(\d{1,7})([smh]?)$/.exec(value || '');
  return found ? Number(found[1]) * ({ m: 60, h: 3600 }[found[2]] || 1) : null;
}

// -> the report's body, or throws an Error that says what is wrong.
function parse(done, argv) {
  const body = { done: count(done) };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!flag.startsWith('--')) { words.push(flag); continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--label') body.label = value;
    else if (flag === '--failed') { if ((body.failed = count(value)) === null) throw new Error('--failed is a whole number'); }
    else if (flag === '--eta') { if ((body.eta_seconds = seconds(value)) === null) throw new Error('--eta is a time like 90, 90s, 6m or 1h'); }
    else if (flag === '--fail-item') (body.fails = body.fails || []).push(value);
    else if (flag === '--running') (body.running = body.running || []).push(value);
    else throw new Error(`Unknown option ${flag}`);
  }
  body.total = count(words[0]);
  if (body.done === null || !body.total || words.length > 1) throw new Error('Usage: tcli progress <done> <total>');
  return body;
}

function createProgressGroup({ reporter = report.createReporter } = {}) {
  return {
    help: HELP,
    async run(done, argv, ctx) {
      try {
        const body = parse(done, argv);
        await reporter({ env: ctx.env }).flush(body);
      } catch (error) {
        ctx.stderr.write(`tcli progress: ${error.message}\n`);
      }
      return 0;
    },
  };
}

module.exports = { createProgressGroup, parse, HELP };
