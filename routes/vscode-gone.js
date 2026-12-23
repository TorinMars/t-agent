'use strict';
// VS Code in the browser was removed (its files are edited in the Editor app, "The Editor" in docs/design/file-editor.md). A link or tab of it that is
// still around lands here: 410 with a page that leads back to T-Agent. Mounted at /vscode after the login gate, so a signed-out request gets the
// gate's 404 like any other address.
const express = require('express');

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>VS Code in the browser was removed</title>
<style>body{margin:0;background:#121212;color:#fff;font:16px/1.5 system-ui,sans-serif}main{max-width:400px;margin:0 auto;padding:48px 24px}h1{font-size:20px;font-weight:500}p{color:#b3b3b3}a{color:#90caf9}</style>
</head>
<body>
<main>
<h1>VS Code in the browser was removed</h1>
<p>Open and edit files with the Editor in T-Agent.</p>
<p><a href="/">Back to T-Agent</a></p>
</main>
</body>
</html>
`;

const router = express.Router();
router.use((req, res) => {
  res.status(410)
    .set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    .type('html')
    .send(PAGE);
});

module.exports = router;
