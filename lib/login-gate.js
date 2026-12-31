// Login entrance: when logged out, the pages (`/`, `/web`, `/h5`) lead to the login entrance, and every other address except the login entrance and machine
// endpoints returns the same 404 as a non-existent route.
const DEFAULT_LOGIN_PATH = '/torin/hide/login';
const RESERVED_FIRST_SEGMENTS = new Set([
  'api', 'auth', 'v1', 'health', 'share', 'hooks', 'terminal', 'web', 'h5', 'open', 'vscode', 'files',
  'css', 'js', 'vendor', 'icons', 'favicon.svg', 'favicon.ico', 'manifest.json', 'sw.js',
]);

function resolveLoginPath(value, warn = () => {}) {
  const raw = String(value || '').trim();
  if (!raw) return DEFAULT_LOGIN_PATH;
  const normalized = raw.replace(/\/+$/, '');
  const firstSegment = normalized.split('/')[1] || '';
  if (!/^\/[A-Za-z0-9\-._~]+(?:\/[A-Za-z0-9\-._~]+)*$/.test(normalized) || normalized.length < 6 || RESERVED_FIRST_SEGMENTS.has(firstSegment) || normalized.split('/').includes('..')) {
    warn(`CLIENT_LOGIN_PATH is invalid (it must start with /, have at least 6 characters, contain no special characters and not use a built-in path such as ${[...RESERVED_FIRST_SEGMENTS].slice(0, 6).join(', ')}); the default ${DEFAULT_LOGIN_PATH} is used`);
    return DEFAULT_LOGIN_PATH;
  }
  return normalized;
}

// Matches Express's default response for unmatched routes so the two cannot be told apart.
function sendNotFound(req, res) {
  const escaped = `${req.method} ${req.path}`.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  res.status(404)
    .set({ 'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' })
    .type('html')
    .send(`<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Cannot ${escaped}</pre>\n</body>\n</html>\n`);
}

// Addresses reachable without logging in: the login entrance and its endpoints, Bearer-token machine endpoints, the health check,
// public share pages with the scripts and styles they depend on, and the login page's own static files. The address of the removed VS Code in the
// browser (/vscode/) is not among them: only a signed-in person learns that it is gone (routes/vscode-gone.js).
const OPEN_STATIC = new Set(['/favicon.svg', '/css/auth.css', '/js/auth.js', '/js/local-keys.js', '/js/i18n.js', '/js/i18n-zh-ui.js', '/js/i18n-zh-server.js', '/css/markdown.css', '/js/markdown-view.js',
  // The login page is added to the home screen as the same full-screen app as /h5: iOS needs this manifest (scope "/", start /h5) and its icon, or the page
  // after the login opens in a browser with bars. They hold a name and pictures only.
  '/manifest-h5.json', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png',
  // The sign-in page of the iPhone app (<login path>/app-pair, public/app-pair.html) runs this script before the login.
  '/js/app-pair.js']);
function isOpenPath(pathname, loginPath) {
  if (pathname === loginPath || pathname.startsWith(`${loginPath}/`)) return true;
  if (pathname === '/health') return true;
  if (pathname === '/v1' || pathname.startsWith('/v1/')) return true;
  if (pathname === '/api/remote/v1' || pathname.startsWith('/api/remote/v1/')) return true;
  if (pathname.startsWith('/share/')) return true;
  if (/^\/vendor\/(?:marked|mermaid)\/[^/]+$/.test(pathname)) return true;
  return OPEN_STATIC.has(pathname);
}

// The pages a person opens in a browser: when logged out they lead to the login entrance (return_to brings the person back after logging in), not to a bare 404.
// Only these exact addresses and only page visits (GET / HEAD); everything else stays closed.
const PAGE_ADDRESSES = new Set(['/', '/web', '/h5']);

function createLoginGate({ loginPath, isAuthenticated }) {
  return function loginGate(req, res, next) {
    let pathname;
    try { pathname = decodeURIComponent(req.path); } catch { return sendNotFound(req, res); }
    if ((req.method === 'GET' || req.method === 'HEAD') && PAGE_ADDRESSES.has(pathname) && req.path === pathname && !isAuthenticated(req.session)) {
      res.set('Cache-Control', 'no-store');
      // The query goes along (an old `/web?openTerminal=…` link keeps its parameter after the login); `safeReturnTo` checks it again when it comes back.
      const url = String(req.originalUrl || req.url || '');
      const query = url.includes('?') ? url.slice(url.indexOf('?')) : '';
      return res.redirect(`${loginPath}?return_to=${encodeURIComponent(pathname + query)}`);
    }
    // Encoding bypass: check both the decoded path and the raw path; if either is not on the allowlist the address is treated as closed.
    if (isAuthenticated(req.session) || (isOpenPath(pathname, loginPath) && isOpenPath(req.path, loginPath))) return next();
    return sendNotFound(req, res);
  };
}

// Last handler: a logged-in person who opens a wrong page address lands on the home page instead of a 404. Logged-out requests are never
// redirected here (the pages themselves are handled by the gate above), and only browser page visits are: APIs, machine endpoints, WebSockets and
// missing script / style / image files still answer 404.
const NO_REDIRECT_PREFIXES = ['/api', '/auth', '/v1', '/health', '/share', '/hooks', '/terminal', '/js', '/css', '/vendor', '/icons', '/vscode'];
function createUnknownPageRedirect({ loginPath, isAuthenticated }) {
  return function unknownPageRedirect(req, res, next) {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !isAuthenticated(req.session)) return next();
    if (!String(req.headers && req.headers.accept || '').includes('text/html')) return next();
    let pathname;
    try { pathname = decodeURIComponent(req.path); } catch { return next(); }
    const closed = [...NO_REDIRECT_PREFIXES, loginPath].some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
    if (closed) return next();
    res.set('Cache-Control', 'no-store');
    return res.redirect('/');
  };
}

module.exports = { DEFAULT_LOGIN_PATH, resolveLoginPath, isOpenPath, createLoginGate, createUnknownPageRedirect, sendNotFound, PAGE_ADDRESSES };
