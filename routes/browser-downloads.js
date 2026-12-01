// The file of a session's download ("Downloads" in docs/design/browser-downloads.md): GET /api/tcli/browser/downloads/:id/file on the tcli relay.
// `router` is the relay router (terminal context already verified, so `req.terminalContext` is set), `bridge` is the function that returns the
// browser bridge, `sendError(res, error)` answers a BridgeError. The extension decides whose the entry is (it knows the session of the
// command); this route only asks it, checks the file and streams it. The path is never written to a log or an answer.
const fs = require('node:fs');
const { BridgeError } = require('../services/browser-bridge');
const { checkDownloadFile } = require('../services/browser-downloads');

const ID = /^d_\d{1,12}$/;
const ASK_TIMEOUT_MS = 15_000;

function mountDownloadRoutes(router, { bridge, sendError }) {
  router.get('/downloads/:id/file', async (req, res) => {
    let opened = null;
    try {
      const id = req.params.id;
      if (!ID.test(id)) throw new BridgeError('DOWNLOAD_NOT_FOUND', 'No such download of this session', 404);
      // tab_id: null keeps the bridge from adding the terminal's last tab: the entry is looked up by its id only.
      const params = { download_id: id, tab_id: null, ...(typeof req.query.browser === 'string' && req.query.browser ? { browser_id: req.query.browser } : {}) };
      const answer = await bridge().command('downloads.list', params, { timeoutMs: ASK_TIMEOUT_MS, context: req.terminalContext });
      const entry = answer && Array.isArray(answer.downloads) ? answer.downloads.find(item => item && item.download_id === id) : null;
      if (!entry) throw new BridgeError('DOWNLOAD_NOT_FOUND', 'No such download of this session', 404);
      const checked = checkDownloadFile(entry);
      // Open first, then look at the open file: what is streamed is what was checked, even when the path changes in between.
      opened = await fs.promises.open(checked.file, 'r');
      const stat = await opened.stat();
      if (!stat.isFile() || stat.size !== checked.size) throw new BridgeError('DOWNLOAD_NOT_READY', 'The file changed while it was being read', 409);
      res.status(200).set({
        'Content-Type': 'application/octet-stream', 'Content-Length': String(stat.size), 'X-Content-Type-Options': 'nosniff',
        'X-T-Agent-Filename': encodeURIComponent(checked.filename),
      });
      const handle = opened;
      opened = null; // the stream owns it from here
      if (stat.size === 0) { await handle.close(); return res.end(); }
      const stream = handle.createReadStream({ start: 0, end: stat.size - 1 }); // closes the handle when it ends
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      return stream.pipe(res);
    } catch (error) {
      if (opened) opened.close().catch(() => {});
      return res.headersSent ? res.destroy() : sendError(res, error);
    }
  });
}

module.exports = { mountDownloadRoutes };
