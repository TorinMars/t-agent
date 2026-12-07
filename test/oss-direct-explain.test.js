// The reason of a rejected browser upload (`explain` in public/js/oss-direct.js, "Why a rejected upload is explained" in docs/design/upload-oss.md):
// the XML error of OSS or COS becomes a code, a hint of what to change and the service's own message, without any secret of the signed form.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const OssDirect = require('../public/js/oss-direct.js');

const xml = (code, message) => `<?xml version="1.0" encoding="UTF-8"?>\n<Error>\n  <Code>${code}</Code>\n  <Message>${message}</Message>\n  <RequestId>6570A1B2C3D4E5F601234567</RequestId>\n  <HostId>my-images.oss-cn-hangzhou.aliyuncs.com</HostId>\n</Error>`;
const explain = (code, message, extra = {}) => OssDirect.explain({ status: 403, text: xml(code, message), origin: 'https://t.example', ...extra });
const ORIGIN = 'https://t.example';

test('OSS referer policy: the hint names the page address and the Referer whitelist', () => {
  const result = explain('AccessDenied', 'You are denied by bucket referer policy.');
  assert.equal(result.kind, 'referer');
  assert.equal(result.text, `OSS rejected the upload (AccessDenied) · The bucket's hotlink protection does not allow uploads from ${ORIGIN}. In the OSS console, add ${ORIGIN} to the Referer whitelist of the bucket, or allow an empty Referer · OSS said: “You are denied by bucket referer policy.”`);
});

test('COS referer policy is explained with the COS console', () => {
  const result = explain('AccessDenied', 'Access denied by the bucket referer configuration.', { cos: true });
  assert.equal(result.kind, 'referer');
  assert.match(result.text, /^COS rejected the upload \(AccessDenied\) · The bucket's hotlink protection does not allow uploads from https:\/\/t\.example\. In the COS console, add https:\/\/t\.example to the hotlink protection whitelist/);
  assert.match(result.text, /COS said: “Access denied by the bucket referer configuration\.”$/);
});

test('a failed content-length-range is "the size changed", for OSS and COS, and so are EntityTooLarge and EntityTooSmall', () => {
  const policy = explain('AccessDenied', 'Invalid according to Policy: Policy Condition failed: [&quot;content-length-range&quot;, 2048, 2048]');
  assert.equal(policy.kind, 'size');
  assert.equal(policy.hint, "The file's size changed while it was being read. Pick the file again");
  assert.match(policy.text, /OSS said: “Invalid according to Policy: Policy Condition failed: \["content-length-range", 2048, 2048\]”$/, 'entities are decoded');
  assert.equal(explain('EntityTooLarge', 'Your proposed upload exceeds the maximum allowed size', { cos: true }).kind, 'size');
  assert.equal(explain('EntityTooSmall', 'Your proposed upload is smaller than the minimum allowed size').kind, 'size');
});

test('another failed policy condition names the condition; a value that may be private is hidden', () => {
  const type = explain('AccessDenied', 'Invalid according to Policy: Policy Condition failed: [&quot;eq&quot;, &quot;$Content-Type&quot;, &quot;image/heic&quot;]');
  assert.equal(type.kind, 'condition');
  assert.equal(type.hint, 'OSS refused the signed upload form: ["eq", "$Content-Type", "image/heic"]');
  const key = explain('AccessDenied', 'Invalid according to Policy: Policy Condition failed: [&quot;eq&quot;, &quot;$key&quot;, &quot;terminal-images/2026-12-07/0b8c4e0e.png&quot;]', { cos: true });
  assert.equal(key.kind, 'condition');
  assert.ok(!key.text.includes('terminal-images') && !key.text.includes('0b8c4e0e'), key.text);
  assert.match(key.hint, /^COS refused the signed upload form: \["eq", "\$key", "…"\]$/);
});

test('a signature, an expired policy or a wrong key points to the key and the clock', () => {
  const signature = explain('SignatureDoesNotMatch', 'The request signature we calculated does not match the signature you provided. Check your key and signing method.');
  assert.equal(signature.kind, 'clock');
  assert.match(signature.hint, /^The signature was not accepted\. Check the AccessKey, and that this device's clock is right$/);
  const expired = explain('AccessDenied', 'Invalid according to Policy: Policy expired.');
  assert.equal(expired.kind, 'clock');
  assert.match(expired.hint, /expired or is not valid yet/);
  assert.match(explain('SignatureDoesNotMatch', 'The signature does not match', { cos: true }).hint, /SecretId and SecretKey/);
});

test('a plain AccessDenied points to the RAM (OSS) or CAM (COS) permission to upload', () => {
  const oss = explain('AccessDenied', 'You have no right to access this object because of bucket acl.');
  assert.equal(oss.kind, 'permission');
  assert.match(oss.hint, /RAM permissions \(oss:PutObject on the bucket\)/);
  const cos = explain('AccessDenied', 'Access Denied.', { cos: true });
  assert.match(cos.hint, /CAM permissions \(cos:PostObject on the bucket\)/);
});

test('another code keeps the old advice; an answer without XML names the HTTP status only', () => {
  const other = explain('NoSuchBucket', 'The specified bucket does not exist.');
  assert.equal(other.kind, 'other');
  assert.equal(other.text, 'OSS rejected the upload (NoSuchBucket) · Check the bucket permissions and the AccessKey · OSS said: “The specified bucket does not exist.”');
  assert.equal(OssDirect.explain({ status: 502, text: 'bad gateway' }).text, 'OSS rejected the upload (HTTP 502)');
  assert.equal(OssDirect.explain({ status: 500, text: '', cos: true }).text, 'COS rejected the upload (HTTP 500)');
  assert.equal(OssDirect.explain({ status: 0 }).text, 'OSS rejected the upload (HTTP 0)');
  assert.equal(explain('AccessDenied', '').text.includes('said'), false, 'no message, no "said" part');
});

test('the message is short and never carries a signature, a policy, a credential, a key or a secret of the form', () => {
  const fields = {
    key: 'terminal-images/2026-12-07/1f7c9a52-0b8c-4e0e-9d1a-aaaaaaaaaaaa.png', policy: 'eyJleHBpcmF0aW9uIjoiMjAyNi0xMi0wN1QxMjowMDowMFoifQ==', 'Content-Type': 'image/png',
    'x-oss-signature': '5f3c1b9d2e8a47c6b0d1e2f3a4b5c6d7e8f90123456789abcdef0123456789ab', 'x-oss-credential': 'LTAI5tAbCdEfGhIjKlMnOp/20261207/cn-hangzhou/oss/aliyun_v4_request',
    'q-ak': 'AKIDabcdefghijklmnop1234', 'q-signature': 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  };
  const message = [
    `policy: ${fields.policy}`, `signature=${fields['x-oss-signature']}`, `credential ${fields['x-oss-credential']}`, `${fields.key} was refused`, `AccessKeyId LTAI5tAbCdEfGhIjKlMnOp`, `q-ak=${fields['q-ak']}`,
    `Authorization: OSS4-HMAC-SHA256 Credential=LTAI5tAbCdEfGhIjKlMnOp/20261207/cn-hangzhou/oss/aliyun_v4_request`, 'secret: abcdefghijklmnopqrstuvwxyz0123456789ABCDEF',
    '{&quot;x-oss-credential&quot;: &quot;LTAI5tAbCdEfGhIjKlMnOp/20261207&quot;}', 'a'.repeat(300),
  ].join(' ');
  for (const cos of [false, true]) {
    const { text, message: shown } = explain('AccessDenied', message, { cos, fields });
    for (const secret of ['eyJleHBpcmF0', '5f3c1b9d2e8a47', 'LTAI5t', 'AKIDabcd', 'deadbeefdead', '1f7c9a52', 'terminal-images', 'OSS4-HMAC', 'abcdefghijklmnopqrstuvwxyz', 'aaaaaaaaaaaaaaaaaaaa']) {
      assert.ok(!text.includes(secret), `"${secret}" is in: ${text}`);
    }
    assert.ok([...shown].length <= 201, 'about 200 characters at most');
  }
  // Text of the form that is not a secret stays: the type and the plain words.
  assert.match(explain('AccessDenied', 'Policy Condition failed for image/png', { fields }).message, /image\/png/);
  assert.ok([...explain('AccessDenied', 'word '.repeat(100)).message].length <= 201);
  // The service's own tags (RequestId, HostId) are never part of the sentence.
  assert.ok(!explain('AccessDenied', 'Access Denied.').text.includes('6570A1B2'));
  // Markup and control characters in the message do not get through as markup lines.
  assert.equal(explain('AccessDenied', 'line one\n\tline\u0000 two').message, 'line one line two');
});

test('every sentence of a reason has a Chinese translation, with the service message left as it is', () => {
  const sandbox = { TALocalKeys: { get: () => 'zh', set() {} } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8'), sandbox);
  const { t } = sandbox.I18n;
  const HAN = /[\u4e00-\u9fff]/;
  const samples = [
    ['AccessDenied', 'You are denied by bucket referer policy.'],
    ['AccessDenied', 'Invalid according to Policy: Policy Condition failed: [&quot;content-length-range&quot;, 5, 5]'],
    ['AccessDenied', 'Invalid according to Policy: Policy Condition failed: [&quot;eq&quot;, &quot;$Content-Type&quot;, &quot;image/heic&quot;]'],
    ['SignatureDoesNotMatch', 'The request signature we calculated does not match'],
    ['AccessDenied', 'Invalid according to Policy: Policy expired.'],
    ['AccessDenied', 'Access Denied.'],
    ['NoSuchBucket', 'The specified bucket does not exist.'],
  ];
  for (const cos of [false, true]) {
    for (const [code, message] of samples) {
      const { text, message: raw } = explain(code, message, { cos });
      const zh = t(text);
      for (const part of zh.split(' · ')) assert.ok(HAN.test(part), `not translated: ${part}`);
      assert.ok(zh.includes(raw), 'the service message is kept as it is');
      assert.ok(!zh.includes('rejected the upload'));
    }
  }
  assert.ok(HAN.test(t('OSS rejected the upload (HTTP 502)')));
  assert.ok(HAN.test(t('Could not read the file. Pick it again')));
  assert.ok(HAN.test(t(`The bucket refused the test file sent from this page · ${explain('AccessDenied', 'Access Denied.').text}`).split(' · ')[0]));
  const referer = t(explain('AccessDenied', 'You are denied by bucket referer policy.').text);
  assert.ok(referer.includes('https://t.example') && referer.split('https://t.example').length === 3, 'the address appears twice in the hint');
});
