// "Test upload" of the upload card ("Test upload" in docs/design/page-files-and-settings.md): the sentences of each result and the browser's own
// CORS check. The server (services/oss-test.js) checks the credentials, the bucket and the object; CORS is a browser rule, so the page sends one small
// form POST of the kind a real upload makes (public/js/oss-direct.js) with a form the server signed for a tiny test object.

export const TEST_SUCCESS = 'Test file uploaded and read back. The bucket’s CORS rule allows this page.';

// The sentence for a failed step; each says what to change. `origin`: this page's address, `code`: OSS's error code when the bucket answered.
// `detail`: the full reason of OSS or COS for a refusal (`OssDirect.explain` of public/js/oss-direct.js: the code, what to change, the service's own words).
export function stepText(step, { origin = '', code = '', service = 'oss', detail = '' } = {}) {
  if (step === 'refused' && detail) return `The bucket refused the test file sent from this page \u00b7 ${detail}`;
  if (service === 'cos') {
    // Tencent Cloud COS: the same steps, in its words (a SecretId and SecretKey, a bucket name that ends with its APPID).
    switch (step) {
      case 'credentials': return 'The SecretId or SecretKey was not accepted. Check both, and that the key is enabled.';
      case 'bucket': return 'The bucket was not found or did not answer. Check that the bucket name (with its APPID) and the region belong together.';
      case 'refused': return code
        ? `The bucket refused the test file sent from this page (${code}). Check the bucket permissions and the SecretId and SecretKey.`
        : 'The bucket refused the test file sent from this page. Check the bucket permissions and the SecretId and SecretKey.';
      default: break;
    }
  }
  switch (step) {
    case 'credentials': return 'The AccessKey ID or secret was not accepted. Check both, and that the key is enabled.';
    case 'bucket': return 'The bucket was not found or did not answer. Check that the bucket name and the region belong together.';
    case 'object': return 'The key works, but writing, reading or deleting a test file failed. The key needs permission to read, write and delete objects under the path prefix.';
    case 'cors': return `This page could not send the test file to the bucket. Add a CORS rule to the bucket that allows POST from ${origin}.`;
    case 'refused': return code
      ? `The bucket refused the test file sent from this page (${code}). Check the bucket permissions and the AccessKey.`
      : 'The bucket refused the test file sent from this page. Check the bucket permissions and the AccessKey.';
    default: return 'The test could not be completed. Try again.';
  }
}

// `explain` (default: `OssDirect.explain`, loaded with the page) turns the error body into the full reason; `service` and `origin` name the storage service and this page.
// Posts the signed form with one byte as the file (it must be the last field). Resolves { step: null } when the bucket took the file, { step: 'refused',
// code } when it answered but refused (so the CORS rule let the page read the answer), { step: 'cors' } when the request was blocked or lost.
// A blocked cross-origin request and a lost connection look the same to a page; the sentence names the rule because the server just reached the bucket.
export function probeCors(host, fields, { XHR = typeof XMLHttpRequest === 'undefined' ? null : XMLHttpRequest, FormDataType = typeof FormData === 'undefined' ? null : FormData, BlobType = typeof Blob === 'undefined' ? null : Blob, timeoutMs = 20000, explain = (typeof OssDirect === 'undefined' ? null : OssDirect.explain), service = 'oss', origin = '' } = {}) {
  return new Promise(resolve => {
    const form = new FormDataType();
    for (const [name, value] of Object.entries(fields || {})) form.append(name, String(value));
    form.append('file', new BlobType(['x'], { type: 'text/plain' }), 'cors-check.txt');
    const xhr = new XHR();
    xhr.open('POST', host);
    xhr.timeout = timeoutMs;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve({ step: null });
      const code = /<Code>([A-Za-z]+)<\/Code>/.exec(xhr.responseText || '');
      const answer = { step: 'refused', code: code ? code[1] : '' };
      if (explain) answer.detail = explain({ status: xhr.status, text: xhr.responseText, cos: service === 'cos', origin, fields }).text;
      resolve(answer);
    };
    xhr.onerror = () => resolve({ step: 'cors' });
    xhr.ontimeout = () => resolve({ step: 'cors' });
    xhr.onabort = () => resolve({ step: 'cors' });
    xhr.send(form);
  });
}
