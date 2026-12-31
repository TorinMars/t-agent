'use strict';
// `tcli phrases ...`: the person's quick phrases, the chips above the input box of the chat view, through the relay /api/tcli/phrases
// (routes/tcli-phrases.js). Wired into scripts/tcli.js with one GROUPS.phrases line; it gets the shared helpers from there. See "Quick phrases" in
// docs/design/claude-chat-composer.md.

const HELP = `tcli phrases: the user's quick phrases, the
chips above the input box of the chat view. A
tap puts a phrase into the box. They are the
same on every device and linked engine.

Usage
  tcli phrases list
  tcli phrases add "<text>" [--here]
  tcli phrases edit <id> ["<text>"]
    [--here|--all]
  tcli phrases rm <id>
  tcli phrases move <id> up|down|top|bottom|<n>

  --here   for this session's task only (the
           default is all sessions)
  --all    edit: for all sessions again
  move changes the order within the same group
  (this task, or all sessions); <n> is a
  position from 1.
  --json prints the JSON answer.

A phrase is at most 500 characters; there are at
most 100. No confirmation is needed to add or
edit. Do not put secrets in a phrase. Only
change phrases when the user asks.

Exit codes: 0 done, 1 wrong usage or refused,
2 not in a T-Agent terminal, 3 no such phrase,
4 the server or the network failed.
`;

const where = phrase => (phrase.scope === 'task' ? (phrase.here ? 'this task' : `task ${phrase.task}`) : 'all');
const oneLine = text => text.replace(/\s+/g, ' ').trim();

function createPhrasesGroup({ parseArgs, callJson, usage, EXIT }) {
  const scopeFlags = flags => ({ ...(flags.here ? { here: true } : {}), ...(flags.all ? { all: true } : {}) });
  const print = (ctx, flags, answer, line) => ctx.out(flags.json ? JSON.stringify(answer, null, 2) : line);
  const said = phrase => `${phrase.id}  [${where(phrase)}]  ${oneLine(phrase.text)}`;

  async function run(commandName, rest, ctx) {
    const { flags, positional } = parseArgs(rest, { bools: ['here', 'all'] });
    if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (flags.here && flags.all) throw usage('Give --here or --all, not both');
    switch (commandName) {
      case 'list': {
        if (positional.length) throw usage('Usage: tcli phrases list');
        const answer = await callJson(ctx.relay(), 'GET', '/phrases/list');
        print(ctx, flags, answer, answer.phrases.length ? answer.phrases.map(said).join('\n') : 'No quick phrases');
        return EXIT.ok;
      }
      case 'add': {
        if (positional.length !== 1 || !positional[0].trim() || flags.all) throw usage('Usage: tcli phrases add "<text>" [--here]');
        const answer = await callJson(ctx.relay(), 'POST', '/phrases/add', { body: { text: positional[0], ...scopeFlags(flags) } });
        print(ctx, flags, answer, `${answer.existed ? 'Already there' : 'Added'} ${said(answer.phrase)}`);
        return EXIT.ok;
      }
      case 'edit': {
        if (positional.length < 1 || positional.length > 2 || (positional.length === 1 && !flags.here && !flags.all)) throw usage('Usage: tcli phrases edit <id> ["<text>"] [--here|--all]');
        const body = { id: positional[0], ...(positional.length === 2 ? { text: positional[1] } : {}), ...scopeFlags(flags) };
        const answer = await callJson(ctx.relay(), 'POST', '/phrases/edit', { body });
        print(ctx, flags, answer, `Updated ${said(answer.phrase)}`);
        return EXIT.ok;
      }
      case 'rm': {
        if (positional.length !== 1) throw usage('Usage: tcli phrases rm <id>');
        const answer = await callJson(ctx.relay(), 'POST', '/phrases/rm', { body: { id: positional[0] } });
        print(ctx, flags, answer, `Removed ${answer.id}`);
        return EXIT.ok;
      }
      case 'move': {
        if (positional.length !== 2) throw usage('Usage: tcli phrases move <id> up|down|top|bottom|<n>');
        const answer = await callJson(ctx.relay(), 'POST', '/phrases/move', { body: { id: positional[0], where: positional[1] } });
        print(ctx, flags, answer, `${answer.moved ? 'Moved' : 'Not moved'} ${said(answer.phrase)}`);
        return EXIT.ok;
      }
      default: throw usage(`Unknown command "phrases ${commandName}"; see tcli phrases help`);
    }
  }

  return { help: HELP, run };
}

module.exports = { createPhrasesGroup, HELP };
