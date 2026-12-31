// Uploads an image or any other file from the browser straight to Alibaba Cloud OSS or Tencent Cloud COS (a form POST, whichever the settings name: `policy.service`), used by the page's upload button.
// The Client only signs what the upload may contain (POST /api/oss/upload-policy); the bytes never pass through it and the AccessKey
// secret never reaches the browser. The bucket needs a CORS rule that allows POST from this page's origin.
// An image (PNG, JPEG, GIF, WebP, told from its first bytes) is shown inline, up to 10 MiB; any other file is a download (attachment)
// under its original name, up to 100 MiB.
// A file up to 32 MiB is read into memory first and sent from there: the size the policy signs is then the size of the bytes that go up, whatever
// the picker (an Android content provider, a cloud gallery) reported. A rejected upload says why: `explain` turns the XML error into a sentence
// ("Why a rejected upload is explained" in docs/design/upload-oss.md).
const OssDirect = (() => {
  const MAX_BYTES = 10 * 1024 * 1024;
  const MAX_FILE_BYTES = 100 * 1024 * 1024;
  const MEMORY_BYTES = 32 * 1024 * 1024; // up to this size a picked file is read into memory before it is signed and sent
  const NAME_CHARS = 255; // the server keeps at most 200; this only keeps the request small
  const TIMEOUT_MS = 120000;
  const ENGINE_TIMEOUT_MS = 15 * 60000; // the whole upload, which may go on to another computer
  const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));
  const same = (bytes, pattern) => pattern.every((value, index) => bytes[index] === value);

  // The type from the first bytes of the file: the picker's and the clipboard's `file.type` come from the name or the source app.
  async function sniff(file) {
    const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (same(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
    if (same(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
    if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'image/gif';
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
    return null;
  }

  async function readJson(response) {
    try { return await response.json(); } catch { return {}; }
  }

  // A cancelled upload (the row's Cancel, `signal` of `upload`): its error carries `cancelled`, so the page tells it from a failure.
  const cancelled = () => Object.assign(new Error('Upload cancelled'), { cancelled: true });

  async function policyFor(request, signal) {
    let response;
    try {
      response = await fetch('/api/oss/upload-policy', {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(request),
      });
    } catch { if (signal && signal.aborted) throw cancelled(); throw new Error('Could not reach the client to prepare the upload. Check your network and retry'); }
    const body = await readJson(response);
    if (!response.ok) throw new Error((typeof I18n !== 'undefined' ? I18n.errorOf(body) : body.error) || 'Could not prepare the upload');
    if (body.service === 'ENGINE') return body; // a computer of the person's own keeps the files: nothing to sign
    const safe = value => typeof value === 'string' && value.startsWith('https://') && !/[\s\x00-\x1f\x7f]/.test(value);
    if (!safe(body.host) || !safe(body.url) || !body.fields || typeof body.fields !== 'object') throw new Error('Upload failed: the server returned an invalid upload policy');
    return body;
  }

  // OSS and COS answer a rejected form POST with an XML error: <Code>, <Message> and ids. The Code and the Message say what to fix.
  const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&amp;': '&' };
  const MESSAGE_CHARS = 200;
  // The form fields that hold nothing private: their value may be shown. Every other field of the signed form (the key, the policy, the signature,
  // the credential) is removed from a message wherever it appears.
  const OPEN_FIELDS = /^\$?(?:content-type|content-disposition|success_action_status|bucket|x-oss-signature-version|q-sign-algorithm)$/i;
  // The message of the service as a short, safe line: no control characters, no signature, policy, credential or object key.
  function scrub(raw, fields) {
    let text = String(raw).replace(/&(?:lt|gt|quot|apos|#39|amp);/g, entity => ENTITIES[entity]).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (fields && typeof fields === 'object') {
      for (const [name, value] of Object.entries(fields)) {
        if (OPEN_FIELDS.test(name) || typeof value !== 'string' || value.length < 6) continue;
        text = text.split(value).join('\u2026');
      }
    }
    // A failed condition names its field and the value that was sent: ["eq", "$key", "..."] or {"x-oss-credential": "..."}.
    text = text.replace(/\[\s*"?(eq|starts-with)"?\s*,\s*"?(\$[\w-]+)"?\s*,\s*"((?:[^"\\]|\\.)*)"\s*\]/gi, (all, op, field, value) => (OPEN_FIELDS.test(field) ? all : `["${op}", "${field}", "\u2026"]`));
    text = text.replace(/\{\s*"([\w-]+)"\s*:\s*"[^"]*"\s*\}/g, (all, field) => (OPEN_FIELDS.test(field) ? all : `{"${field}": "\u2026"}`));
    text = text.replace(/\b(?:LTAI|AKID)[A-Za-z0-9]{8,}/g, '\u2026');
    text = text.replace(/\b(signature|credential|secret|token|key|authorization|policy|q-ak|q-signature|x-oss-signature|x-oss-credential)\b(\s*[:=]\s*)[^\s,;"']{12,}/gi, (all, name, glue) => `${name}${glue}\u2026`);
    text = text.replace(/[A-Za-z0-9+/_=-]{32,}/g, '\u2026');
    const chars = [...text];
    return chars.length > MESSAGE_CHARS ? `${chars.slice(0, MESSAGE_CHARS).join('').trim()}\u2026` : text;
  }

  // What a rejected upload means, from the answer of OSS (`cos` false) or COS (`cos` true): { code, message, kind, hint, text }.
  // `status` and `text` (the response body) are those of the XHR; `origin` is this page's address (the Referer whitelist names it); `fields` are the
  // fields of the signed form, whose values never appear in the text. `kind` is `referer`, `size`, `condition`, `clock`, `permission` or `other`.
  // `text` is the sentence the person sees: the code, the hint, and the service's own message, apart by " \u00b7" so each part translates alone.
  function explain({ status = 0, text = '', cos = false, origin = '', fields = null } = {}) {
    const service = cos ? 'COS' : 'OSS';
    const body = String(text || '');
    const codeMatch = /<Code>\s*([A-Za-z0-9._-]{1,64})\s*<\/Code>/.exec(body);
    const messageMatch = /<Message>([\s\S]*?)<\/Message>/.exec(body);
    const code = codeMatch ? codeMatch[1] : '';
    const message = messageMatch ? scrub(messageMatch[1], fields) : '';
    const result = { code, message, kind: 'other', hint: '', text: '' };
    const parts = [code ? `${service} rejected the upload (${code})` : `${service} rejected the upload (HTTP ${status})`];
    if (code) {
      const condition = /Policy Condition failed:?\s*(\[[^\]]*\])/i.exec(message);
      if (/referer|referrer|hotlink|\u9632\u76d7\u94fe/i.test(message)) {
        result.kind = 'referer';
        result.hint = cos
          ? `The bucket's hotlink protection does not allow uploads from ${origin}. In the COS console, add ${origin} to the hotlink protection whitelist of the bucket, or allow an empty Referer`
          : `The bucket's hotlink protection does not allow uploads from ${origin}. In the OSS console, add ${origin} to the Referer whitelist of the bucket, or allow an empty Referer`;
      } else if (/^Entity(?:TooLarge|TooSmall)$/.test(code) || /content-length-range|exceeds the maximum allowed size|smaller than the minimum allowed size/i.test(message)) {
        result.kind = 'size';
        result.hint = "The file's size changed while it was being read. Pick the file again";
      } else if (/expired|not yet valid/i.test(message) || /^(?:RequestTimeTooSkewed|ExpiredToken|SecurityTokenExpired)$/.test(code)) {
        result.kind = 'clock';
        result.hint = cos
          ? "The signature has expired or is not valid yet. Check the SecretId and SecretKey, and that this device's clock is right"
          : "The signature has expired or is not valid yet. Check the AccessKey, and that this device's clock is right";
      } else if (condition || /policy condition|invalid policy|InvalidPolicy/i.test(`${code} ${message}`)) {
        result.kind = 'condition';
        result.hint = `${service} refused the signed upload form: ${condition ? condition[1] : (message || code)}`;
      } else if (/^(?:SignatureDoesNotMatch|InvalidAccessKeyId|InvalidSecretId|AccessKeyDisabled|InvalidSecurityToken|MalformedAccessKeyId|InvalidSignature)$/.test(code) || /signature/i.test(message)) {
        result.kind = 'clock';
        result.hint = cos
          ? "The signature was not accepted. Check the SecretId and SecretKey, and that this device's clock is right"
          : "The signature was not accepted. Check the AccessKey, and that this device's clock is right";
      } else if (code === 'AccessDenied') {
        result.kind = 'permission';
        result.hint = cos
          ? 'The SecretId may not be allowed to upload. Check its CAM permissions (cos:PostObject on the bucket)'
          : 'The AccessKey may not be allowed to upload. Check its RAM permissions (oss:PutObject on the bucket)';
      } else {
        result.hint = cos ? 'Check the bucket permissions and the SecretId and SecretKey' : 'Check the bucket permissions and the AccessKey';
      }
      parts.push(result.hint);
      if (message) parts.push(`${service} said: \u201c${message}\u201d`);
    }
    result.text = parts.join(' \u00b7 ');
    return result;
  }

  const failure = (xhr, cos, fields) => new Error(explain({ status: xhr.status, text: xhr.responseText, cos, origin: location.origin, fields }).text);

  // `name` is the file's name for the form (a Blob read into memory has none).
  function post(policy, file, name, ui, noun, signal) {
    const cos = policy.service === 'COS';
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(cancelled()); return; }
      const form = new FormData();
      for (const [name, value] of Object.entries(policy.fields)) form.append(name, String(value));
      // OSS and COS check the signed `$Content-Type` condition against the Content-Type header of the file part, not against the form field. The picker's
      // own `file.type` is often empty or another type (Android), so the file goes up as a slice that carries the policy's type; a slice reads nothing
      // into memory, so it works for a large file too ("The Content-Type of the file part" in docs/design/upload-oss.md).
      const signedType = policy.fields['Content-Type'];
      const part = typeof signedType === 'string' && signedType && signedType !== file.type ? file.slice(0, file.size, signedType) : file;
      form.append('file', part, name); // OSS requires the file to be the last field
      const xhr = new XMLHttpRequest();
      xhr.open('POST', policy.host);
      xhr.timeout = TIMEOUT_MS;
      xhr.upload.onprogress = event => {
        if (!event.lengthComputable) { ui.progress(null); return; }
        const percent = Math.min(100, Math.round(event.loaded / event.total * 100));
        ui.progress(percent);
        if (ui.bytes) ui.bytes(event.loaded, event.total);
        if (cos) ui.status(noun === 'image' ? `Uploading image to COS: ${percent}%` : `Uploading file to COS: ${percent}%`);
        else ui.status(noun === 'image' ? `Uploading image to OSS: ${percent}%` : `Uploading file to OSS: ${percent}%`);
      };
      xhr.upload.onload = () => {
        ui.progress(null);
        if (cos) ui.status(noun === 'image' ? 'COS is processing the image…' : 'COS is processing the file…');
        else ui.status(noun === 'image' ? 'OSS is processing the image…' : 'OSS is processing the file…');
      };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(failure(xhr, cos, policy.fields)));
      // A blocked cross-origin request and a lost connection look the same to the page.
      xhr.onerror = () => reject(new Error(cos
        ? `Could not upload to COS. Check your network, and that the bucket's CORS rules allow POST from ${location.origin}`
        : `Could not upload to OSS. Check your network, and that the bucket's CORS rules allow POST from ${location.origin}`));
      xhr.ontimeout = () => reject(new Error('Upload timed out. Please retry'));
      xhr.onabort = () => reject(cancelled());
      if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true }); // the request stops, and nothing is linked
      xhr.send(form);
    });
  }

  // The upload to T-Agent itself, when a computer keeps the files ("Files on a computer" in docs/design/upload-local.md): the bytes go to
  // this page's own server, which streams them to that computer. Resolves { url, expiresAt }.
  function postToEngine(file, name, type, ui, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(cancelled()); return; }
      const query = new URLSearchParams({ name: [...String(name || '')].slice(-NAME_CHARS).join(''), type: type || '' });
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/files/upload?${query}`);
      xhr.timeout = ENGINE_TIMEOUT_MS;
      // Always plain bytes: a JSON type would be read by the server's body parser.
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      xhr.upload.onprogress = event => {
        if (!event.lengthComputable) { ui.progress(null); return; }
        ui.progress(Math.min(100, Math.round(event.loaded / event.total * 100)));
        if (ui.bytes) ui.bytes(event.loaded, event.total);
      };
      xhr.upload.onload = () => { ui.progress(null); };
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText) || {}; } catch { /* not JSON: a proxy's page */ }
        if (xhr.status >= 200 && xhr.status < 300 && /^https?:\/\/[^\s\x00-\x1f\x7f]+$/.test(body.url || '')) { resolve(body); return; }
        if (xhr.status === 413 && !body.error) { reject(new Error('The server in front of T-Agent refused a file of this size')); return; }
        reject(new Error((typeof I18n !== 'undefined' && body.error ? I18n.errorOf(body) : body.error) || 'Upload failed'));
      };
      xhr.onerror = () => reject(new Error('Could not upload the file. Check your network and retry'));
      xhr.ontimeout = () => reject(new Error('Upload timed out. Please retry'));
      xhr.onabort = () => reject(cancelled());
      if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(file);
    });
  }

  // ui: { status(text), progress(percent | null), bytes?(loaded, total) }. `signal` (an AbortSignal) stops the upload: the promise rejects with an error whose
  // `cancelled` is true. Resolves { url, expiresAt, image } once the object is in the bucket.
  // A picked file's own size cannot be trusted: on Android a `content://` file reports the size its provider keeps, and a gallery that converts a photo
  // (HEIC to JPEG) or streams it from the cloud sends other bytes than it said. The policy allows exactly the size that was announced, so up to
  // MEMORY_BYTES the file is read first and the policy is signed for the bytes that really go up. A larger file is sent as it is, with `file.size`.
  async function materialize(file) {
    if (!(file.size <= MEMORY_BYTES)) return { data: file, size: file.size, name: file.name };
    let buffer;
    try { buffer = await file.arrayBuffer(); }
    catch { throw new Error('Could not read the file. Pick it again'); }
    const data = new Blob([buffer], { type: typeof file.type === 'string' ? file.type : '' });
    return { data, size: data.size, name: file.name };
  }

  // ui: { status(text), progress(percent | null), bytes?(loaded, total) }. `signal` (an AbortSignal) stops the upload: the promise rejects with an error whose
  // `cancelled` is true. Resolves { url, expiresAt, image } once the object is in the bucket.
  async function upload(file, ui, { signal } = {}) {
    if (!file) throw new Error('The file is empty');
    const { data, size, name } = await materialize(file);
    if (!(size > 0)) throw new Error('The file is empty');
    if (signal && signal.aborted) throw cancelled();
    const type = await sniff(data); // the bytes that are sent, not the file the picker named
    if (type && size > MAX_BYTES) throw new Error('The image cannot exceed 10 MiB');
    if (!type && size > MAX_FILE_BYTES) throw new Error('The file cannot exceed 100 MiB');
    ui.status('Preparing the upload…');
    ui.progress(null);
    // An image keeps the request it always had; a file says so and sends the browser's type and its name (the server checks both).
    const request = type ? { type, size }
      : { kind: 'file', type: typeof file.type === 'string' ? file.type : '', size, name: [...String(name || '')].slice(-NAME_CHARS).join('') };
    const policy = await policyFor(request, signal);
    if (signal && signal.aborted) throw cancelled();
    const noun = type ? 'image' : 'file';
    ui.progress(0);
    if (policy.service === 'ENGINE') {
      ui.status(type ? 'Uploading image…' : 'Uploading file…');
      const saved = await postToEngine(data, name || noun, type || file.type, ui, signal);
      if (typeof window !== 'undefined' && window.TAFileLinks) window.TAFileLinks.add(saved.url);
      return { url: saved.url, expiresAt: saved.expiresAt || null, image: Boolean(type) };
    }
    if (policy.service === 'COS') ui.status(type ? 'Uploading image to COS…' : 'Uploading file to COS…');
    else ui.status(type ? 'Uploading image to OSS…' : 'Uploading file to OSS…');
    await post(policy, data, name || (type ? 'image' : 'file'), ui, noun, signal);
    return { url: policy.url, expiresAt: policy.expiresAt || null, image: Boolean(type) };
  }

  return { upload, sniff, explain, MAX_BYTES, MAX_FILE_BYTES, MEMORY_BYTES };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = OssDirect; // the unit tests of `explain` load it in Node
