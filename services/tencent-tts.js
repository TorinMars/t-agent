// Tencent Cloud Text To Speech, the preferred provider of the general reading entry (services/learn-speech.js read; "Reading for T-Attention" in
// docs/design/learn-english-voice.md). Documentation read 2026-12-28 on cloud.tencent.com/document/product/1073: /37995 (TextToVoice: parameters,
// limits, error codes, 20 concurrent calls), /37990 (signature v3, TC3-HMAC-SHA256), /92668 (voice list), /34112 (prices).
// - POST https://tts.tencentcloudapi.com, action TextToVoice, version 2019-08-23, signed with the SecretId and SecretKey of the Tencent Cloud key
//   (the one the voice input uses, services/provider-keys.js cos()). The answer is { Response: { Audio: base64 wav } } or { Response: { Error } }.
// - One request takes 150 Chinese characters or 500 English letters, so a longer text is cut at sentence ends (splitText), the parts read at most
//   PARALLEL at once and joined into one WAV with a short pause between them.
// - The provider interface of learn-speech.js. An error that is about the account carries `account`: 'key' | 'not-enabled' | 'quota' | 'arrears'
//   (the reading then falls back to Bailian). The key, the text and the service's own messages are never put into an error or a reason.
const crypto = require('node:crypto');
const { joinWav } = require('./learn-listen-audio');

const ENDPOINT = 'https://tts.tencentcloudapi.com';
const VERSION = '2019-08-23';
const ACTION = 'TextToVoice';
const SERVICE = 'tts';
const CONTENT_TYPE = 'application/json; charset=utf-8';
const PARALLEL = 3;
const PART_GAP_MS = 150;
// Characters a request takes, by language (every character counted, which is the strict reading for Chinese text holding English words).
const LIMITS = Object.freeze({ 'zh-CN': 150, 'en-US': 500 });
// Speed: 0 is normal, -1 is 0.8 times.
const SPEEDS = Object.freeze({ normal: 0, slow: -1 });
// The voices (/92668). `premium` voices (CNY 0.3 per 10,000 characters, 8,000,000 free) are the usual ones and hold the defaults; `large-model`
// voices cost CNY 1.2 (100,000 free). Names are the romanized forms of the documented ones.
const voice = (id, name, gender, kind, sampleRate) => Object.freeze({ id, name, gender, kind, sampleRate });
const premium = (id, name, gender) => voice(id, name, gender, 'premium', 16000);
const large = (id, name, gender) => voice(id, name, gender, 'large-model', 24000);
const VOICES = Object.freeze({
  'zh-CN': Object.freeze({
    default: '101027',
    voices: Object.freeze([
      premium('101027', 'Zhimei', 'female'), premium('101001', 'Zhiyu', 'female'), premium('101011', 'Zhiyan', 'female'),
      premium('101004', 'Zhiyun', 'male'), premium('101013', 'Zhihui', 'male'), premium('101021', 'Zhirui', 'male'),
      large('501004', 'Yuehua', 'female'), large('501001', 'Zhilan', 'female'), large('501000', 'Zhibin', 'male'),
    ]),
  }),
  'en-US': Object.freeze({
    default: '101050',
    voices: Object.freeze([premium('101050', 'WeJack', 'male'), large('501009', 'WeWinny', 'female'), large('501008', 'WeJames', 'male')]),
  }),
});

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();

// The headers of one signed request (/37990). `host` is the host of the address it is sent to; `timestamp` in seconds.
function signedHeaders({ secretId, secretKey, host, payload, timestamp }) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const names = 'content-type;host;x-tc-action';
  const canonical = `POST\n/\n\ncontent-type:${CONTENT_TYPE}\nhost:${host}\nx-tc-action:${ACTION.toLowerCase()}\n\n${names}\n${sha256(payload)}`;
  const scope = `${date}/${SERVICE}/tc3_request`;
  const toSign = `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${sha256(canonical)}`;
  const key = hmac(hmac(hmac(`TC3${secretKey}`, date), SERVICE), 'tc3_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return {
    Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
    'Content-Type': CONTENT_TYPE, 'X-TC-Action': ACTION, 'X-TC-Version': VERSION, 'X-TC-Timestamp': String(timestamp),
  };
}

// Sentences with their ends: Chinese marks (and closing quotes after them), or a Latin mark before a space.
const SENTENCE = /[\s\S]*?(?:[\u3002\uff01\uff1f\uff1b\u2026]+[\u201d\u2019"')\uff09]*|[.!?;]+[\u201d\u2019"')]*(?=\s|$)|$)/g;
// Where a sentence that is too long may be cut: after a comma, a colon or a space.
const SOFT = /[\s,:\u3001\uff0c\uff1a]/;
const length = value => Array.from(value).length;
function cut(sentence, limit) {
  const parts = [];
  let rest = Array.from(sentence);
  while (rest.length > limit) {
    let at = limit;
    for (let i = limit - 1; i >= limit / 2; i -= 1) { if (SOFT.test(rest[i])) { at = i + 1; break; } }
    parts.push(rest.slice(0, at).join(''));
    rest = rest.slice(at);
  }
  parts.push(rest.join(''));
  return parts;
}
// The text as parts of at most `limit` characters, cut at sentence ends where it can, as few as that allows.
function splitText(text, limit) {
  const parts = [];
  let current = '';
  for (const sentence of text.match(SENTENCE) || []) {
    for (const piece of cut(sentence, limit)) {
      if (current && length(current + piece) > limit) { parts.push(current); current = ''; }
      current += piece;
    }
  }
  if (current) parts.push(current);
  return parts.map(part => part.trim()).filter(Boolean);
}

function speechError(message, statusCode) {
  const { LearnError } = require('./learn');
  return new LearnError(message, statusCode);
}
const NO_KEY = 'Tencent Cloud key missing: enter it in Settings, Keys and storage, Tencent Cloud COS';

// What an error code of the service means: { error, account?, retry?, reason }.
function refusal(code) {
  const reason = `code ${String(code).replace(/[^A-Za-z0-9_.]/g, '').slice(0, 60)}`;
  const account = (word, message, status) => ({ account: word, error: speechError(message, status), reason });
  if (/^(AuthFailure|UnauthorizedOperation)/.test(code)) return account('key', 'Tencent Cloud refused the key: check the SecretId and SecretKey, and allow the key to use Text To Speech in Tencent Cloud access management', 409);
  if (/^UnsupportedOperation\.(ServerNotOpen|ServerStopped|ServerDestoryed|ForbiddenUse|AuthorizationFailed|AuthorizationExpired)$/.test(code) || code === 'InvalidParameterValue.AppIdNotRegistered') {
    return account('not-enabled', 'Text To Speech is not turned on for this Tencent Cloud account: turn it on in the Tencent Cloud console', 409);
  }
  if (/^UnsupportedOperation\.(NoFreeAccount|PkgExhausted)$/.test(code)) return account('quota', 'The Tencent Cloud Text To Speech allowance is used up: buy a package or turn on pay-as-you-go in the Tencent Cloud console', 402);
  if (code === 'UnsupportedOperation.AccountArrears') return account('arrears', 'Tencent Cloud refused: the account has an overdue payment, add money in the Tencent Cloud console', 402);
  if (/^(LimitExceeded|RequestLimitExceeded|InternalError)/.test(code)) return { retry: true, error: speechError('Tencent Cloud is busy, try again in a moment', 503), reason };
  if (/^(InvalidParameter|UnsupportedOperation\.TextTooLong)/.test(code)) return { error: speechError('Tencent Cloud could not read this text', 422), reason };
  return { error: speechError('The Tencent Cloud voice is not available right now', 502), reason };
}

// `keys(owner)` -> { secretId, secretKey } or null.
function tencentProvider({ keys, endpoint = ENDPOINT, retryMs, wait, now = () => Date.now() }) {
  const host = new URL(endpoint).host;
  const unavailable = reason => ({ error: speechError('The Tencent Cloud voice is not available right now', 502), reason });

  async function once({ secretId, secretKey }, body, { fetchImpl, signal, timedOut }) {
    const tooLong = () => ({ error: speechError('Tencent Cloud took too long to read this text', 504), reason: 'timeout' });
    const payload = JSON.stringify(body);
    let res;
    let answer;
    try {
      res = await fetchImpl(endpoint, { method: 'POST', headers: signedHeaders({ secretId, secretKey, host, payload, timestamp: Math.floor(now() / 1000) }), body: payload, signal });
    } catch (error) {
      if (timedOut()) return tooLong();
      const code = String((error && ((error.cause && error.cause.code) || error.code)) || 'error').replace(/[^A-Za-z0-9_]/g, '').slice(0, 30);
      return { error: speechError('Tencent Cloud cannot be reached right now', 502), reason: `network ${code}` };
    }
    if (res.status === 429 || res.status >= 500) return { retry: true, error: speechError('Tencent Cloud is busy, try again in a moment', 503), reason: `http ${res.status}` };
    try { answer = await res.json(); } catch { return timedOut() ? tooLong() : unavailable(`http ${res.status}, answer is not json`); }
    const response = answer && answer.Response;
    if (response && response.Error) return refusal(typeof response.Error.Code === 'string' ? response.Error.Code : 'none');
    if (res.status !== 200 || !response || typeof response.Audio !== 'string' || !response.Audio) return unavailable(`http ${res.status}, no audio`);
    return { audio: Buffer.from(response.Audio, 'base64') };
  }

  return {
    label: 'Tencent Cloud',
    noKey: () => speechError(NO_KEY, 409),
    credentials: owner => (keys ? keys(owner) : null),
    async call(credentials, { text, lang, voice: voiceId, speed, maxBytes }, context) {
      const chosen = VOICES[lang].voices.find(item => item.id === voiceId);
      const parts = splitText(text, LIMITS[lang]);
      if (!parts.length) return { error: speechError('Nothing to read', 400), reason: 'no parts' };
      const audio = new Array(parts.length);
      let next = 0;
      let failed = null;
      const worker = async () => {
        while (next < parts.length && !failed) {
          const index = next;
          next += 1;
          const body = {
            Text: parts[index], SessionId: crypto.randomUUID(), VoiceType: Number(voiceId), Codec: 'wav', SampleRate: chosen.sampleRate,
            Speed: SPEEDS[speed], PrimaryLanguage: lang === 'en-US' ? 2 : 1, ModelType: 1,
          };
          let result = await once(credentials, body, context);
          if (result.retry) {
            await wait(retryMs);
            result = await once(credentials, body, context);
          }
          if (result.error) { failed = failed || result; return; }
          audio[index] = result.audio;
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, parts.length) }, worker));
      // Each part was tried twice already.
      if (failed) return { ...failed, retry: false };
      try {
        return { audio: joinWav(audio.map(wav => ({ wav, speaker: 0 })), { sameGapMs: PART_GAP_MS, maxBytes }).wav };
      } catch (error) {
        return unavailable(`audio cannot be joined ${String(error && error.message).replace(/[^A-Za-z0-9_]/g, '').slice(0, 30)}`);
      }
    },
  };
}

module.exports = { ENDPOINT, VOICES, LIMITS, PARALLEL, NO_KEY, signedHeaders, splitText, tencentProvider };
