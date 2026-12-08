// Browser test of the shared direct-to-OSS uploader: type sniffing, the signed form POST, and every way the upload can fail.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage();
    const calls = [];
    let oss = route => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' });
    let policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/b.png', policy: 'p' }, url: 'https://images.example/a/b.png', expiresAt: '2026-10-27T00:00:00.000Z' }) });
    await page.route('http://app.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>t</title>' }));
    await page.route('http://app.test/api/oss/upload-policy', route => { calls.push(['policy', route.request().postDataJSON(), route.request().headers()['x-requested-with']]); return policy(route); });
    const posted = [];
    await page.route('https://bucket.oss.test/**', route => { calls.push(['oss', route.request().method()]); posted.push(route.request().postDataBuffer()); return oss(route); });
    await page.goto('http://app.test/');
    await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'public/js/oss-direct.js'), 'utf8') });
    const run = (bytes, extra = {}) => page.evaluate(async ([bytes, extra]) => {
      const log = { status: [], progress: [] };
      const file = new File([new Uint8Array(bytes)], extra.name || 'x.png', { type: 'type' in extra ? extra.type : 'image/png' });
      try { return { ok: await OssDirect.upload(file, { status: text => log.status.push(text), progress: value => log.progress.push(value) }), log }; }
      catch (error) { return { error: error.message, log }; }
    }, [bytes, extra]);
    const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];

    // The type comes from the bytes, whatever the file says.
    const sniffed = await page.evaluate(async () => {
      const kinds = {};
      for (const [name, bytes] of Object.entries({
        png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], jpeg: [0xff, 0xd8, 0xff, 0xe0], gif: [...'GIF89a'].map(c => c.charCodeAt(0)),
        webp: [...'RIFF\0\0\0\0WEBP'].map(c => c.charCodeAt(0)), svg: [...'<svg xmlns="x"/>'].map(c => c.charCodeAt(0)), text: [...'hello'].map(c => c.charCodeAt(0)),
      })) kinds[name] = await OssDirect.sniff(new File([new Uint8Array(bytes)], 'f'));
      return kinds;
    });
    assert.deepEqual(sniffed, { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: null, text: null });

    // A good upload: the Client is asked to sign (type and size, no bytes), then the browser posts to OSS.
    const good = await run(PNG);
    assert.deepEqual(good.ok, { url: 'https://images.example/a/b.png', expiresAt: '2026-10-27T00:00:00.000Z', image: true });
    assert.deepEqual(calls, [['policy', { type: 'image/png', size: PNG.length }, 'XMLHttpRequest'], ['oss', 'POST']]);
    assert.equal(good.log.status[0], 'Preparing the upload…');
    assert.ok(good.log.status.includes('Uploading image to OSS…'));
    assert.deepEqual(good.log.progress.slice(0, 2), [null, 0], 'indeterminate while the policy is fetched, then 0% for the transfer');

    // Any other file goes up as a file: the request says so and carries the browser's type and the name; the server decides the rest
    // (attachment, a safe type). The bytes go to OSS as the last form field, after the signed fields.
    calls.length = 0;
    posted.length = 0;
    const disposition = "attachment; filename=\"__.pdf\"; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf";
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/c.pdf', 'Content-Type': 'application/pdf', 'Content-Disposition': disposition, policy: 'p' }, url: 'https://images.example/a/c.pdf', expiresAt: null }) });
    const PDF = [...'%PDF-1.7 file body'].map(c => c.charCodeAt(0));
    const doc = await run(PDF, { name: 'docs/\u62a5\u544a.pdf', type: 'application/pdf' });
    assert.deepEqual(doc.ok, { url: 'https://images.example/a/c.pdf', expiresAt: null, image: false });
    assert.deepEqual(calls, [['policy', { kind: 'file', type: 'application/pdf', size: PDF.length, name: 'docs/\u62a5\u544a.pdf' }, 'XMLHttpRequest'], ['oss', 'POST']]);
    const form = posted[0].toString('utf8');
    assert.ok(form.includes(disposition) && form.indexOf('name="Content-Disposition"') < form.indexOf('name="file"'), 'the signed disposition is sent before the file');
    assert.ok(form.includes('%PDF-1.7 file body'), 'the file bytes are in the form');
    assert.ok(doc.log.status.includes('Uploading file to OSS…'));
    assert.ok(!doc.log.status.some(text => /image/.test(text)), 'a file upload never says image');
    // A file named .png and typed image/png that holds other bytes (here SVG) is a file, not an inline image.
    calls.length = 0;
    await run([60, 115, 118, 103, 62]);
    assert.deepEqual(calls[0], ['policy', { kind: 'file', type: 'image/png', size: 5, name: 'x.png' }, 'XMLHttpRequest']);
    // A file without a type is sent with an empty type (the server stores it as application/octet-stream); a very long name is cut to its last 255 characters.
    calls.length = 0;
    await run([1, 2, 3], { name: 'n'.repeat(400) + '.bin', type: '' });
    assert.equal(calls[0][1].type, '');
    assert.equal(calls[0][1].name.length, 255);
    assert.ok(calls[0][1].name.endsWith('.bin'));
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/b.png', policy: 'p' }, url: 'https://images.example/a/b.png', expiresAt: '2026-10-27T00:00:00.000Z' }) });

    // Empty files and files over the limit never leave the page: images up to 10 MiB, other files up to 100 MiB.
    calls.length = 0;
    const limit = (parts, header, name, type) => page.evaluate(async ([parts, header, name, type]) => {
      const chunk = new Uint8Array(1024 * 1024);
      const file = new File([new Uint8Array(header), ...Array.from({ length: parts }, () => chunk)], name, { type });
      try { await OssDirect.upload(file, { status() {}, progress() {} }); return 'ok'; } catch (error) { return error.message; }
    }, [parts, header, name, type]);
    assert.equal(await page.evaluate(async () => { try { await OssDirect.upload(new File([], 'e.png', { type: 'image/png' }), { status() {}, progress() {} }); } catch (error) { return error.message; } }), 'The file is empty');
    assert.equal(await limit(10, PNG, 'big.png', 'image/png'), 'The image cannot exceed 10 MiB');
    assert.equal(await limit(100, [1], 'big.bin', 'application/octet-stream'), 'The file cannot exceed 100 MiB');
    assert.deepEqual(calls, []);
    assert.equal(await limit(11, [1], 'eleven.bin', 'application/octet-stream'), 'ok', 'a file above the image limit is fine');
    assert.deepEqual(calls.map(call => call[0]), ['policy', 'oss']);
    assert.equal(calls[0][1].size, 11 * 1024 * 1024 + 1);

    // The Client refuses (disabled, too large ...): its message is shown and OSS is not contacted.
    calls.length = 0;
    policy = route => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'OSS upload is not enabled yet' }) });
    assert.equal((await run(PNG)).error, 'OSS upload is not enabled yet');
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'http://insecure.example', fields: {}, url: 'https://x.example/a.png' }) });
    assert.match((await run(PNG)).error, /invalid upload policy/);
    assert.deepEqual(calls.filter(call => call[0] === 'oss'), []);

    // OSS answers with an error code; a blocked or failed request names the CORS rule to check.
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'k' }, url: 'https://images.example/k.png' }) });
    oss = route => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: '<Error><Code>AccessDenied</Code></Error>' });
    assert.match((await run(PNG)).error, /OSS rejected the upload \(AccessDenied\)/);
    oss = route => route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: 'bad gateway' });
    assert.match((await run(PNG)).error, /HTTP 502/);
    oss = route => route.abort('failed');
    assert.match((await run(PNG)).error, /CORS rules allow POST from http:\/\/app\.test/);
    // A policy that says COS names COS in the progress and the error texts; the form is posted to the host it gives.
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', service: 'COS', fields: { key: 'k', 'q-signature': 's' }, url: 'https://images.example/k.png', expiresAt: null }) });
    oss = route => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' });
    const cos = await run(PNG);
    assert.equal(cos.ok.url, 'https://images.example/k.png');
    assert.ok(cos.log.status.includes('Uploading image to COS…'));
    oss = route => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: '<Error><Code>SignatureDoesNotMatch</Code></Error>' });
    assert.match((await run(PNG)).error, /^COS rejected the upload \(SignatureDoesNotMatch\) · The signature was not accepted\. Check the SecretId and SecretKey, and that this device's clock is right$/);
    oss = route => route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: 'bad gateway' });
    assert.match((await run(PNG)).error, /^COS rejected the upload \(HTTP 502\)/);
    oss = route => route.abort('failed');
    assert.match((await run(PNG)).error, /^Could not upload to COS\./);

    // Why OSS or COS refused: the code, what to change and the service's own words. A referer refusal names this page's address.
    const refuse = (code, message) => route => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<Error><Code>${code}</Code><Message>${message}</Message><RequestId>ABC</RequestId></Error>` });
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/b.png', policy: 'p'.repeat(40) }, url: 'https://images.example/a/b.png', expiresAt: null }) });
    oss = refuse('AccessDenied', 'You are denied by bucket referer policy.');
    assert.equal((await run(PNG)).error, "OSS rejected the upload (AccessDenied) · The bucket's hotlink protection does not allow uploads from http://app.test. In the OSS console, add http://app.test to the Referer whitelist of the bucket, or allow an empty Referer · OSS said: “You are denied by bucket referer policy.”");
    oss = refuse('AccessDenied', 'Invalid according to Policy: Policy Condition failed: [&quot;content-length-range&quot;, 10, 10]');
    assert.match((await run(PNG)).error, /^OSS rejected the upload \(AccessDenied\) · The file's size changed while it was being read\. Pick the file again · OSS said: “Invalid according to Policy: Policy Condition failed: \["content-length-range", 10, 10\]”$/);
    oss = refuse('AccessDenied', 'Access Denied.');
    assert.match((await run(PNG)).error, /RAM permissions \(oss:PutObject on the bucket\)/);
    oss = refuse('AccessDenied', `the policy ${'p'.repeat(40)} was refused`);
    assert.ok(!(await run(PNG)).error.includes('p'.repeat(40)), 'a field of the signed form never appears in the message');

    // The true size: the policy is signed for the bytes that go up, not for the size the picker reported (an Android content provider).
    oss = route => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' });
    calls.length = 0;
    posted.length = 0;
    const lying = await page.evaluate(async () => {
      const log = { status: [], progress: [] };
      const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])], 'IMG_1.HEIC', { type: 'image/heic' });
      Object.defineProperty(file, 'size', { value: 99999 });
      try { return { ok: await OssDirect.upload(file, { status() {}, progress() {} }) }; } catch (error) { return { error: error.message }; }
    });
    assert.equal(lying.ok && lying.ok.image, true, JSON.stringify(lying));
    assert.deepEqual(calls[0], ['policy', { type: 'image/png', size: 12 }, 'XMLHttpRequest'], 'the size is that of the bytes read, and the type is told from them');
    // A file that reports no size at all is read, not refused as empty; its name and type are kept for the form.
    calls.length = 0;
    posted.length = 0;
    const unknown = await page.evaluate(async () => {
      const file = new File([new Uint8Array([7, 7, 7, 7, 7])], 'photo.heic', { type: 'image/heic' });
      Object.defineProperty(file, 'size', { value: 0 });
      try { return { ok: await OssDirect.upload(file, { status() {}, progress() {} }) }; } catch (error) { return { error: error.message }; }
    });
    assert.equal(unknown.ok && unknown.ok.image, false, JSON.stringify(unknown));
    assert.deepEqual(calls[0], ['policy', { kind: 'file', type: 'image/heic', size: 5, name: 'photo.heic' }, 'XMLHttpRequest']);
    assert.ok(posted[0].toString('latin1').includes('filename="photo.heic"'), 'the file part keeps its name');
    // The type field the form sends is the signed one, even when the browser's type is another (HEIC with no type, a type with parameters).
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/h.heic', 'Content-Type': 'application/octet-stream', policy: 'p' }, url: 'https://images.example/a/h.heic', expiresAt: null }) });
    posted.length = 0;
    const untyped = await run([1, 2, 3], { name: 'IMG_2.HEIC', type: '' });
    assert.equal(untyped.ok.image, false);
    const untypedForm = posted[0].toString('latin1');
    assert.equal(untypedForm.match(/name="Content-Type"\r\n\r\n([^\r]*)/)[1], 'application/octet-stream');
    // The file part carries the signed type as its own Content-Type header (OSS checks `$Content-Type` against it), whatever the picker said:
    // no type, another image type, or the right type; and a file above 32 MiB, which is not read into memory, gets it as well.
    const partType = form => { const part = form.slice(form.indexOf('name="file"')); return (/\r\nContent-Type: ([^\r]*)\r\n/.exec(part) || [])[1]; };
    assert.equal(partType(untypedForm), 'application/octet-stream');
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/p.png', 'Content-Type': 'image/png', policy: 'p' }, url: 'https://images.example/a/p.png', expiresAt: null }) });
    for (const type of ['', 'image/jpeg', 'application/octet-stream', 'image/png']) {
      posted.length = 0;
      const picked = await run(PNG, { name: 'p.png', type });
      assert.equal(picked.ok.image, true, JSON.stringify(picked));
      assert.equal(partType(posted[0].toString('latin1')), 'image/png', `a picked file typed "${type}" is sent as the signed type`);
    }
    // The real case: a ".jpg" whose bytes are PNG. The picker says image/jpeg, the sniffer says image/png, the policy signs image/png.
    posted.length = 0;
    const jpg = await run(PNG, { name: 'photo.jpg', type: 'image/jpeg' });
    assert.equal(jpg.ok.image, true, JSON.stringify(jpg));
    assert.equal(partType(posted[0].toString('latin1')), 'image/png', 'a .jpg that holds PNG bytes is sent as image/png');
    assert.ok(posted[0].toString('latin1').includes('filename="photo.jpg"'), 'the file part keeps its name');
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'a/big.bin', 'Content-Type': 'application/x-signed', policy: 'p' }, url: 'https://images.example/a/big.bin', expiresAt: null }) });
    posted.length = 0;
    await page.evaluate(async () => {
      const chunk = new Uint8Array(1024 * 1024);
      const file = new File(Array.from({ length: 33 }, () => chunk), 'big.bin', { type: '' });
      await OssDirect.upload(file, { status() {}, progress() {} });
    });
    assert.equal(partType(posted[0].subarray(0, 2048).toString('latin1')), 'application/x-signed', 'a large file is sliced with the signed type');
    // The sniffer reads the bytes that are sent, not the original file.
    policy = route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'k', policy: 'p' }, url: 'https://images.example/k', expiresAt: null }) });
    calls.length = 0;
    await page.evaluate(async () => {
      const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1])], 'a.jpg', { type: 'image/jpeg' });
      file.slice = () => { throw new Error('the original file was sniffed'); };
      await OssDirect.upload(file, { status() {}, progress() {} });
    });
    assert.deepEqual(calls[0], ['policy', { type: 'image/jpeg', size: 5 }, 'XMLHttpRequest']);
    // A file that cannot be read says so and sends nothing.
    calls.length = 0;
    const unreadable = await page.evaluate(async () => {
      const file = new File([new Uint8Array([1, 2])], 'gone.bin', { type: 'application/octet-stream' });
      file.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
      try { await OssDirect.upload(file, { status() {}, progress() {} }); return 'ok'; } catch (error) { return error.message; }
    });
    assert.equal(unreadable, 'Could not read the file. Pick it again');
    assert.deepEqual(calls, []);
    // Above 32 MiB the file is not read into memory: it goes as it is, with the size it reports.
    calls.length = 0;
    const large = await page.evaluate(async () => {
      const chunk = new Uint8Array(1024 * 1024);
      const file = new File(Array.from({ length: 33 }, () => chunk), 'big.bin', { type: 'application/octet-stream' });
      let read = false;
      file.arrayBuffer = async () => { read = true; return new ArrayBuffer(0); };
      try { await OssDirect.upload(file, { status() {}, progress() {} }); return { read, memory: OssDirect.MEMORY_BYTES }; } catch (error) { return { error: error.message }; }
    });
    assert.deepEqual(large, { read: false, memory: 32 * 1024 * 1024 });
    assert.equal(calls[0][1].size, 33 * 1024 * 1024);
    console.log('Direct OSS upload: byte sniffing, images and other files, size limits, signed form POST, Client refusals, OSS error codes with their reasons, the true size of a picked file and CORS/network failures passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
