// The color variables of a terminal ("Color in terminals" in docs/design/terminals.md). The service's own environment
// describes how ITS output should look (a pm2 service started from a shell that exports NO_COLOR=1, FORCE_COLOR=1 or
// CLICOLOR_FORCE=1 for its logs), not what the terminal on the page can show. A shell started from it inherited them, so
// on one engine a program (Antigravity's `agy`, Claude Code, ls, git) printed in color and on another it did not.
// The page's terminal (xterm.js) always shows 256 colors and true color, so every shell starts the same way on every engine;
// a person who wants no color sets NO_COLOR in their own shell startup file, which runs after this.
const SERVICE_COLOR_KEYS = ['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR_FORCE'];

function terminalColorEnv(env) {
  const next = { ...env };
  for (const key of SERVICE_COLOR_KEYS) delete next[key];
  next.COLORTERM = 'truecolor';
  return next;
}

module.exports = { SERVICE_COLOR_KEYS, terminalColorEnv };
