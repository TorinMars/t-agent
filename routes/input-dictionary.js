'use strict';
// GET /api/android-app/dictionary (its state) and /api/android-app/dictionary/file: the keyboard's dictionary, fetched by this engine ("The dictionary" in
// docs/design/input.md). Behind the login and the main-engine gate of /api/android-app. The request says nothing about the person.
const express = require('express');

function createInputDictionaryRouter({ dictionary = () => require('../services/input-dictionary').sharedInputDictionary() } = {}) {
  const router = express.Router();
  router.get('/', (req, res) => res.set('Cache-Control', 'no-store').json(dictionary().status()));
  router.get('/file', (req, res) => {
    const file = dictionary().file();
    if (!file) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'INPUT_DICTIONARY_NOT_READY' });
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.sendFile(file, { headers: { 'Content-Type': 'application/zip' }, dotfiles: 'allow' }, error => {
      if (error && !res.headersSent) res.status(404).json({ error: 'INPUT_DICTIONARY_NOT_READY' });
    });
  });
  return router;
}

module.exports = { createInputDictionaryRouter };
