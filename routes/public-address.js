'use strict';
// The public address of this engine, for the settings card (scripts/h5-shell/PublicAddress.jsx; "Public address" in docs/design/vscode-web-proxy.md):
//   GET /api/public-address/settings            -> { address }   '' when not set
//   PUT /api/public-address/settings { address } -> { address }   normalised; 400 INVALID_PUBLIC_ADDRESS
// Behind the browser login like every setting; mounted again by routes/device-settings.js for a linked engine's page
// (/api/device-settings/<id>/public-address/settings).
const express = require('express');

function createPublicAddressRouter({ service = () => require('../services/public-address').getPublicAddress() } = {}) {
  const router = express.Router();
  router.get('/settings', (req, res) => res.set('Cache-Control', 'no-store').json({ address: service().read().address }));
  router.put('/settings', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(service().write((req.body || {}).address)); }
    catch (error) { res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'PUBLIC_ADDRESS_FAILED' }); }
  });
  return router;
}

module.exports = { createPublicAddressRouter };
