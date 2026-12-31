// The page of the Git view. Nothing is loaded from the network; only the extension's own script (with a nonce) and style run.
'use strict';
const crypto = require('node:crypto');

const attr = text => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function pageHtml({ cspSource, script, style }) {
  const nonce = crypto.randomBytes(16).toString('base64');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${attr(cspSource)}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${attr(style)}">
<title>T-Agent Git</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${attr(script)}"></script>
</body>
</html>
`;
}

module.exports = { pageHtml };
