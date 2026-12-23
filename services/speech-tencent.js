// Tencent Cloud real-time speech recognition over WebSocket, the second engine of the voice input (services/speech.js):
// https://cloud.tencent.com/document/product/1093/48982. The server signs the address of one connection with the SecretKey of the Tencent Cloud
// key (kept once, in the COS settings: services/provider-keys.js); the browser opens it itself (public/js/voice-input.js), so the SecretKey never
// leaves the server and no audio passes through it. Nothing here logs or returns an address or an error that could hold the SecretKey.
const crypto = require('node:crypto');

const HOST = 'asr.cloud.tencent.com';
// The engine for the language setting. Auto and Chinese use the Chinese and English engine (it also covers English words inside Mandarin);
// the multi-language engine of the service does not recognize Chinese.
const LANGUAGE_MODELS = Object.freeze({ '': '16k_zh_en', zh: '16k_zh_en', en: '16k_en', ja: '16k_ja', ko: '16k_ko' });
const VALID_SECONDS = 60; // the address only has to survive the handshake; a connected session keeps running
const HOTWORD_WEIGHT = 10;
const MAX_HOTWORD_ENTRIES = 128;

const modelFor = (language, typed) => typed || LANGUAGE_MODELS[language] || LANGUAGE_MODELS[''];

// The stored hot word list (one clean comma list) in the service's form `word|weight,word|weight`. The service takes no spaces inside an entry, at
// most 30 characters (10 Chinese characters) each and 128 entries; an entry outside those limits is left out.
function hotwordList(hotwords) {
  const length = word => [...word].reduce((sum, char) => sum + (char.codePointAt(0) > 0x2e7f ? 3 : 1), 0);
  return String(hotwords || '').split(', ')
    .filter(word => word && !/[\s|]/.test(word) && length(word) <= 30)
    .slice(0, MAX_HOTWORD_ENTRIES)
    .map(word => `${word}|${HOTWORD_WEIGHT}`).join(',');
}

const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

// The signed address of one connection. `now` is in milliseconds. The signature is over the host, path and the parameters sorted by name with their
// raw values (no URL encoding), HMAC-SHA1 with the SecretKey, Base64; the values and the signature are URL encoded in the address.
function signedUrl({ appId, secretId, secretKey, model, hotwords, vocabularyId, noiseThreshold, now = Date.now(), nonce = crypto.randomInt(1, 2 ** 31), voiceId = crypto.randomUUID() }) {
  const timestamp = Math.floor(now / 1000);
  const params = {
    secretid: secretId, timestamp, expired: timestamp + VALID_SECONDS, nonce, engine_model_type: model, voice_id: voiceId,
    voice_format: 1, // PCM
    needvad: 1, // without it the service cuts the audio at 60 seconds
  };
  const list = hotwordList(hotwords);
  if (list) params.hotword_list = list;
  // An ID of an Alibaba Cloud hot word list (`vocab-...`) means nothing to Tencent Cloud, which would refuse the connection.
  if (vocabularyId && !vocabularyId.startsWith('vocab-')) params.hotword_id = vocabularyId;
  if (typeof noiseThreshold === 'number') params.noise_threshold = noiseThreshold;
  const names = Object.keys(params).sort();
  const path = `${HOST}/asr/v2/${appId}`;
  const signature = crypto.createHmac('sha1', secretKey).update(`${path}?${names.map(name => `${name}=${params[name]}`).join('&')}`).digest('base64');
  return `wss://${path}?${names.map(name => `${name}=${encode(params[name])}`).join('&')}&signature=${encode(signature)}`;
}

// The message of a failed answer (`code` not 0). The same table is in public/js/voice-input.js (test/speech.test.js keeps them equal).
function errorMessage(code, message) {
  const reason = String(message || '').slice(0, 200);
  if (code === 4002 && /permission|unauthorized|\bCAM\b|\u6743\u9650|\u672a\u6388\u6743/i.test(reason)) return 'The Tencent Cloud key has no permission for speech recognition: allow it in Tencent Cloud access management (a key limited to storage cannot use it)';
  if (code === 4002) return 'Tencent Cloud refused the key: check the SecretId, SecretKey and App ID';
  if (code === 4003) return 'Speech recognition is not enabled for this Tencent Cloud account: turn it on in the Tencent Cloud console';
  if (code === 4004 || code === 4005) return 'The Tencent Cloud account has no speech recognition quota left or is overdue';
  if (code === 4006) return 'Too many speech recognition connections at once; please retry later';
  return `Speech recognition failed: ${reason || `error ${code}`}`;
}

// The check of the settings page: opens the connection, reads the first answer and closes. Resolves with the code and message of that answer;
// rejects with { timeout } or nothing when there is no answer.
function firstAnswer(url, { WebSocketImpl = require('ws'), timeoutMs }) {
  return new Promise((resolve, reject) => {
    let socket;
    let done = false;
    const finish = (settle, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* not open */ }
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, { timeout: true }), timeoutMs);
    try { socket = new WebSocketImpl(url); } catch { finish(reject, {}); return; }
    socket.on('message', data => {
      let answer;
      try { answer = JSON.parse(String(data)); } catch { return; }
      if (answer && typeof answer.code === 'number') finish(resolve, answer);
    });
    socket.on('error', () => finish(reject, {}));
    socket.on('close', () => finish(reject, {}));
  });
}

module.exports = { HOST, LANGUAGE_MODELS, VALID_SECONDS, modelFor, hotwordList, signedUrl, errorMessage, firstAnswer };
