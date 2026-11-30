// "Link a device" (ServiceLinks.jsx): the address and the code of the other device travel as one line, "<address> <code>", which the Copy button of the code
// dialog makes and either field of the Join dialog understands when it is pasted into ("Link a device in one dialog" in docs/design/service-links.md). Pure functions.

// The one line Copy puts on the clipboard: the address of this device and its code (the digits only).
export const linkLine = (address, code) => `${String(address || '').trim()} ${String(code || '').replace(/\D/g, '')}`;

// A host, host:port or full URL, as the server accepts it (it adds the scheme and the default port): at least a dot, a port or "localhost" in it.
const ADDRESS = /^(?:https?:\/\/)?(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::\d{1,5})?(?:\/\S*)?$/;
const isAddress = token => ADDRESS.test(token) && (/[.:]/.test(token) || /^(?:https?:\/\/)?localhost\b/i.test(token));

// { address, code } found in pasted text; a part that is not there is ''. The code is six digits, written plainly or in groups ("482 916", "482-916"); the
// address is the first piece that looks like one. Text that is only a code gives no address, and text that is only an address gives no code.
export function parseLinkPaste(text) {
  const pieces = String(text || '').trim().split(/\s+/).filter(Boolean);
  const at = pieces.findIndex(isAddress);
  const address = at < 0 ? '' : pieces[at];
  const digits = pieces.filter((_, index) => index !== at).join('').replace(/\D/g, '');
  const rest = pieces.filter((_, index) => index !== at).join(' ');
  const code = /^[\d\s-]+$/.test(rest) && digits.length === 6 ? digits : (/^\D*(\d{3})[\s-]?(\d{3})\D*$/.exec(rest) || []).slice(1).join('');
  return { address, code };
}
