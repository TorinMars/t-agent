'use strict';
// GET /api/android-app/dictionary (its state) and /api/android-app/dictionary/file: the keyboard's dictionary, and the same under .../dictionary/words
// for the English word frequency list, both fetched by this engine ("The dictionary" in
// docs/design/input.md). Behind the login and the main-engine gate of /api/android-app. The request says nothing about the person.
const express = require('express');

function createInputDictionaryRouter({
  dictionary = () => require('../services/input-dictionary').sharedInputDictionary(),
  words = () => require('../services/input-dictionary').sharedInputDictionary('frequency-words'),
} = {}) {
  const router = express.Router();
  const serve = (base, source, type) => {
    router.get(base || '/', (req, res) => res.set('Cache-Control', 'no-store').json(source().status()));
    router.get(`${base}/file`, (req, res) => {
      const file = source().file();
      if (!file) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'INPUT_DICTIONARY_NOT_READY' });
      res.set('Cache-Control', 'no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      return res.sendFile(file, { headers: { 'Content-Type': type }, dotfiles: 'allow' }, error => {
        if (error && !res.headersSent) res.status(404).json({ error: 'INPUT_DICTIONARY_NOT_READY' });
      });
    });
  };
  serve('', dictionary, 'application/zip');
  serve('/words', words, 'text/plain');
  return router;
}

module.exports = { createInputDictionaryRouter };
