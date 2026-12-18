'use strict';
// The permission policy of the profile session. Web pages get nothing (every request is denied, as before). The pages of an installed extension
// get the clipboard permissions their manifest asks for (see FOR_MANIFEST below), so a
// copy button of an extension works without the person clicking in the page. Pure: `permissionsOf(extensionId)` returns the manifest's
// permission names, or null for an extension that is not loaded. "Clipboard" in docs/design/browser-app-extensions.md, "Extension support status (item E.1)".
const EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})(?:[/?#]|$)/;
// Which manifest permissions open which Electron permission. A page that writes to the clipboard WITHOUT a click (an offscreen document, a
// background copy) makes Chromium ask for "clipboard-read", not for "clipboard-sanitized-write" (measured in Electron 45; the request does not say
// whether it is a read or a write). So `clipboardWrite` also opens "clipboard-read" for that extension's own pages: an extension that declared
// either clipboard permission could then read the clipboard too. Web pages never get either.
const FOR_MANIFEST = Object.freeze({
  'clipboard-sanitized-write': ['clipboardWrite'],
  'clipboard-read': ['clipboardRead', 'clipboardWrite'],
});

function createPermissionPolicy({ permissionsOf }) {
  const allows = (permission, url) => {
    const needed = FOR_MANIFEST[permission];
    const match = needed && EXTENSION_ORIGIN.exec(String(url || ''));
    if (!match) return false;
    const granted = permissionsOf(match[1]);
    return Array.isArray(granted) && needed.some(name => granted.includes(name));
  };
  return {
    allows,
    // Electron's handlers. The request handler gets the requesting frame's URL in `details`, the check handler the origin.
    install(target) {
      target.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allows(permission, details && details.requestingUrl)));
      target.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => allows(permission, (details && details.requestingUrl) || requestingOrigin));
      target.setDevicePermissionHandler(() => false);
    },
  };
}

module.exports = { createPermissionPolicy, EXTENSION_ORIGIN };
