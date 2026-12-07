// Local relay for Claude Code on DeepSeek ("Agent backends" in docs/design/agent-backends.md).
const express = require('express');
const https = require('https');
const { adaptDeepSeekHistory } = require('../lib/deepseek-history');
const { fromThisMachine, verifyTerminalRequest } = require('../lib/terminal-relay-auth');
const agent = new https.Agent({ keepAlive: true, proxyEnv: process.env });

function createDeepSeekCompatRouter({ db, verifyToken, request = https.request, grants = undefined } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!fromThisMachine(req)) return res.sendStatus(404);
    const checked = verifyTerminalRequest(req, { db: db || require('../db'), verifyToken: verifyToken || require('./terminal').verifyHookToken, relay: 'deepseek-compat', scope: null, what: 'the model relay', grants });
    if (checked.error) return res.sendStatus(403);
    return next();
  });
  router.post(['/v1/messages', '/v1/messages/count_tokens'], express.json({ limit: '32mb' }), (req, res) => {
    const body = Buffer.from(JSON.stringify(adaptDeepSeekHistory(req.body)));
    const headers = { 'content-type': 'application/json', 'content-length': body.length };
    for (const name of ['authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta', 'user-agent']) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    const upstream = request(`https://api.deepseek.com/anthropic${req.originalUrl.replace(/^\/api\/deepseek-compat/, '')}`, {
      method: 'POST', headers, agent,
    }, response => {
      res.status(response.statusCode || 502);
      for (const name of ['content-type', 'cache-control', 'retry-after', 'request-id']) {
        if (response.headers[name]) res.setHeader(name, response.headers[name]);
      }
      response.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.status(502).json({ error: 'DeepSeek connection failed' }); else res.destroy(); });
    res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    upstream.end(body);
  });
  return router;
}

module.exports = { createDeepSeekCompatRouter };
