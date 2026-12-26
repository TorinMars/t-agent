// The files an answer of a Claude chat references ("Files in an answer" in docs/design/claude-chat-page.md): which Markdown targets are files, and
// which web address is on the owner's own upload storage. Pure, used by chat-markdown.mjs and ChatFiles.jsx.
import { kindOf } from '../file-kinds.mjs';

const WEB = /^https?:\/\//i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const POSITION = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/; // "src/a.js:42", "a.js#L3-L9": the line is not part of the file's name
const SHOWN = new Set(['image', 'video', 'audio', 'pdf']);

// The kind of a file by its extension (the file viewer's table): image, video, audio, pdf or other.
export const fileKindOf = path => { const kind = kindOf(path); return SHOWN.has(kind) ? kind : 'other'; };

const decode = text => { try { return decodeURIComponent(text); } catch { return text; } };
const fold = path => {
  const out = [];
  for (const part of path.slice(1).split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return `/${out.join('/')}`;
};
export const baseName = path => String(path).replace(/\/+$/, '').split('/').pop() || String(path);

// What a Markdown link or image target names: { web: true, url, host, kind } for an http(s) address, { path, name, kind } for a file of the
// session's machine (a relative path is taken from `cwd` when it is known; `line` when the target names one), else null.
export function fileTarget(href, cwd = '') {
  const value = String(href || '').trim();
  if (!value || /[\u0000-\u001f]/.test(value)) return null;
  if (WEB.test(value)) {
    let url;
    try { url = new URL(value); } catch { return null; }
    return { web: true, url: value, host: url.host, kind: fileKindOf(decode(url.pathname)) };
  }
  let path;
  let position;
  if (/^file:\/\//i.test(value)) {
    const match = /^file:\/\/([^/]*)(\/.*)$/i.exec(value);
    if (!match || (match[1] && match[1].toLowerCase() !== 'localhost')) return null;
    position = POSITION.exec(match[2]);
    path = decode(match[2].replace(POSITION, ''));
  } else {
    position = POSITION.exec(value);
    const plain = value.replace(POSITION, '');
    if (plain.startsWith('#') || plain.startsWith('?') || plain.startsWith('//') || SCHEME.test(plain)) return null;
    path = decode(plain);
    // A relative target is a file only when it looks like one: it holds a folder or ends in an extension.
    if (!path.startsWith('/') && !path.includes('/') && !/\.[A-Za-z0-9]{1,8}$/.test(path)) return null;
    if (!path.startsWith('/') && !path.startsWith('~/') && String(cwd).startsWith('/')) path = `${String(cwd).replace(/\/+$/, '')}/${path}`;
  }
  if (path.startsWith('/')) path = fold(path);
  const line = Number(position && (position[1] || position[2])) || 0;
  return path && path !== '/' ? { path, name: baseName(path), kind: fileKindOf(path), ...(line ? { line } : {}) } : null;
}

// The host of the storage the owner uploads to, from GET /api/oss/config: the public address when one is set, else the bucket's own.
export function storageHost(config) {
  const id = config && config.uploadProvider;
  const service = id && config.providers && config.providers[id];
  if (!service) return null;
  if (service.publicBaseUrl) { try { return new URL(service.publicBaseUrl).host.toLowerCase(); } catch { return null; } }
  if (!service.bucket || !service.region) return null;
  return `${service.bucket}.${id === 'cos' ? `cos.${service.region}.myqcloud.com` : `${service.region}.aliyuncs.com`}`.toLowerCase();
}
export const onStorage = (url, host) => {
  try { const at = new URL(url); return Boolean(host) && at.protocol === 'https:' && at.host.toLowerCase() === host; } catch { return false; }
};

export function sizeWords(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
