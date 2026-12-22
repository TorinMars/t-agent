'use strict';
// The events of the main engine for the Android app ("Events" in docs/design/android-app.md): small messages that say "this changed" (the subscription's
// profile, the VPN's apps, the skip-ad rules, a new app), so the app fetches it at once instead of when a screen is opened. They ride on the app's live
// connection (the long poll of services/android-notices.js, which keeps them) and are never shown: no title, no text, no notification, never relayed to
// another engine.
//
// The topics, one list (the app has the same list in core/EngineEvents.kt; test/android-app.test.js checks that both name the same topics):
//   topic          scope    made where (after the save succeeded)
//   vpn-profile    person   services/vpn.js: the profile the engine serves changed in content (a fetch with another content key: proxies, groups, rules or providers; the subscription set or removed)
//   vpn-apps       person   services/vpn.js: the apps the VPN carries (or their mode) changed, here or by the settings sync
//   skip-rules     engine   services/android-skip-rules.js: the merged rules the phone fetches changed (their stamp), here or by the settings sync
//   app-update     engine   services/android-apk.js: a newer app is ready on this engine (data { version })
//   vpn-nodes      person   services/vpn-core.js: the engine's twin core chose another node in a url-test or fallback group (data { groups, at } when it fits)
//   vpn-files      person   services/vpn-core.js: the provider files or geo databases of the engine's twin core changed (no data: the app reads vpn-files)
//   clipboard      engine   services/shared-clipboard.js: a new entry of the shared clipboard, or the app turned on or off; services/clipboard-phones.js: a phone's switch (no data: the app reads the list)
//   mesh-wake      engine   services/mesh-phone.js: a request to the phone of the private network (data { action: 'wake' | 'remove', id, member, at }): bring the tunnel up and answer, or forget the registration
// `person` events go to the poller of that login, `engine` events to every login of this engine (the rules and the APK are one per engine).
//
// To add a topic (step 2, the core on the engine): add it here with its scope, call `emit` where the change is saved, and add it to TOPICS and the action
// of core/EngineEvents.kt in the app.
const TOPICS = Object.freeze({
  'vpn-profile': 'person',
  'vpn-apps': 'person',
  'skip-rules': 'engine',
  'app-update': 'engine',
  'vpn-nodes': 'person',
  'vpn-files': 'person',
  'mesh-wake': 'engine',
  clipboard: 'engine',
});
const TOPIC_NAMES = Object.freeze(Object.keys(TOPICS));

// Makes an event; never throws into the caller's save (a failure is logged). `owner`: the login for a `person` topic. `data`: optional small JSON.
function emit(topic, { owner, data, notices } = {}) {
  try {
    const queue = notices || require('./android-notices').defaultNotices();
    if (TOPICS[topic] === 'engine') return queue.engineEvent(topic, data);
    if (TOPICS[topic] === 'person') {
      if (owner === undefined || owner === null || owner === '') throw new TypeError(`The event ${topic} needs an owner`);
      return queue.event(owner, topic, data);
    }
    throw new TypeError(`Unknown event topic ${topic}`);
  } catch (error) {
    console.warn(`Engine events: ${error && error.message}`);
    return null;
  }
}

module.exports = { TOPICS, TOPIC_NAMES, emit };
