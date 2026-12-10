// Pictures on topics ("Pictures on topics" in docs/design/mind-maps.md). A picture is part of the map's own data, so it travels with the map to every engine, is
// kept by the autosave and sync like any other field, and needs no storage of its own: `image: { url, width, height }` on a topic, `url` a `data:` URL.
//   safeImage(value)            -> the clean { url, width, height } or null. Only a base64 PNG, JPEG, WebP or GIF data URL passes: never an address (nothing is fetched,
//                                  so a pasted map cannot make the page call a server) and never SVG (it can carry script).
//   imageChars(node)            -> the characters of all pictures under a topic (the map's limit is 8 MB of JSON, so pictures have a budget of their own)
//   fitSize(width, height, edge) -> the size with its longer side at most `edge`, in whole pixels
//   pictureRange(naturalWidth, naturalHeight)          -> { min, max }: the shown longer side may be 40 pixels up to the picture's own pixels (at most 1000)
//   pictureSize(naturalWidth, naturalHeight, edge)     -> { width, height }: the picture's proportions with the longer side `edge` (kept in the range), whole pixels
//   pictureSizes(natural, shown) / PICTURE_SIZES        -> the four sizes of "Picture size" in the More menu, each capped by the range, and which one is the current
//   compressImage(blob, opts)   -> a Promise of { url, width, height }: scaled down (at most 640 pixels on the longer side, shown at half of that so it stays sharp on
//                                  a dense screen) and re-encoded as WebP, or JPEG where the browser cannot write WebP, until it fits `maxChars`
// Pure except `compressImage`, which needs a browser (createImageBitmap, canvas, FileReader).
export const IMAGE = { maxEdge: 640, shownScale: 2, maxChars: 300000, budgetChars: 5000000, maxSourceBytes: 20 * 1024 * 1024, maxShown: 1000 };

// The sizes a person can pick on a picture ("Pictures on topics" in docs/design/mind-maps.md): the longer side in pixels; `edge: null` is the picture's own pixels.
export const PICTURE_MIN_EDGE = 40;
export const PICTURE_SIZES = [
  { key: 'small', label: 'Small (120px)', edge: 120 },
  { key: 'medium', label: 'Medium (240px)', edge: 240 },
  { key: 'large', label: 'Large (360px)', edge: 360 },
  { key: 'original', label: 'Original', edge: null },
];

export class ImageError extends Error {}

const DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

export function safeImage(value) {
  if (!value || typeof value !== 'object') return null;
  const { url, width, height } = value;
  if (typeof url !== 'string' || url.length > IMAGE.maxChars + 100 || !DATA_URL.test(url)) return null;
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!(w >= 1 && w <= IMAGE.maxShown && h >= 1 && h <= IMAGE.maxShown)) return null;
  return { url, width: w, height: h };
}

export function imageChars(node) {
  if (!node || typeof node !== 'object') return 0;
  let sum = node.image && typeof node.image.url === 'string' ? node.image.url.length : 0;
  for (const child of Array.isArray(node.children) ? node.children : []) sum += imageChars(child);
  return sum;
}

export function fitSize(width, height, edge) {
  const longer = Math.max(width, height);
  const scale = longer > edge ? edge / longer : 1;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function pictureRange(naturalWidth, naturalHeight) {
  const natural = Math.max(Number(naturalWidth) || 0, Number(naturalHeight) || 0);
  const max = Math.max(1, Math.min(IMAGE.maxShown, Math.round(natural) || IMAGE.maxEdge)); // never scaled up past its pixels, never past what safeImage accepts
  return { min: Math.min(PICTURE_MIN_EDGE, max), max };
}

// The proportions come from the picture's own pixels, so many resizes do not drift by a pixel at a time.
export function pictureSize(naturalWidth, naturalHeight, edge) {
  const nw = Math.max(1, Number(naturalWidth) || 1);
  const nh = Math.max(1, Number(naturalHeight) || 1);
  const range = pictureRange(nw, nh);
  const longer = Math.min(range.max, Math.max(range.min, Math.round(Number(edge) || range.max)));
  const scale = longer / Math.max(nw, nh);
  return { width: Math.max(1, Math.round(nw * scale)), height: Math.max(1, Math.round(nh * scale)) };
}

// The four sizes of the More menu for one picture: { key, label, width, height, current }. `current`: the picture is shown at that size now (the first that matches).
export function pictureSizes(naturalWidth, naturalHeight, shownWidth, shownHeight) {
  const range = pictureRange(naturalWidth, naturalHeight);
  let found = false;
  return PICTURE_SIZES.map(size => {
    const result = pictureSize(naturalWidth, naturalHeight, size.edge === null ? range.max : size.edge);
    const current = !found && result.width === Math.round(shownWidth) && result.height === Math.round(shownHeight);
    if (current) found = true;
    return { key: size.key, label: size.label, ...result, current };
  });
}

const readAsDataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ''));
  reader.onerror = () => reject(new ImageError('The picture could not be read'));
  reader.readAsDataURL(blob);
});
const encode = (canvas, type, quality) => new Promise(resolve => { canvas.toBlob(blob => resolve(blob), type, quality); });

export async function compressImage(blob, options = {}) {
  const limits = { ...IMAGE, ...options };
  if (!blob || !/^image\/(png|jpeg|webp|gif|bmp|avif)$/.test(blob.type || '')) throw new ImageError('This is not a picture the map can use');
  if (blob.size > limits.maxSourceBytes) throw new ImageError('This picture is too large (limit: 20 MB)');
  let bitmap;
  try { bitmap = await createImageBitmap(blob); } catch { throw new ImageError('The picture could not be read'); }
  try {
    for (const edge of [limits.maxEdge, 480, 320, 200]) {
      const size = fitSize(bitmap.width, bitmap.height, edge);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) throw new ImageError('The picture could not be read');
      for (const [type, quality] of [['image/webp', 0.82], ['image/webp', 0.6], ['image/jpeg', 0.8], ['image/jpeg', 0.55]]) {
        context.clearRect(0, 0, size.width, size.height);
        if (type === 'image/jpeg') { context.fillStyle = '#fff'; context.fillRect(0, 0, size.width, size.height); } // JPEG has no transparency
        context.drawImage(bitmap, 0, 0, size.width, size.height);
        const out = await encode(canvas, type, quality);
        if (!out || out.type !== type) continue; // the browser cannot write this type (it answers PNG): the next one
        const url = await readAsDataUrl(out);
        if (url.length <= limits.maxChars) {
          const shown = fitSize(size.width, size.height, Math.round(edge / limits.shownScale));
          return { url, width: shown.width, height: shown.height };
        }
      }
    }
  } finally { if (bitmap.close) bitmap.close(); }
  throw new ImageError('This picture could not be made small enough');
}
