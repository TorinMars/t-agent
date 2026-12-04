const crypto = require('crypto');
const { OssImageError } = require('./oss-images');

// "Test upload" of the upload card ("Test upload" in docs/design/page-files-and-settings.md): with the settings as typed (saved or not) the server
// writes one tiny object under `<prefix>t-agent-test/`, reads it back and deletes it, and says which step failed: `credentials`, `bucket` (the bucket
// or its region) or `object` (the write, the read or the delete). The fourth check, the bucket's CORS rule, is a browser rule: on success the answer
// carries a signed form for one more tiny object that the page posts straight to the bucket the way a real upload does; `finish` then deletes it.
// The secret is used only inside the client; no answer and no log line holds it, and an error from OSS is reduced to its step.
const CAPABILITY = 'oss:test-upload';
const FOLDER = 't-agent-test/';
const BODY = 'T-Agent upload test\n';
const WINDOW_MS = 60 * 1000;
const MAX_TESTS = 6; // per person and minute
const PENDING_MS = 2 * 60 * 1000;
const CREDENTIAL_CODES = new Set(['InvalidAccessKeyId', 'InvalidSecretId', 'SignatureDoesNotMatch', 'AccessKeyDisabled', 'SecurityTokenExpired', 'InvalidSecurityToken', 'MalformedAccessKeyId']);
const BUCKET_CODES = new Set(['NoSuchBucket', 'PermanentRedirect', 'InvalidBucketName', 'AccessDenied.Region', 'BucketRegionMismatch']);
const BUCKET_NETWORK = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ConnectionTimeoutError|ConnectionError|ResponseTimeoutError)$/;

// The step an OSS error belongs to. An error that names nothing known is the object step (a missing permission, a locked object).
function stepOf(error) {
  const code = String((error && (error.code || error.name)) || '');
  if (CREDENTIAL_CODES.has(code)) return 'credentials';
  if (BUCKET_CODES.has(code) || BUCKET_NETWORK.test(code)) return 'bucket';
  return 'object';
}

// `createClient` replaces the clients of both services in tests; without it the client of the service the settings name is used (images.clientFor).
function createOssTester({ images, createClient, now = Date.now, setTimer = setTimeout }) {
  const recent = new Map(); // owner -> times of the latest tests
  const pending = new Map(); // token -> { owner, client, key }
  const limited = owner => {
    const at = now();
    const times = (recent.get(owner) || []).filter(time => at - time < WINDOW_MS);
    if (times.length >= MAX_TESTS) { recent.set(owner, times); return true; }
    times.push(at);
    recent.set(owner, times);
    return false;
  };
  const drop = async token => {
    const entry = pending.get(token);
    if (!entry) return;
    pending.delete(token);
    try { await entry.client.delete(entry.key); } catch { /* best effort: one tiny object is left at worst */ }
  };
  return {
    CAPABILITY,
    // body: the settings as typed. Resolves { ok: true, cors: { host, fields, token } } or { ok: false, step }.
    async test(owner, body) {
      const config = images.settingsForTest(owner, body); // a 400 for a field that Save would refuse; nothing is stored
      if (limited(owner)) throw new OssImageError('Too many upload tests. Wait a minute and try again', 429);
      const client = createClient ? createClient({ region: config.region, bucket: config.bucket, accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret, secure: true, authorizationV4: true }) : images.clientFor(config);
      const key = `${config.prefix}${FOLDER}${crypto.randomUUID()}.txt`;
      let written = false;
      try {
        await client.put(key, Buffer.from(BODY), { headers: { 'Content-Type': 'text/plain' } });
        written = true;
        const read = await client.get(key);
        if (!read || Buffer.from(read.content || '').toString() !== BODY) { await cleanup(); return { ok: false, step: 'object' }; }
      } catch (error) { await cleanup(); return { ok: false, step: stepOf(error) }; }
      try { await client.delete(key); written = false; } catch { return { ok: false, step: 'object' }; }
      let signed;
      try { signed = await images.signTest(config, { kind: 'file', type: 'text/plain', size: 1, name: 'cors-check.txt' }, FOLDER); }
      catch { return { ok: false, step: 'bucket' }; }
      const token = crypto.randomBytes(16).toString('hex');
      pending.set(token, { owner, client, key: signed.key });
      const timer = setTimer(() => { void drop(token); }, PENDING_MS);
      if (timer && timer.unref) timer.unref();
      return { ok: true, cors: { host: signed.host, fields: signed.fields, token }, service: signed.service };
      async function cleanup() { if (written) { try { await client.delete(key); } catch { /* best effort */ } } }
    },
    // After the page's own POST (it succeeded or not): remove the object it may have written.
    async finish(owner, token) {
      const entry = typeof token === 'string' ? pending.get(token) : null;
      if (entry && entry.owner === owner) await drop(token);
      return { ok: true };
    },
  };
}

module.exports = { CAPABILITY, createOssTester, stepOf };
