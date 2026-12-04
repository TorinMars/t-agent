// A small client of Tencent Cloud COS ("Tencent Cloud COS" in docs/design/upload-oss.md), shaped like the part of the `ali-oss` client that services/oss-files.js and
// services/oss-test.js call, so the same code serves either storage service:
//   list(query) -> { objects: [{ name, size, lastModified, etag, storageClass }], prefixes, nextMarker, isTruncated }
//   head(key) -> { res: { headers }, meta }                get(key) -> { content, res }        getStream(key) -> { stream, res }
//   put(key, buffer, { headers })                          putStream(key, stream, { contentLength, headers })
//   copy(dst, src, { headers, meta }) -> { data: { etag } } delete(key)                         deleteMulti(keys) -> { deleted: [{ Key }] }
//   signatureUrlV4(method, seconds, {}, key) -> a signed GET or HEAD address (the name is ali-oss's; the signature is COS's "sha1" one)
// Why not the official SDK: it brings a deprecated HTTP library and some forty packages for what is a handful of signed requests. Requests are signed as the
// COS documentation "Request signature" describes (HMAC-SHA1 over the SHA1 of method, path, parameters and headers; the same steps as the official SDK's
// `getAuth`), `Host` always signed. Node built-ins only. The secret key is used inside this module: no error, answer or log line holds it, and an error carries
// only COS's error code (`error.code`, letters and digits) and the HTTP status (`error.status`).
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream');

const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const encodeKey = key => String(key).split('/').map(encode).join('/');
const sha1 = value => crypto.createHash('sha1').update(value).digest('hex');
const hmac = (key, value) => crypto.createHmac('sha1', key).update(value).digest('hex');

const hostOf = (bucket, region) => `${bucket}.cos.${region}.myqcloud.com`;

// "k=v&k=v", keys lower-cased and sorted, values percent-encoded: the form both the query parameters and the headers take in the string that is signed.
function canonical(entries, lower = true) {
  return Object.keys(entries)
    .map(name => [encode(lower ? name.toLowerCase() : name), encode(entries[name] === undefined || entries[name] === null ? '' : String(entries[name]))])
    .sort((a, b) => (a[0] === b[0] ? 0 : a[0] > b[0] ? 1 : -1))
    .map(([name, value]) => `${name}=${value}`).join('&');
}

// The signature parameters of a request. `keyTime`: "start;end" in seconds. Only `host` and the `x-cos-*` headers are signed.
function signParts({ secretId, secretKey, method, pathname, query = {}, headers = {}, keyTime }) {
  const signed = {};
  for (const [name, value] of Object.entries(headers)) if (/^(host|x-cos-)/i.test(name)) signed[name] = value;
  const signKey = hmac(secretKey, keyTime);
  const format = [method.toLowerCase(), pathname, canonical(query), canonical(signed), ''].join('\n');
  const stringToSign = ['sha1', keyTime, sha1(Buffer.from(format, 'utf8')), ''].join('\n');
  return {
    'q-sign-algorithm': 'sha1', 'q-ak': secretId, 'q-sign-time': keyTime, 'q-key-time': keyTime,
    'q-header-list': Object.keys(signed).map(name => encode(name).toLowerCase()).sort().join(';'),
    'q-url-param-list': Object.keys(query).map(name => encode(name).toLowerCase()).sort().join(';'),
    'q-signature': hmac(signKey, stringToSign),
  };
}
const asString = parts => Object.entries(parts).map(([name, value]) => `${name}=${value}`).join('&');

// The signature of a browser form POST's policy: SHA1 of the policy text (the JSON, not its Base64), signed with the key of the time window.
function signPostPolicy(secretKey, keyTime, policyText) {
  return hmac(hmac(secretKey, keyTime), sha1(policyText));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = text => String(text).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
  if (entity[0] === '#') {
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
  }
  return ENTITIES[entity.toLowerCase()];
});
const escapeXml = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]));
// The inner text of every `<name>...</name>` (COS answers are flat and regular; no attribute is used).
const elements = (xml, name) => [...String(xml).matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map(match => match[1]);
const first = (xml, name) => { const found = elements(xml, name)[0]; return found === undefined ? undefined : unescapeXml(found); };
const decodeUrl = value => { try { return decodeURIComponent(value); } catch { return value; } };

function errorFrom(status, body) {
  const code = /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(first(body, 'Code') || '') ? first(body, 'Code') : null;
  const error = new Error(code ? `The COS request failed (${code})` : `The COS request failed (HTTP ${status})`);
  error.code = code || (status === 404 ? 'NoSuchKey' : null);
  error.status = status;
  return error;
}

function createCosClient({ region, bucket, accessKeyId, accessKeySecret, endpoint = '', now = () => Date.now() } = {}) {
  const host = hostOf(bucket, region);
  // `endpoint` is for tests only: where to connect, while `Host` stays the real one (it is what is signed).
  const target = endpoint ? new URL(endpoint) : null;

  const window = seconds => { const start = Math.round(now() / 1000) - 1; return `${start};${start + seconds}`; };

  function send({ method, key = '', query = {}, headers = {}, body = null, stream = null, timeout = 30_000 }) {
    return new Promise((resolve, reject) => {
      const pathname = key ? `/${key}` : '/';
      const all = { Host: host, ...headers };
      const authorization = asString(signParts({ secretId: accessKeyId, secretKey: accessKeySecret, method, pathname, query, headers: all, keyTime: window(900) }));
      const search = canonical(query, false);
      const options = {
        method, path: `${key ? `/${encodeKey(key)}` : '/'}${search ? `?${search}` : ''}`, timeout,
        headers: { ...all, Authorization: authorization, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
        ...(target ? { hostname: target.hostname, port: target.port } : { hostname: host }),
      };
      const request = (target && target.protocol === 'http:' ? http : https).request(options, response => resolve(response));
      request.on('timeout', () => request.destroy(Object.assign(new Error('The COS request timed out'), { code: 'ConnectionTimeoutError' })));
      request.on('error', error => reject(Object.assign(new Error('The COS request could not be sent'), { code: /^[A-Z_]+$/.test(error.code || '') ? error.code : 'ConnectionError' })));
      if (stream) pipeline(stream, request, error => { if (error) request.destroy(error); });
      else request.end(body || undefined);
    });
  }
  const readAll = response => new Promise((resolve, reject) => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => resolve(Buffer.concat(chunks)));
    response.on('error', reject);
  });
  // The whole answer as { status, headers, body: Buffer }; a status of 300 and over is an error.
  async function call(input) {
    const response = await send(input);
    const body = await readAll(response);
    if (response.statusCode >= 300) throw errorFrom(response.statusCode, body.toString('utf8'));
    return { status: response.statusCode, headers: response.headers, body };
  }
  const metaOf = headers => Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith('x-cos-meta-')).map(([name, value]) => [name.slice('x-cos-meta-'.length), value]));

  return {
    host,

    async list(query = {}) {
      const params = { 'encoding-type': 'url' };
      for (const name of ['prefix', 'delimiter', 'marker', 'max-keys']) if (query[name] !== undefined && query[name] !== '') params[name] = query[name];
      const { body } = await call({ method: 'GET', query: params });
      const xml = body.toString('utf8');
      const objects = elements(xml, 'Contents').map(item => ({
        name: decodeUrl(first(item, 'Key') || ''), size: Number(first(item, 'Size')) || 0, lastModified: first(item, 'LastModified') || null,
        etag: first(item, 'ETag') || null, storageClass: first(item, 'StorageClass') || null,
      }));
      const prefixes = elements(xml, 'CommonPrefixes').map(item => decodeUrl(first(item, 'Prefix') || '')).filter(Boolean);
      const truncated = first(xml, 'IsTruncated') === 'true';
      // COS names the next marker only when a delimiter was used; otherwise the last key is where to go on.
      const named = first(xml, 'NextMarker');
      const nextMarker = truncated ? (named ? decodeUrl(named) : (objects.length ? objects[objects.length - 1].name : null)) : null;
      return { objects, prefixes, nextMarker, isTruncated: truncated };
    },

    async head(key) {
      const { headers } = await call({ method: 'HEAD', key });
      return { res: { headers }, meta: metaOf(headers) };
    },

    async get(key) {
      const { headers, body } = await call({ method: 'GET', key });
      return { content: body, res: { headers } };
    },

    async getStream(key, { timeout } = {}) {
      const response = await send({ method: 'GET', key, ...(timeout ? { timeout } : {}) });
      if (response.statusCode >= 300) throw errorFrom(response.statusCode, (await readAll(response)).toString('utf8'));
      return { stream: response, res: { headers: response.headers } };
    },

    async put(key, buffer, { headers = {} } = {}) {
      const response = await call({ method: 'PUT', key, headers: { 'Content-Type': 'application/octet-stream', ...headers }, body: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer) });
      return { res: { headers: response.headers } };
    },

    // COS needs the length of an upload. A stream of unknown length is kept in a temporary file first, and the file is removed afterwards.
    async putStream(key, stream, { contentLength, headers = {}, timeout } = {}) {
      let file = null;
      let source = stream;
      let length = contentLength;
      try {
        if (!Number.isSafeInteger(length)) {
          file = path.join(os.tmpdir(), `t-agent-cos-${crypto.randomUUID()}`);
          await new Promise((resolve, reject) => pipeline(stream, fs.createWriteStream(file, { mode: 0o600 }), error => (error ? reject(error) : resolve())));
          length = fs.statSync(file).size;
          source = fs.createReadStream(file);
        }
        const response = await send({ method: 'PUT', key, headers: { 'Content-Type': 'application/octet-stream', ...headers, 'Content-Length': String(length) }, stream: source, ...(timeout ? { timeout } : {}) });
        const body = await readAll(response);
        if (response.statusCode >= 300) throw errorFrom(response.statusCode, body.toString('utf8'));
        return { res: { headers: response.headers } };
      } finally { if (file) fs.rm(file, { force: true }, () => {}); }
    },

    // A copy inside the bucket. `headers` / `meta` (when given) replace the new object's own; without them COS copies the source's.
    async copy(dst, src, { headers = {}, meta = {} } = {}) {
      const replaced = Object.keys(headers).length > 0 || Object.keys(meta).length > 0;
      const extra = { 'x-cos-copy-source': `${host}/${encodeKey(src)}` };
      if (replaced) {
        extra['x-cos-metadata-directive'] = 'Replaced';
        Object.assign(extra, headers);
        for (const [name, value] of Object.entries(meta)) extra[`x-cos-meta-${name}`] = value;
      }
      const { body } = await call({ method: 'PUT', key: dst, headers: extra });
      return { data: { etag: first(body.toString('utf8'), 'ETag') || null } };
    },

    async delete(key) {
      await call({ method: 'DELETE', key });
      return {};
    },

    async deleteMulti(keys, { quiet = false } = {}) {
      const xml = `<Delete><Quiet>${quiet ? 'true' : 'false'}</Quiet>${keys.map(key => `<Object><Key>${escapeXml(key)}</Key></Object>`).join('')}</Delete>`;
      const payload = Buffer.from(xml, 'utf8');
      const { body } = await call({
        method: 'POST', query: { delete: '' }, body: payload,
        headers: { 'Content-Type': 'application/xml', 'Content-MD5': crypto.createHash('md5').update(payload).digest('base64') },
      });
      const answer = body.toString('utf8');
      return { deleted: elements(answer, 'Deleted').map(item => ({ Key: first(item, 'Key') })).filter(item => typeof item.Key === 'string') };
    },

    // A signed address that works until `seconds` have passed; only reads are signed (the caller checks the method).
    async signatureUrlV4(method, seconds, options, key) {
      const parts = signParts({ secretId: accessKeyId, secretKey: accessKeySecret, method, pathname: `/${key}`, query: {}, headers: { Host: host }, keyTime: window(seconds) });
      return `https://${host}/${encodeKey(key)}?${asString(parts)}`;
    },
  };
}

module.exports = { createCosClient, signPostPolicy, signParts, hostOf, encodeKey, encode };
