// The model of the "Public address" card (PublicAddress.jsx; "Public address" in docs/design/vscode-web-proxy.md). Pure, so test/h5-public-address.test.js runs it in
// Node. The validation is the server's own (lib/public-address.js), so the card and the route never disagree.
import address from '../../lib/public-address.js';

const { normalizePublicAddress } = address;

// What the card shows for the text in the field.
//  - `valid`: the text is empty or a good address; `normalized`: what would be saved ('' = clear it).
//  - `changed`: the saved value would change (Save is on only for a valid, changed text).
//  - `links`: the origin a link would open at now: the typed address while it is valid (the helper switches as the person types), else the saved one,
//    else `own` (the page's own origin). `usesOwn`: nothing set, so `links` is `own`.
export function addressState({ text = '', saved = '', own = '' }) {
  const done = normalizePublicAddress(text);
  const normalized = done.ok ? done.address : null;
  const links = done.ok ? (done.address || own) : (saved || own);
  return { valid: done.ok, normalized, changed: done.ok && done.address !== saved, links, usesOwn: !links || links === own };
}

// The path shown after the origin in the helper line: `/vscode/<name>/…`.
export const linkExample = (origin, name) => `${origin}/vscode/${name || 'engine'}/…`;
