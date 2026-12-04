// The mark of each agent. Claude's sparkle is a text glyph.
// Any other agent (also a leftover 'opencode' of an older engine) gets the plain terminal's `>_`, never another agent's mark.
export function agentMark(agent) {
  if (agent === 'claude') return document.createTextNode('\u2733');
  return document.createTextNode('>_');
}
