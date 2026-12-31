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
// Two storage services can be set up at the same time: 'oss' (Alibaba Cloud OSS) and 'cos' (Tencent Cloud COS). Each has its own region, bucket, keys,
// path prefix and public address, and one of them (`uploadProvider`, or none) is the one that uploads, share links and tcli use ("Two services side by
// side" in docs/design/upload-oss.md). The key fields keep their names for both: `accessKeyId` holds the SecretId and `accessKeySecret` the SecretKey of COS.
const PROVIDERS = { oss: 'OSS', cos: 'COS' };
const PROVIDER_IDS = Object.keys(PROVIDERS);
// A third choice of upload: `engine`, a computer of the person's own keeps the files (docs/design/upload-local.md). The stored value holds
// `engine: { instanceId, name, backup }`, which computer it is; it stays when the choice moves to a cloud service, so its files are still found.
const ENGINE = 'engine';
const FIELD_KEYS = ['region', 'bucket', 'accessKeyId', 'accessKeySecret', 'prefix', 'publicBaseUrl'];
const emptyService = () => ({ region: '', bucket: '', accessKeyId: '', accessKeySecret: '', prefix: 'terminal-images/', publicBaseUrl: '' });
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
// The settings of one service as typed, checked the way Save checks them (the secret kept from `old`, the saved settings of that same service, when the
// field is empty). Nothing is stored. Whether the service is the one used for upload is not part of it (`uploadProvider`).
function normalize(old, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OssImageError('Invalid OSS configuration');
  if (body.provider !== undefined && (typeof body.provider !== 'string' || !Object.hasOwn(PROVIDERS, body.provider))) throw new OssImageError('Invalid storage service');
  const provider = body.provider || 'oss';
  const next = {
    provider, region: text(body.region), bucket: text(body.bucket),
    accessKeyId: text(body.accessKeyId), accessKeySecret: text(body.accessKeySecret) || old.accessKeySecret || '',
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
// ---- The stored value ----
// Stored (one encrypted `oss-images:<owner>` row, and the value that travels in the sync group `oss`):
//   { enabled, provider, region, bucket, accessKeyId, accessKeySecret, prefix, publicBaseUrl,   // the OLD shape: what an older engine reads
//     uploadProvider: 'oss' | 'cos' | '', providers: { oss: { ...six fields }, cos: { ...six fields } } }
// The top-level fields mirror the service used for upload (`provider` = `uploadProvider`, `enabled` = there is one); while upload is off they mirror the
// service the person set up last. `providers` is what this version reads; an old value (no `providers`) is the setting of its `provider`.
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasKeys = config => Boolean(config.region || config.bucket || config.accessKeyId || config.accessKeySecret);
const isComplete = config => Boolean(config.region && config.bucket && config.accessKeyId && config.accessKeySecret);
const pickFields = source => Object.fromEntries(FIELD_KEYS.map(key => [key, typeof source[key] === 'string' ? source[key] : emptyService()[key]]));
// The two services and the upload choice of any stored value, old or new: { upload, mirror, providers }. An upload provider whose settings are not
// complete cannot upload, so it counts as none.
function fromStored(stored) {
  const state = { upload: '', mirror: 'oss', providers: { oss: emptyService(), cos: emptyService() }, engine: null };
  if (!isObject(stored)) return state;
  state.engine = engineOf(stored.engine);
  if (isObject(stored.providers)) {
    for (const id of PROVIDER_IDS) if (isObject(stored.providers[id])) state.providers[id] = pickFields(stored.providers[id]);
    state.upload = PROVIDER_IDS.includes(stored.uploadProvider) || (stored.uploadProvider === ENGINE && state.engine) ? stored.uploadProvider : '';
    state.mirror = stored.provider === 'cos' ? 'cos' : 'oss'; // a setting made before COS existed has no provider
  } else {
    const id = stored.provider === 'cos' ? 'cos' : 'oss';
    state.providers[id] = pickFields(stored);
    state.mirror = id;
    state.upload = stored.enabled === true ? id : '';
  }
  if (PROVIDER_IDS.includes(state.upload) && !isComplete(state.providers[state.upload])) state.upload = '';
  return state;
}
function engineOf(value) {
  if (!isObject(value) || typeof value.instanceId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(value.instanceId)) return null;
  return { instanceId: value.instanceId, name: text(value.name).slice(0, 60), backup: value.backup !== false };
}
// The mirror: the upload service, else the one last used while upload is off (and still has settings), else the other one if it has some.
function mirrorOf(state) {
  if (PROVIDER_IDS.includes(state.upload)) return state.upload;
  if (hasKeys(state.providers[state.mirror])) return state.mirror;
  return PROVIDER_IDS.find(id => hasKeys(state.providers[id])) || state.mirror;
}
// The value to store, or null when nothing is set up and nothing is on.
function toStored(state) {
  if (!state.upload && !state.engine && !PROVIDER_IDS.some(id => hasKeys(state.providers[id]))) return null;
  const provider = mirrorOf(state);
  return {
    // An engine of an older version reads the old fields: with a computer as the choice it sees upload turned off.
    enabled: PROVIDER_IDS.includes(state.upload), provider, ...state.providers[provider], uploadProvider: state.upload, engine: state.engine,
    providers: { oss: { ...state.providers.oss }, cos: { ...state.providers.cos } },
  };
}
// A value from a linked device. A new-shape value replaces ours (the sync keeps the newer value of a group, as for every group). An old-shape value
// (an engine of an older version, one service) is only the setting of ITS service: the other service here stays, and the upload choice follows the
// old engine's `enabled` ("Two services side by side" in docs/design/upload-oss.md).
function mergeIncoming(current, incoming) {
  if (!isObject(incoming)) return fromStored(null);
  if (isObject(incoming.providers)) {
    const next = fromStored(incoming);
    // An engine that does not know the computer choice drops it when it saves: the choice and the computer stay here, unless it turned a
    // cloud service on.
    if (!('engine' in incoming)) {
      next.engine = current.engine;
      if (!next.upload && current.upload === ENGINE) next.upload = ENGINE;
    }
    return next;
  }
  const old = fromStored(incoming);
  const merged = { ...current, providers: { ...current.providers }, mirror: old.mirror };
  merged.providers[old.mirror] = old.providers[old.mirror];
  // The old engine has one service: upload is that one, or off (which, with a computer as the choice, is all it could see).
  merged.upload = old.upload || (current.upload === ENGINE ? ENGINE : '');
  return merged;
}
// The service a request body names ('oss' when it names none or something unknown; `normalize` refuses the unknown).
const serviceOf = body => (body && typeof body.provider === 'string' && Object.hasOwn(PROVIDERS, body.provider) ? body.provider : 'oss');
const publicService = config => { const { accessKeySecret, ...visible } = config; return { ...visible, hasAccessKeySecret: Boolean(accessKeySecret) }; };

function createOssImages({
  db, sessionSecret, createClient = options => new OSS(options), createCos = options => createCosClient(options),
  identity = () => require('./engine-identity').getEngineIdentity(),
}) {
  // The client of the service the settings name; both answer the calls of services/oss-files.js and services/oss-test.js.
  const clientFor = config => (config.provider === 'cos'
    ? createCos({ region: config.region, bucket: config.bucket, accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret })
    : createClient({ region: config.region, bucket: config.bucket, accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret, secure: true, authorizationV4: true }));
  const key = owner => `oss-images:${owner}`;
  const loadServices = owner => {
    const row = db.prepare('SELECT value FROM system_state WHERE key = ?').get(key(owner));
    return row ? fromStored(JSON.parse(decryptToken(row.value, sessionSecret))) : fromStored(null);
  };
  function storeServices(owner, state) {
    const stored = toStored(state);
    if (stored) {
      db.prepare(`INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(key(owner), encryptToken(JSON.stringify(stored), sessionSecret));
    } else db.prepare('DELETE FROM system_state WHERE key = ?').run(key(owner));
    syncStore.settingChanged(SYNC_GROUP);
  }
  // The service used for upload (or the mirror one, with `enabled: false`), as one flat setting: what signing and the clients of tcli work with.
  function read(owner) {
    const state = loadServices(owner);
    const provider = mirrorOf(state);
    // With a computer as the choice the bucket stays usable (tcli, the backup) when its settings are complete.
    const enabled = state.upload === ENGINE ? isComplete(state.providers[provider]) : Boolean(state.upload);
    return { enabled, provider, ...state.providers[provider] };
  }
  // What the page gets: both services, their secrets reduced to a flag, the upload choice, and the old flat fields of the mirror service.
  function safe(state) {
    const provider = mirrorOf(state);
    return {
      ...publicService({ enabled: PROVIDER_IDS.includes(state.upload), provider, ...state.providers[provider] }), uploadProvider: state.upload,
      engine: state.engine,
      providers: { oss: publicService(state.providers.oss), cos: publicService(state.providers.cos) },
    };
  }
  const providerOf = value => {
    if (typeof value !== 'string' || !Object.hasOwn(PROVIDERS, value)) throw new OssImageError('Invalid storage service');
    return value;
  };
  return {
    getConfig(owner) { return safe(loadServices(owner)); },
    // Whether upload is set up here (a cloud service or a computer): the routes that may send the call to a linked service ask this.
    isConfigured(owner) { return Boolean(loadServices(owner).upload); },
    // Whether this engine can sign an upload for another one, and whether `tcli oss` has a bucket of its own to work on.
    canSign(owner) { return PROVIDER_IDS.includes(loadServices(owner).upload); },
    hasBucket(owner) { return read(owner).enabled; },
    usesEngine(owner) { return loadServices(owner).upload === ENGINE; },
    // The computer that keeps files: { instanceId, name, backup, active } (`active`: new uploads go to it), or null.
    getEngineChoice(owner) {
      const state = loadServices(owner);
      return state.engine ? { ...state.engine, active: state.upload === ENGINE } : null;
    },
    setEngineBackup(owner, on) {
      const state = loadServices(owner);
      if (!state.engine) throw new OssImageError('Store files on a computer first');
      state.engine.backup = Boolean(on);
      storeServices(owner, state);
      return safe(state);
    },
    // A client for every service with complete settings, the one last used first: { client, provider, prefix }.
    bucketClients(owner) {
      const state = loadServices(owner);
      const first = mirrorOf(state);
      return [first, ...PROVIDER_IDS.filter(id => id !== first)].filter(id => isComplete(state.providers[id]))
        .map(id => ({ client: clientFor({ provider: id, ...state.providers[id] }), provider: id, prefix: state.providers[id].prefix }));
    },
    // The addresses under which the files of the upload prefix are linked: each service's own host and public address.
    linkBases(owner) {
      const state = loadServices(owner);
      return PROVIDER_IDS.flatMap(id => {
        const { region, bucket, prefix, publicBaseUrl } = state.providers[id];
        const bases = region && bucket ? [`https://${bucket}.${id === 'cos' ? `cos.${region}.myqcloud.com` : `${region}.aliyuncs.com`}`] : [];
        if (publicBaseUrl) bases.push(publicBaseUrl);
        return bases.map(base => `${base}/${prefix}`);
      });
    },
    // For services/oss-files.js: a client of the bucket used for upload, or null when upload is not enabled. The secret stays inside the client;
    // what is returned next to it holds none.
    openClient(owner) {
      const config = read(owner);
      if (!config.enabled) return null;
      const client = clientFor(config);
      return { client, provider: config.provider, region: config.region, bucket: config.bucket, prefix: config.prefix, publicBaseUrl: config.publicBaseUrl };
    },
    // Saves the settings of ONE service (`body.provider`, 'oss' when absent) and leaves the other one alone. `body.enabled`: true makes it the upload
    // service (the other one is off then), false turns upload off when it was the upload service, absent leaves the choice as it is.
    saveConfig(owner, body) {
      const state = loadServices(owner);
      const { provider, ...fields } = normalize(state.providers[serviceOf(body)], body);
      state.providers[provider] = fields;
      state.mirror = provider;
      if (body.enabled === true) state.upload = provider;
      else if (body.enabled === false && state.upload === provider) state.upload = '';
      storeServices(owner, state);
      return safe(state);
    },
    // Which service uploads: 'oss', 'cos', 'engine' (this computer keeps the files) or '' (none). A cloud service can be chosen only with
    // complete saved settings.
    setUploadProvider(owner, value) {
      const state = loadServices(owner);
      if (value === ENGINE) {
        const { engine_id: instanceId, name } = identity();
        state.engine = engineOf({ instanceId, name, backup: state.engine ? state.engine.backup : true });
      } else if (value !== '' && value !== null) {
        providerOf(value);
        if (!isComplete(state.providers[value])) throw new OssImageError('Save the settings of this storage service first');
      }
      state.upload = value || '';
      if (PROVIDER_IDS.includes(state.upload)) state.mirror = state.upload;
      storeServices(owner, state);
      return safe(state);
    },
    // Removes the settings of one service (upload turns off when it was that one), or of both when `provider` is absent.
    clearConfig(owner, provider) {
      const state = loadServices(owner);
      for (const id of provider === undefined || provider === null ? PROVIDER_IDS : [providerOf(provider)]) {
        state.providers[id] = emptyService();
        if (state.upload === id) state.upload = '';
      }
      storeServices(owner, state);
      return safe(state);
    },
    // The browser uploads the file straight to OSS with a form POST; this only signs what that POST may contain (one object key, one
    // content type, one content disposition, exactly the announced size, valid for a few minutes), so the AccessKey secret never leaves
    // the server and the bytes never pass through it. An image ({ type, size }, its type read from its first bytes by the browser) is
    // shown inline; any other file ({ kind: 'file', type, size, name }) is always a download (attachment) under its original name.
    async signUpload(owner, body) {
      const config = read(owner);
      if (!config.enabled || loadServices(owner).upload === ENGINE) throw new OssImageError('OSS upload is not enabled yet');
      return signFor(config, body, {});
    },
    // The settings as typed (not stored, the saved secret kept when the field is empty) for the "Test upload" check (services/oss-test.js).
    settingsForTest(owner, body) { return normalize(loadServices(owner).providers[serviceOf(body)], body); },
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
// The stored value as it is kept (old fields and `providers`), also for a row an older version wrote: it is read as the setting of its service.
const exportForSync = ({ db, sessionSecret }, owner) => {
  const stored = syncStore.readState(db, `oss-images:${owner}`, sessionSecret);
  return stored === null ? null : toStored(fromStored(stored));
};
const importFromSync = ({ db, sessionSecret }, owner, value) => {
  const incoming = syncStore.objectOrNull(value);
  const current = fromStored(syncStore.readState(db, `oss-images:${owner}`, sessionSecret));
  // "Delete settings" removes the cloud services; which computer keeps the files stays.
  if (incoming === null) return syncStore.writeState(db, `oss-images:${owner}`, current.engine ? toStored({ ...fromStored(null), engine: current.engine, upload: current.upload === ENGINE ? ENGINE : '' }) : null, sessionSecret);
  return syncStore.writeState(db, `oss-images:${owner}`, toStored(mergeIncoming(current, incoming)), sessionSecret);
};

// Whether what is kept here holds the computer choice the peer's value lacks (an older engine): the merge then goes back as a new version.
const aheadFromSync = ({ db, sessionSecret }, owner, value) => {
  if (!isObject(value) || 'engine' in value) return false;
  return Boolean(fromStored(syncStore.readState(db, `oss-images:${owner}`, sessionSecret)).engine);
};

module.exports = { aheadFromSync, ENGINE, SYNC_GROUP, fromStored, toStored, exportForSync, importFromSync, createOssImages, OssImageError, MAX_IMAGE_BYTES, MAX_FILE_BYTES, ACTIVE_TYPE, signPolicy, fileName, fileType, attachment };
