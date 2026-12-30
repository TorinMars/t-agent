// A picture that waits to be sent with a chat message ("Attachments" in docs/design/claude-chat.md). The person may add one of up to 20 MB; what
// is sent is drawn again, smaller, when the model would not take it. No DOM outside `drawImage`, which a test replaces.

export const MAX_IMAGE_INPUT = 20 * 1024 * 1024;
// What is sent: at most 2 MiB (ten of them stay under the request limit of the API, and each under the 5 MiB encoded of Bedrock and other
// providers) and 2000 pixels a side (the API refuses larger ones once a conversation holds more than 20 pictures).
export const SEND_BYTES = 2 * 1024 * 1024;
export const SEND_SIDE = 2000;
const SENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Sources that are tried as PNG first: text in a screenshot stays sharp and transparency is kept. A photo goes straight to JPEG.
const LOSSLESS = new Set(['image/png', 'image/gif', 'image/webp', 'image/bmp']);
const QUALITIES = [0.92, 0.85, 0.75];
const SHRINK = 0.8;

export function drawImage(bitmap, width, height, type, quality) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  // JPEG has no transparency: without a background it turns black.
  if (type === 'image/jpeg') { context.fillStyle = '#fff'; context.fillRect(0, 0, width, height); }
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not read the image'))), type, quality));
}

// The blob to send for `file`: the file itself when the model takes it as it is, else a smaller drawing of it (a GIF then loses its animation,
// which the model does not read anyway). Rejects with `code: 'IMAGE_TOO_LARGE'` over 20 MB, and as the browser does for one it cannot read.
export async function fitImage(file, { decode = blob => createImageBitmap(blob), draw = drawImage } = {}) {
  if (file.size > MAX_IMAGE_INPUT) throw Object.assign(new Error('IMAGE_TOO_LARGE'), { code: 'IMAGE_TOO_LARGE' });
  const bitmap = await decode(file);
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    if (SENT_TYPES.has(file.type) && file.size <= SEND_BYTES && long <= SEND_SIDE) return file;
    for (let scale = Math.min(1, SEND_SIDE / long); long * scale >= 1; scale *= SHRINK) {
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const tries = [...(LOSSLESS.has(file.type) ? [['image/png']] : []), ...QUALITIES.map(quality => ['image/jpeg', quality])];
      for (const [type, quality] of tries) {
        const blob = await draw(bitmap, width, height, type, quality);
        if (blob.size <= SEND_BYTES) return blob;
      }
    }
    throw new Error('Could not read the image');
  } finally {
    bitmap.close?.();
  }
}
