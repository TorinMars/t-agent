# Privacy

> Part of the T-Input design. The index of all parts is [DESIGN.md](../../DESIGN.md).

An input method sees everything a person types. These rules are fixed; a change needs the owner's decision.

## Stays on the device

Keys, composing text, candidates, committed text, the text around the cursor, which app is in front, clipboard contents. None of it is sent, logged or
kept beyond the user dictionary and the custom phrases. There is no telemetry, no crash upload and no analytics. The app does not read the text
around the cursor except what one editing action needs at that moment.

## May leave the device: the complete list

To the owner's T-Agent, only after pairing:

1. At pairing and in requests: the one-time code, then the device token; the device's name, platform and T-Input version.
2. A request for a speech token. It carries no audio and no text.
3. When word sync is on: this device's user-dictionary snapshot (pinyin codes, words, counts and weights), the list of words the person deleted, and
   the custom phrases.

To the speech service chosen in T-Agent (Alibaba Cloud or Tencent Cloud), only while the person is using voice input:

4. The audio of that recording, straight from the device over TLS, with the hot words and language set in T-Agent. It does not pass through T-Agent.
   The provider's own terms govern what it keeps.

Nothing else. In particular no typed text reaches a model, and translation or rewriting features are not part of the first version.

The only other network use is downloading an update, when that exists.

## Sensitive fields

Password and secure fields: no engine, no learning, no voice (see [engine.md](engine.md)). Fields that ask for no personal learning: nothing is learned
and nothing is added to the dictionary; voice is off.

## The learned words are personal data

The user dictionary can hold names, places and work terms. So:

- Word sync is off until the person turns it on for that device.
- On the device it lives in the app's private storage and is left out of Android backup. On T-Agent it is in the data home, readable by its owner only
  (0700 folder, 0600 files), proposed encrypted with the session secret as other T-Agent secrets are.
- The person can delete one word, clear the learned words of a device, and delete everything T-Agent holds; removing a device deletes its snapshot.
- A word list is never written to a log, a test fixture or this repository.

## Transport

The device token and the words travel only over HTTPS, over the owner's private network (WireGuard), or on the same computer (loopback). Plain HTTP on
a local network is refused unless the owner decides otherwise (open question).

## Audio

Recording starts only on the person's action, shows that it is on, stops on release or tap, and ends by itself after a few minutes (T-Agent's page
uses 5). Audio is not written to disk.
