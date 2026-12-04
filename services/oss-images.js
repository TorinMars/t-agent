const crypto = require('crypto');
const OSS = require('ali-oss');
const { createCosClient, signPostPolicy } = require('./cos-client');
const { encryptToken, decryptToken } = require('../lib/token-crypto');
const syncStore = require('./settings-sync-store');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const LINK_SECONDS = 24 * 60 * 60;
class OssImageError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
// `provider`: 'oss' (Alibaba Cloud OSS, what every setting made before COS existed is) or 'cos' (Tencent Cloud COS). The key fields keep their names for both:
// `accessKeyId` holds the SecretId and `accessKeySecret` the SecretKey of COS ("Tencent Cloud COS" in docs/design/upload-oss.md).
const PROVIDERS = { oss: 'OSS', cos: 'COS' };
const defaults = () => ({ enabled: false, provider: 'oss', region: '', bucket: '', accessKeyId: '', accessKeySecret: '', prefix: 'terminal-images/', publicBaseUrl: '' });
const text = value => typeof value === 'string' ? value.trim() : '';
const controls = /[\x00-\x20\x7f]/;
function publicUrl(value) {
  if (!value) return '';
  try {
    if (typeof value !== 'string' || controls.test(value) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) throw Error();
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || value.includes('?') || value.includes('#') || value.includes('\\')) throw Error();
    return url.href.replace(/\/+$/, '');
  } catch { throw new OssImageError('The public address must be an HTTPS URL without credentials, query parameters or control characters'); }
}
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const POLICY_SECONDS = 5 * 60;
const FILE_NAME_CHARS = 200;
// Types a browser would run or render as a page from the bucket's domain (stored XSS): such a file is stored as plain bytes.
const ACTIVE_TYPE = /html|javascript|ecmascript|jscript|svg|css|xsl|flash|shockwave|[/+]xml$|^multipart\/|^message\//;
// The browser's type of a file that is not an image: kept when it is a plain, well-formed MIME type (no parameters) and harmless.
function fileType(value) {
  const mime = text(value).toLowerCase();
  if (mime.length > 127 || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime) || ACTIVE_TYPE.test(mime)) return 'application/octet-stream';
  return mime;
}
// The original file name for the download: no folders, no control, format or line separator characters (a right-to-left override could
// disguise the extension), no quotes or backslashes; at most FILE_NAME_CHARS characters, the extension kept.
function fileName(value) {
  let name = (typeof value === 'string' ? value : '').split(/[\\/]/).pop()
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}"\\]/gu, '').replace(/\s+/g, ' ').trim();
  if (/^\.+$/.test(name)) name = '';
  const chars = [...name];
  if (chars.length > FILE_NAME_CHARS) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? [...name.slice(dot)] : [];
    const keep = ext.length && ext.length <= 16 ? ext : [];
    name = chars.slice(0, FILE_NAME_CHARS - keep.length).join('').trim() + keep.join('');
  }
  return name || 'file';
}
// RFC 6266 with the RFC 5987 UTF-8 form: an ASCII fallback for old clients, and filename* with every byte outside attr-char percent-encoded.
function attachment(name) {
  const fallback = name.replace(/[^\x20-\x7e]|[%;]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
// A short, safe extension for the object key, so the link still says what the file is; the name itself is only in the disposition.
function keyExtension(name) {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return match ? `.${match[1].toLowerCase()}` : '';
}
// OSS signature V4 of a POST policy: a chain of HMAC-SHA256 keys derived from the secret, the day, the region and the service.
function signPolicy(accessKeySecret, day, region, encodedPolicy) {
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const key = ['oss', 'aliyun_v4_request'].reduce((current, part) => hmac(current, part), hmac(hmac(`aliyun_v4${accessKeySecret}`, day), region));
  return crypto.createHmac('sha256', key).update(encodedPolicy).digest('hex');
}
// The settings as typed, checked the way Save checks them (the secret kept from `old` when the field is empty). Nothing is stored.
function normalize(old, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OssImageError('Invalid OSS configuration');
  if (body.provider !== undefined && !Object.hasOwn(PROVIDERS, body.provider)) throw new OssImageError('Invalid storage service');
  const provider = body.provider || 'oss';
  const next = {
    enabled: body.enabled === true, provider, region: text(body.region), bucket: text(body.bucket),
    // The saved secret is kept only for the same service: a secret of one cloud is no use to the other.
    accessKeyId: text(body.accessKeyId), accessKeySecret: text(body.accessKeySecret) || (old.provider === provider ? old.accessKeySecret : ''),
    prefix: text(body.prefix).replace(/^\/+|\/+$/g, ''), publicBaseUrl: publicUrl(body.publicBaseUrl || ''),
  };
  if (provider === 'cos') {
    if (!/^[a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(next.region) || next.region.length > 40) throw new OssImageError('Invalid region format, e.g. ap-guangzhou');
    if (!/^[a-z0-9][a-z0-9-]*-\d{5,12}$/.test(next.bucket) || next.bucket.length > 60) throw new OssImageError('Invalid bucket name; a COS bucket name ends with its APPID, e.g. images-1250000000');
  } else {
    if (!/^oss-[a-z]{2,}(?:-[a-z0-9]+)+$/.test(next.region) || next.region.length > 80) throw new OssImageError('Invalid region format, e.g. oss-cn-hangzhou');
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(next.bucket)) throw new OssImageError('Invalid bucket name');
  }
  if (!next.accessKeyId || !next.accessKeySecret || controls.test(next.accessKeyId) || controls.test(next.accessKeySecret) || next.accessKeyId.length > 256 || next.accessKeySecret.length > 256) throw new OssImageError('Enter the AccessKey ID and secret');
  if (next.prefix.length > 256 || !/^[a-zA-Z0-9_\-/]*$/.test(next.prefix) || next.prefix.split('/').some(part => part === '..')) throw new OssImageError('The path prefix only supports letters, digits, underscores, hyphens and slashes');
  if (next.prefix) next.prefix += '/';
  return next;
}
function createOssImages({ db, sessionSecret, createClient = options => new OSS(options), createCos = options => createCosClient(options) }) {
  // The client of the service the settings name; both answer the calls of services/oss-files.js and services/oss-test.js.
  const clientFor = config => (config.provider === 'cos'
    ? createCos({ region: config.region, bucket: config.bucket, accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret })
    : createClient({ region: config.region, bucket: config.bucket, accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret, secure: true, authorizationV4: true }));
  const key = owner => `oss-images:${owner}`;
  function read(owner) {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(key(owner));
    if (!row) return defaults();
    const stored = JSON.parse(decryptToken(row.value, sessionSecret));
    return { ...defaults(), ...stored, provider: stored.provider === 'cos' ? 'cos' : 'oss' }; // a setting made before COS existed has no provider
  }
  function safe(config) {
    const { accessKeySecret, ...visible } = config;
    return { ...visible, hasAccessKeySecret: Boolean(accessKeySecret) };
  }
  return {
    getConfig(owner) { return safe(read(owner)); },
    // The condition `signUpload` refuses on, for the routes that may send the call to a linked service (services/linked-capabilities.js).
    isConfigured(owner) { return Boolean(read(owner).enabled); },
    // For services/oss-files.js: a client of the configured bucket, or null when upload is not enabled. The secret stays inside the client;
    // what is returned next to it holds none.
    openClient(owner) {
      const config = read(owner);
      if (!config.enabled) return null;
      const client = clientFor(config);
      return { client, provider: config.provider, region: config.region, bucket: config.bucket, prefix: config.prefix, publicBaseUrl: config.publicBaseUrl };
    },
    saveConfig(owner, body) {
      const next = normalize(read(owner), body);
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(key(owner), encryptToken(JSON.stringify(next), sessionSecret));
      syncStore.settingChanged(SYNC_GROUP);
      return safe(next);
    },
    clearConfig(owner) {
      db.prepare('DELETE FROM system_state WHERE key = ?').run(key(owner));
      syncStore.settingChanged(SYNC_GROUP);
      return safe(defaults());
    },
    // The browser uploads the file straight to OSS with a form POST; this only signs what that POST may contain (one object key, one
    // content type, one content disposition, exactly the announced size, valid for a few minutes), so the AccessKey secret never leaves
    // the server and the bytes never pass through it. An image ({ type, size }, its type read from its first bytes by the browser) is
    // shown inline; any other file ({ kind: 'file', type, size, name }) is always a download (attachment) under its original name.
    async signUpload(owner, body) {
      const config = read(owner);
      if (!config.enabled) throw new OssImageError('OSS upload is not enabled yet');
      return signFor(config, body, {});
    },
    // The settings as typed (not stored, the saved secret kept when the field is empty) for the "Test upload" check (services/oss-test.js).
    settingsForTest(owner, body) { return normalize(read(owner), body); },
    // A client for settings as typed ("Test upload").
    clientFor,
    // The same signing for those settings: `folder` puts the object under `<prefix><folder>`, and no download link is made.
    signTest(config, body, folder) { return signFor(config, body, { folder, noLink: true }); },
  };
  // The form of an OSS POST: the V4 policy with its credential scope.
  function ossForm(config, { now, expiration, objectKey, mime, disposition, size }) {
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20261026T120000Z
    const region = config.region.replace(/^oss-/, '');
    const credential = `${config.accessKeyId}/${stamp.slice(0, 8)}/${region}/oss/aliyun_v4_request`;
    const policy = {
      expiration,
      conditions: [
        { bucket: config.bucket }, { 'x-oss-signature-version': 'OSS4-HMAC-SHA256' }, { 'x-oss-credential': credential }, { 'x-oss-date': stamp },
        ['eq', '$key', objectKey], ['eq', '$Content-Type', mime], ['eq', '$Content-Disposition', disposition], ['eq', '$success_action_status', '200'],
        ['content-length-range', size, size],
      ],
    };
    const encoded = Buffer.from(JSON.stringify(policy)).toString('base64');
    return {
      host: `https://${config.bucket}.${config.region}.aliyuncs.com`,
      fields: {
        key: objectKey, 'Content-Type': mime, 'Content-Disposition': disposition, success_action_status: '200', policy: encoded,
        'x-oss-signature-version': 'OSS4-HMAC-SHA256', 'x-oss-credential': credential, 'x-oss-date': stamp,
        'x-oss-signature': signPolicy(config.accessKeySecret, stamp.slice(0, 8), region, encoded),
      },
    };
  }
  // The form of a COS POST: the policy names the signing window (`q-sign-time`) and the SecretId; the signature is over the policy text.
  function cosForm(config, { now, expiration, objectKey, mime, disposition, size }) {
    const start = Math.floor(now.getTime() / 1000) - 60; // a minute back, for a clock that runs slow
    const keyTime = `${start};${start + 60 + POLICY_SECONDS}`;
    const policy = {
      expiration,
      conditions: [
        { bucket: config.bucket }, { 'q-sign-algorithm': 'sha1' }, { 'q-ak': config.accessKeyId }, { 'q-sign-time': keyTime },
        ['eq', '$key', objectKey], ['eq', '$Content-Type', mime], ['eq', '$Content-Disposition', disposition], ['eq', '$success_action_status', '200'],
        ['content-length-range', size, size],
      ],
    };
    const policyText = JSON.stringify(policy);
    return {
      host: `https://${config.bucket}.cos.${config.region}.myqcloud.com`,
      fields: {
        key: objectKey, 'Content-Type': mime, 'Content-Disposition': disposition, success_action_status: '200', policy: Buffer.from(policyText).toString('base64'),
        'q-sign-algorithm': 'sha1', 'q-ak': config.accessKeyId, 'q-key-time': keyTime, 'q-signature': signPostPolicy(config.accessKeySecret, keyTime, policyText),
      },
    };
  }
  async function signFor(config, body, { folder = '', noLink = false }) {
      const size = body && body.size;
      const isFile = Boolean(body && body.kind === 'file');
      let mime;
      let disposition;
      let extension;
      if (isFile) {
        if (!Number.isSafeInteger(size) || size <= 0) throw new OssImageError('The file is empty');
        if (size > MAX_FILE_BYTES) throw new OssImageError('The file cannot exceed 100 MiB', 413);
        const name = fileName(body.name);
        mime = fileType(body.type);
        disposition = attachment(name);
        extension = keyExtension(name);
      } else {
        mime = text(body && body.type).toLowerCase();
        if (!IMAGE_TYPES[mime]) throw new OssImageError('Only PNG, JPEG, GIF and WebP images are supported', 415);
        if (!Number.isSafeInteger(size) || size <= 0) throw new OssImageError('The image is empty');
        if (size > MAX_IMAGE_BYTES) throw new OssImageError('The image cannot exceed 10 MiB', 413);
        disposition = 'inline';
        extension = `.${IMAGE_TYPES[mime]}`;
      }
      const now = new Date();
      const objectKey = `${config.prefix}${folder}${now.toISOString().slice(0, 10)}/${crypto.randomUUID()}${extension}`;
      const expiration = new Date(now.getTime() + POLICY_SECONDS * 1000).toISOString();
      const form = config.provider === 'cos'
        ? cosForm(config, { now, expiration, objectKey, mime, disposition, size })
        : ossForm(config, { now, expiration, objectKey, mime, disposition, size });
      const { host, fields } = form;
      const service = PROVIDERS[config.provider];
      if (noLink) return { host, fields, key: objectKey, service };
      try {
        if (config.publicBaseUrl) return { host, fields, service, url: `${config.publicBaseUrl}/${objectKey}`, expiresAt: null };
        const client = clientFor(config);
        const url = await client.signatureUrlV4('GET', LINK_SECONDS, {}, objectKey);
        if (new URL(url).protocol !== 'https:' || controls.test(url)) throw Error('Invalid download URL');
        return { host, fields, service, url, expiresAt: new Date(Date.now() + LINK_SECONDS * 1000).toISOString() };
      } catch { throw new OssImageError('Could not prepare the OSS upload; check the configuration', 502); }
  }
}
// Settings sync across linked devices (services/settings-sync.js): the whole stored configuration, the AccessKey secret included, or null. Only the
// sync calls these, and it sends the value encrypted; a page never gets it.
const SYNC_GROUP = 'oss';
const exportForSync = ({ db, sessionSecret }, owner) => syncStore.readState(db, `oss-images:${owner}`, sessionSecret);
const importFromSync = ({ db, sessionSecret }, owner, value) => syncStore.writeState(db, `oss-images:${owner}`, syncStore.objectOrNull(value), sessionSecret);

module.exports = { SYNC_GROUP, exportForSync, importFromSync, createOssImages, OssImageError, MAX_IMAGE_BYTES, MAX_FILE_BYTES, ACTIVE_TYPE, signPolicy, fileName, fileType, attachment };
