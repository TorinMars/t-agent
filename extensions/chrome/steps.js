// The readable line for one command ("Step texts" in docs/design/browser-side-panel.md). Stub of the base branch: the steps package fills it in.
export function stepOf(method, p, info) {
  return { key: method, args: {} };
}
export function stepText(step) {
  return String((step && step.key) || '');
}
