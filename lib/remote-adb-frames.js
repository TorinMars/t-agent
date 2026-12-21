'use strict';
// The binary frames between the main engine and the Android app for "Remote ADB" ("The wire" in docs/design/android-remote-adb.md). One WebSocket carries
// several streams (one per TCP connection of adb). A binary message is [type: uint8][stream id: uint32 BE][payload]; text messages are JSON control
// messages (hello, state) handled by services/remote-adb.js. The Kotlin twin is core/AdbFrames.kt in the Android app.
const TYPE = Object.freeze({
  OPEN: 1, // engine to phone: a new stream; payload = [kind: uint8] (0 connect, 1 pairing)
  DATA: 2, // both: bytes of the stream, at most MAX_DATA of them
  CREDIT: 3, // both: the receiver has dealt with n more bytes; payload = [n: uint32 BE]
  CLOSE: 4, // both: the stream ends; payload = [reason: uint8] (optional)
});
const KIND = Object.freeze({ connect: 0, pair: 1 });
const KIND_NAMES = Object.freeze(['connect', 'pair']);
// Why a stream was closed (a hint for the other side, never shown as text).
const REASON = Object.freeze({ normal: 0, refused: 1, failed: 2, busy: 3, off: 4 });
const MAX_DATA = 16 * 1024; // the largest data payload of one frame
const WINDOW = 256 * 1024; // the bytes a side may send on one stream before it needs credit
const MAX_STREAMS = 16;
const HEADER = 5;

function encode(type, id, payload = Buffer.alloc(0)) {
  const out = Buffer.allocUnsafe(HEADER + payload.length);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(id >>> 0, 1);
  payload.copy(out, HEADER);
  return out;
}
const open = (id, kind) => encode(TYPE.OPEN, id, Buffer.from([kind]));
const data = (id, bytes) => encode(TYPE.DATA, id, bytes);
const credit = (id, n) => { const p = Buffer.alloc(4); p.writeUInt32BE(n >>> 0, 0); return encode(TYPE.CREDIT, id, p); };
const close = (id, reason = REASON.normal) => encode(TYPE.CLOSE, id, Buffer.from([reason]));

// A frame, or null for anything malformed (too short, unknown type, a payload the type does not allow).
function decode(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < HEADER) return null;
  const type = buffer.readUInt8(0);
  const id = buffer.readUInt32BE(1);
  const payload = buffer.subarray(HEADER);
  switch (type) {
    case TYPE.OPEN: return payload.length === 1 && payload[0] <= KIND_NAMES.length - 1 ? { type, id, kind: payload[0] } : null;
    case TYPE.DATA: return payload.length > 0 && payload.length <= MAX_DATA ? { type, id, data: payload } : null;
    case TYPE.CREDIT: return payload.length === 4 ? { type, id, n: payload.readUInt32BE(0) } : null;
    case TYPE.CLOSE: return payload.length <= 1 ? { type, id, reason: payload.length ? payload[0] : REASON.normal } : null;
    default: return null;
  }
}

const validPort = value => Number.isInteger(value) && value >= 1 && value <= 65535;

module.exports = { TYPE, KIND, KIND_NAMES, REASON, MAX_DATA, WINDOW, MAX_STREAMS, HEADER, encode, open, data, credit, close, decode, validPort };
