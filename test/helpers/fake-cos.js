// A fake Tencent Cloud COS for the tests: a real HTTP server in memory that answers the requests of services/cos-client.js with COS's XML, and checks every
// signature with its own code (written from the COS "Request signature" document, not shared with the client), so a wrong signature is refused like COS does.
// Never talks to Tencent.
const http = require('node:http');
const crypto = require('node:crypto');

const SECRET_ID = 'AKIDtest-id-1234';
const SECRET_KEY = 'SECRET-key-never-shown-77aa';
const BUCKET = 'images-1250000000';
const REGION = 'ap-guangzhou';
const HOST = `${BUCKET}.cos.${REGION}.myqcloud.com`;

const enc = value => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const sha1 = value => crypto.createHash('sha1').update(value).digest('hex');
const hmac = (key, value) => crypto.createHmac('sha1', key).update(value).digest('hex');
const xmlEscape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Verifies a signature of the form `q-sign-algorithm=...&q-signature=...` for one request: returns '' when good, else a COS error code.
function check({ authorization, method, pathname, query, headers, secretId = SECRET_ID, secretKey = SECRET_KEY, now = Date.now() }) {
  const parts = Object.fromEntries(String(authorization || '').split('&').map(item => { const at = item.indexOf('='); return [item.slice(0, at), item.slice(at + 1)]; }));
  if (parts['q-ak'] !== secretId) return 'InvalidAccessKeyId';
  const [start, end] = String(parts['q-sign-time'] || '').split(';').map(Number);
  if (!(start <= now / 1000 && now / 1000 <= end)) return 'RequestTimeTooSkewed';
  const listed = (parts['q-header-list'] || '').split(';').filter(Boolean);
  const queryListed = (parts['q-url-param-list'] || '').split(';').filter(Boolean);
  const pairs = (names, source) => names.sort().map(name => {
    const found = Object.keys(source).find(candidate => enc(candidate).toLowerCase() === name);
    return `${name}=${enc(source[found] === undefined ? '' : String(source[found]))}`;
  }).join('&');
  const format = [method.toLowerCase(), pathname, pairs(queryListed, query), pairs(listed, headers), ''].join('\n');
  const stringToSign = ['sha1', parts['q-sign-time'], sha1(format), ''].join('\n');
  return hmac(hmac(secretKey, parts['q-key-time']), stringToSign) === parts['q-signature'] ? '' : 'SignatureDoesNotMatch';
}

// The signature of a form POST's policy, by the document: HMAC(HMAC(secret, keyTime), SHA1(policy text)).
const postSignature = (secretKey, keyTime, policyText) => hmac(hmac(secretKey, keyTime), sha1(policyText));

async function createFakeCos({ now = () => Date.now() } = {}) {
  const objects = new Map(); // key -> { body, type, disposition, meta, etag }
  const calls = [];
  let failNext = null;
  const store = (key, body, { type = 'application/octet-stream', disposition = null, meta = {} } = {}) => {
    objects.set(key, { body, type, disposition, meta, etag: crypto.createHash('md5').update(body).digest('hex') });
  };
  const send = (response, status, body = '', headers = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/xml', ...headers });
    response.end(body);
  };
  const error = (response, status, code) => send(response, status, `<?xml version='1.0' encoding='utf-8' ?><Error><Code>${code}</Code><Message>fake, includes ${SECRET_ID}</Message></Error>`);
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url, 'http://x');
      const query = Object.fromEntries(url.searchParams.entries());
      const pathname = decodeURIComponent(url.pathname);
      const key = pathname.slice(1);
      calls.push([request.method, key, { ...query }]);
      if (failNext) { const next = failNext; failNext = null; return error(response, next.status, next.code); }
      if (request.headers.host !== HOST) return error(response, 400, 'InvalidRequest');
      const wrong = check({ authorization: request.headers.authorization, method: request.method, pathname, query, headers: request.headers, now: now() });
      if (wrong) return error(response, 403, wrong);
      const object = objects.get(key);
      const headersOf = item => ({
        'content-length': String(item.body.length), 'content-type': item.type, etag: `"${item.etag}"`, 'last-modified': 'Thu, 12 Nov 2026 08:30:00 GMT',
        ...(item.disposition ? { 'content-disposition': item.disposition } : {}),
        ...Object.fromEntries(Object.entries(item.meta).map(([name, value]) => [`x-cos-meta-${name}`, value])),
      });
      if (request.method === 'GET' && !key) {
        const prefix = query.prefix || '';
        const max = Number(query['max-keys'] || 1000);
        const keys = [...objects.keys()].filter(name => name.startsWith(prefix) && (!query.marker || name > query.marker)).sort();
        const found = [];
        const folders = new Set();
        let truncated = false;
        let last = '';
        for (const name of keys) {
          const rest = name.slice(prefix.length);
          const cut = query.delimiter ? rest.indexOf(query.delimiter) : -1;
          const folder = cut >= 0 ? prefix + rest.slice(0, cut + 1) : null;
          if (folder ? folders.has(folder) : false) continue;
          if (found.length + folders.size >= max) { truncated = true; break; }
          if (folder) folders.add(folder); else found.push(name);
          last = folder || name;
        }
        const e = value => (query['encoding-type'] === 'url' ? enc(value) : xmlEscape(value));
        const xml = `<?xml version='1.0' encoding='utf-8' ?><ListBucketResult><Name>${BUCKET}</Name><Prefix>${e(prefix)}</Prefix><MaxKeys>${max}</MaxKeys>`
          + `<IsTruncated>${truncated}</IsTruncated>${truncated && query.delimiter ? `<NextMarker>${e(last)}</NextMarker>` : ''}`
          + found.map(name => `<Contents><Key>${e(name)}</Key><LastModified>2026-11-12T08:30:00.000Z</LastModified><ETag>&quot;${objects.get(name).etag}&quot;</ETag><Size>${objects.get(name).body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('')
          + [...folders].map(name => `<CommonPrefixes><Prefix>${e(name)}</Prefix></CommonPrefixes>`).join('') + '</ListBucketResult>';
        return send(response, 200, xml);
      }
      if (request.method === 'POST' && 'delete' in query) {
        if (crypto.createHash('md5').update(body).digest('base64') !== request.headers['content-md5']) return error(response, 400, 'InvalidDigest');
        const names = [...body.toString('utf8').matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map(match => match[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
        for (const name of names) objects.delete(name);
        return send(response, 200, `<DeleteResult>${names.map(name => `<Deleted><Key>${xmlEscape(name)}</Key></Deleted>`).join('')}</DeleteResult>`);
      }
      if (request.method === 'HEAD') {
        if (!object) { response.writeHead(404); return response.end(); }
        response.writeHead(200, headersOf(object));
        return response.end();
      }
      if (request.method === 'GET') {
        if (!object) return error(response, 404, 'NoSuchKey');
        response.writeHead(200, headersOf(object));
        return response.end(object.body);
      }
      if (request.method === 'PUT' && request.headers['x-cos-copy-source']) {
        const source = decodeURIComponent(request.headers['x-cos-copy-source'].slice(`${HOST}/`.length));
        const from = objects.get(source);
        if (!from) return error(response, 404, 'NoSuchKey');
        const replaced = request.headers['x-cos-metadata-directive'] === 'Replaced';
        store(key, from.body, replaced
          ? { type: request.headers['content-type'] || 'application/octet-stream', disposition: request.headers['content-disposition'] || null, meta: Object.fromEntries(Object.entries(request.headers).filter(([name]) => name.startsWith('x-cos-meta-')).map(([name, value]) => [name.slice(11), value])) }
          : { type: from.type, disposition: from.disposition, meta: from.meta });
        return send(response, 200, `<CopyObjectResult><ETag>&quot;${objects.get(key).etag}&quot;</ETag></CopyObjectResult>`);
      }
      if (request.method === 'PUT') {
        if (String(body.length) !== request.headers['content-length']) return error(response, 400, 'IncompleteBody');
        store(key, body, { type: request.headers['content-type'], disposition: request.headers['content-disposition'] || null });
        response.writeHead(200, { etag: `"${objects.get(key).etag}"` });
        return response.end();
      }
      if (request.method === 'DELETE') { objects.delete(key); response.writeHead(204); return response.end(); }
      return error(response, 405, 'MethodNotAllowed');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  return {
    endpoint, objects, calls, store, server,
    failNext(status, code) { failNext = { status, code }; },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
    // A client of the fake: the real module, connecting to the fake while signing for the real host.
    options: (extra = {}) => ({ region: REGION, bucket: BUCKET, accessKeyId: SECRET_ID, accessKeySecret: SECRET_KEY, endpoint, ...extra }),
  };
}

module.exports = { createFakeCos, check, postSignature, enc, SECRET_ID, SECRET_KEY, BUCKET, REGION, HOST };
