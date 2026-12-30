'use strict';
// What a message of a Claude chat may carry besides its text ("Attachments" in docs/design/claude-chat.md): images, PDF documents and plain text files,
// given as base64 or as a file of the session's working folder. They go to Claude as content blocks of the user message.
const fs = require('fs');
const path = require('path');
const { pictureSize } = require('./picture-size');

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const IMAGE_BY_EXTENSION = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf' };
const PDF = 'application/pdf';
const MAX_ATTACHMENTS = 10;
// An image is what the model takes: 5 MiB encoded as base64 (the limit of Bedrock and other providers; the API's own is 10) and 8000 pixels a side.
// The person may add one of up to 20 MB: the page draws it smaller before it is sent (scripts/h5-shell/chat/chat-image.mjs).
const MAX_SIDE = 8000;
const IMAGE_REFUSED = 'This image is too large for Claude (at most 3.75 MiB and 8000 pixels a side).';
const MAX_BYTES = { image: 3.75 * 1024 * 1024, pdf: 10 * 1024 * 1024, text: 1024 * 1024 };
const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const fail = (code, statusCode, detail) => Object.assign(new Error(code), { code, statusCode, ...(detail ? { detail } : {}) });
const invalid = () => fail('CHAT_MESSAGE_INVALID', 400);
const unsupported = () => fail('CHAT_ATTACHMENT_UNSUPPORTED', 415, 'Claude reads images, PDF documents and text files.');
const tooLarge = detail => fail('CHAT_MESSAGE_TOO_LARGE', 413, detail);
const kindOf = type => (IMAGE_TYPES.has(type) ? 'image' : type === PDF ? 'pdf' : /^text\/|^application\/(json|xml)$/.test(type) ? 'text' : null);
const isText = buffer => !buffer.includes(0) && Buffer.from(buffer.toString('utf8'), 'utf8').equals(buffer);
const cleanName = value => String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200);

// One checked attachment: { kind, media_type, name, data (base64), size }.
function checked(mediaType, name, buffer) {
  let type = String(mediaType || '');
  let kind = kindOf(type);
  // A file whose type is not known by its name is taken as text when it is text.
  if (!kind && !type && isText(buffer)) { kind = 'text'; type = 'text/plain'; }
  if (!kind) throw unsupported();
  if (buffer.length > MAX_BYTES[kind]) throw tooLarge(kind === 'image' ? IMAGE_REFUSED : undefined);
  if (kind === 'image') {
    const size = pictureSize(buffer.toString('base64'));
    if (size && Math.max(size.width, size.height) > MAX_SIDE) throw tooLarge(IMAGE_REFUSED);
  }
  if (kind === 'pdf' && buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw unsupported();
  if (kind === 'text' && !isText(buffer)) throw unsupported();
  return { kind, media_type: kind === 'text' ? 'text/plain' : type, name: cleanName(name), data: buffer.toString('base64'), size: buffer.length };
}

function fromData(item) {
  if (!item || typeof item.data !== 'string' || !BASE64.test(item.data)) throw invalid();
  if (item.data.length / 4 * 3 > MAX_TOTAL_BYTES + 2) throw tooLarge();
  return checked(item.media_type, item.name, Buffer.from(item.data, 'base64'));
}

// A file of the session's working folder, by a path relative to it or an absolute one inside it. Links are not followed out of the folder.
function fromPath(value, workDir) {
  if (typeof value !== 'string' || !value || value.includes('\0') || !workDir) throw invalid();
  let root;
  let file;
  try {
    root = fs.realpathSync(workDir);
    file = fs.realpathSync(path.resolve(root, value));
  } catch { throw fail('CHAT_ATTACHMENT_NOT_FOUND', 404); }
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw fail('CHAT_ATTACHMENT_NOT_FOUND', 404);
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile()) throw unsupported();
    if (stat.size > MAX_BYTES.pdf) throw tooLarge();
    return checked(IMAGE_BY_EXTENSION[path.extname(file).toLowerCase()] || '', path.basename(file), fs.readFileSync(descriptor));
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

// `images` ([{ media_type, data }]) and `files` ([{ name, media_type, data } | { path }]) of a message -> { images, files }.
function readAttachments(images, files, workDir) {
  const given = images === undefined || images === null ? [] : images;
  const others = files === undefined || files === null ? [] : files;
  if (!Array.isArray(given) || !Array.isArray(others)) throw invalid();
  if (given.length + others.length > MAX_ATTACHMENTS) throw tooLarge();
  const out = { images: [], files: [] };
  let total = 0;
  const add = item => {
    total += item.size;
    if (total > MAX_TOTAL_BYTES) throw tooLarge();
    if (item.kind === 'image') out.images.push({ media_type: item.media_type, data: item.data });
    else out.files.push({ kind: item.kind, media_type: item.media_type, name: item.name, data: item.data });
  };
  for (const image of given) {
    if (!image || !IMAGE_TYPES.has(image.media_type)) throw invalid();
    add(fromData(image));
  }
  for (const file of others) add(file && file.path !== undefined ? fromPath(file.path, workDir) : fromData({ ...file, media_type: file && file.media_type }));
  return out;
}

// The content of the user message: its text alone, or blocks.
function contentOf({ text, images = [], files = [] }) {
  if (!images.length && !files.length) return text;
  return [
    ...images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.media_type, data: image.data } })),
    ...files.map(file => ({
      type: 'document', ...(file.name ? { title: file.name } : {}),
      source: file.kind === 'pdf' ? { type: 'base64', media_type: PDF, data: file.data } : { type: 'text', media_type: 'text/plain', data: Buffer.from(file.data, 'base64').toString('utf8') },
    })),
    ...(text ? [{ type: 'text', text }] : []),
  ];
}

const fileView = files => (files || []).map(file => ({ name: file.name, kind: file.kind }));

module.exports = { readAttachments, contentOf, fileView, MAX_ATTACHMENTS, MAX_BYTES, MAX_TOTAL_BYTES };
