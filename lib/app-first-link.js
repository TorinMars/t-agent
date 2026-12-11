'use strict';
// App-first links ("App-first links" in docs/design/open-links.md): `https://<engine>/open?to=<page path>` opens a page of the engine in the T-Agent Android app
// when the phone has it, and in the browser when not (routes/open.js is the page that does it). This file is the shared, pure part: the rule for `to`, the link a
// program prints, the Android intent address and the kind of client a user agent names. The Android app checks `to` with the same rule (core/OpenLink.kt).

const OPEN_PATH = '/open';
const MAX_TO_LENGTH = 2048;
const ANDROID_PACKAGE = 'local.tagent.android';
const ANDROID_SCHEME = 't-agent';

// `to` must be a page path of the same engine, never a place on another site: a single leading slash, printable ASCII only (anything else is percent-encoded),
// no backslash (browsers read it as a slash), and the same after one round of percent-decoding. A path that is this page again is refused (a loop).
function validTarget(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_TO_LENGTH) return false;
  if (!/^[\x21-\x7e]+$/.test(value) || value.includes('\\')) return false;
  if (value[0] !== '/' || value[1] === '/') return false;
  let decoded;
  try { decoded = decodeURIComponent(value); } catch { return false; }
  if (/[\x00-\x1f\x7f-\x9f\\\u2028\u2029]/.test(decoded) || decoded.startsWith('//')) return false;
  const pathOnly = value.split(/[?#]/)[0].toLowerCase();
  if (pathOnly === OPEN_PATH || pathOnly === `${OPEN_PATH}/`) return false;
  return true;
}

// The link a program prints: the page's address and path in one, e.g. `https://t01.example.com/h5?proto=pr-abc` -> `https://t01.example.com/open?to=%2Fh5%3Fproto%3Dpr-abc`.
// An address that is not an http(s) page address, or whose path is not a valid target, is given back as it is (the plain link still works).
function appFirstLink(pageUrl) {
  let parsed;
  try { parsed = new URL(pageUrl); } catch { return pageUrl; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return pageUrl;
  const target = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  if (!validTarget(target)) return pageUrl;
  return `${parsed.origin}${OPEN_PATH}?to=${encodeURIComponent(target)}`;
}

// The address that makes Chrome on Android open the app (or, when the app is not installed, go to `fallback`, the plain web address of the page).
function androidIntentUrl(target, fallback) {
  return `intent://open?to=${encodeURIComponent(target)}#Intent;scheme=${ANDROID_SCHEME};package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
}

// What the client is, from its user agent: `app` (the Android or iPhone app's web view: it marks itself `T-AgentAndroid/<v>` / `T-AgentiOS/<v>`), `android` (any
// other browser on Android), `other` (a computer, an iPhone, anything else).
function clientKind(userAgent) {
  const text = String(userAgent || '');
  if (/\bT-Agent(?:Android|iOS)\//.test(text)) return 'app';
  if (/\bAndroid\b/i.test(text)) return 'android';
  return 'other';
}

module.exports = { OPEN_PATH, MAX_TO_LENGTH, ANDROID_PACKAGE, ANDROID_SCHEME, validTarget, appFirstLink, androidIntentUrl, clientKind };
