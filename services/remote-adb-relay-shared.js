'use strict';
// The relay of this engine (services/remote-adb-relay.js) with its connection to the main engine: a WebSocket to /v1/remote-adb/stream, over the service link's
// tunnel or directly, with the Bearer token of the link ("Other computers" in docs/design/android-remote-adb.md).
const WebSocket = require('ws');
const { createAdbRelay } = require('./remote-adb-relay');
const { isTunnelBase, linkIdOf, getHub } = require('../lib/service-link-tunnel');

// The main engine may change while a listener lives: the peer is asked again for every connection.
function upstreamFor(kind, peer) {
  const path = `/v1/remote-adb/stream?kind=${encodeURIComponent(kind)}`;
  const headers = { Authorization: `Bearer ${peer.token}` };
  if (isTunnelBase(peer.baseUrl)) return getHub().openWebSocket(linkIdOf(peer.baseUrl), path, { headers, handshakeTimeout: 10_000 });
  const url = new URL(path, `${peer.baseUrl}/`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url, { headers, handshakeTimeout: 10_000 });
}

let shared = null;
let currentPeer = null;
function sharedRelay() {
  if (!shared) {
    const relay = createAdbRelay({ connectUpstream: kind => {
      const main = require('../middleware/phone-apps-main-only').appsMain();
      const peer = (main && require('./main-engine').getMainEngine().peerFor(main.instance_id)) || currentPeer;
      if (!peer || !peer.online) throw new Error('main engine offline');
      return upstreamFor(kind, peer);
    } });
    const ensure = relay.ensure;
    shared = { ...relay, ensure: (kind, port, peer) => { currentPeer = peer || currentPeer; return ensure(kind, port); } };
  }
  return shared;
}

module.exports = { sharedRelay, upstreamFor };
