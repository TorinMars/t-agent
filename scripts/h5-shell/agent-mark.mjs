// The mark of each agent. Claude's sparkle is a text glyph.
// OpenCode: self-drawn on the 24 grid after its logo (an outlined block with a filled lower part; stroke 1.5, round joins, the current colour), see
// "UI icons" in docs/design/page-ui-icons.md. Any other agent gets the plain terminal's `>_`, never another agent's mark.
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgOf = (...children) => {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'agent-logo');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(...children);
  return svg;
};
const shape = (name, attributes) => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};
export function agentMark(agent) {
  if (agent === 'claude') return document.createTextNode('\u2733');
  if (agent === 'opencode') {
    return svgOf(
      shape('rect', { x: '5', y: '4', width: '14', height: '16', rx: '2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }),
      shape('rect', { x: '8', y: '12', width: '8', height: '5', fill: 'currentColor' }),
    );
  }
  return document.createTextNode('>_');
}
