# Privacy

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

An input method sees everything a person types. These rules are fixed; a change needs the owner's decision.

## Stays on the device

Keys, composing text, candidates, committed text, the text around the cursor, which app is in front (one exception, off by default and only on this Mac: the Shift trace, apps/input-macos/README.md, writes the Shift changes and the app to the system log). None of it is sent, logged or
kept beyond the user dictionary and the custom phrases. Copied text and, with word sync on, the learned words are the exceptions, listed below. There is no telemetry, no crash upload and no analytics. The app does not read the text
around the cursor except what one editing action needs at that moment.

## May leave the device: the complete list

1. The dictionary download, started by the person on the candidate bar or the settings screen: from their own T-Agent (the request carries the login, as every request of the app, and asks only for the file), else a plain request to rime-ice's GitHub release page. Neither carries anything about the person or what they type. The engine's own fetch from GitHub carries nothing about them either. The English word frequency list (FrequencyWords) goes the same way: from their T-Agent, else a plain request to its pinned GitHub address. The word being typed for English suggestions stays in memory: it is matched on the phone and neither stored nor learned.
2. Voice input, while the person holds the key (the space bar on the phone): a request for a short-lived speech token to T-Agent (the main engine from the phone, this computer from the Mac), and the audio to the speech service chosen in T-Agent, straight from the device over TLS.
3. On Android only, with "Send what I copy" and the shared clipboard on: copied text to the shared clipboard in T-Agent, with the skips of "Clipboard auto-send" in [input.md](input.md).
4. With word sync on for that device (off until the person turns it on): the learned words (pinyin code, word, how often, when), as a snapshot to the person's
   own T-Agent (the main engine from the phone, this computer from the Mac, which hands it to the main engine inside the sealed service link), and the other
   devices' snapshots back. Deleted words go as a deletion mark, so that they are deleted on the other devices too. Nothing else of what was typed goes.
5. A word file the person saves themselves ("Export"): it goes only where the person saves it.

On a Mac with T-Input installed, T-Agent's automatic update of it ("Updating" in [input.md](input.md)) may fetch the pinned librime and rime-ice files of
`apps/input-shared/pins.json` from their GitHub release pages, when they are not already in the vendor folder, and checks their SHA-256. The request carries
nothing about the person or what they type.

Nothing typed reaches a model.

## Sensitive fields

Password and secure fields: no engine, no learning, no voice (see [engine.md](input-engine.md)). Fields that ask for no personal learning: nothing is learned
and nothing is added to the dictionary; voice is off.

## The learned words are personal data

The user dictionary can hold names, places and work terms. So:

- Word sync is off until the person turns it on for that device, and only the person turns it on or off (on the phone, in the Mac's input menu).
- On the device it lives in private storage (the app's on Android, left out of Android backup; `~/Library/Application Support/T-Input`, 0700, on the Mac). On
  T-Agent it is in the data home of the main engine, `input-words/`, readable by its owner only (0700 folder, 0600 files), encrypted with the session secret,
  outside settings sync and database backups.
- Nothing is learned from password fields or fields that ask for no learning, so nothing of them can be synced or exported.
- The person can clear the learned words of a device, delete everything T-Agent holds, and remove a device, which deletes its snapshot. Deleting one word is
  "Learned words" in [input.md](input.md).
- A word list is never written to a log, a test fixture or this repository. Test fixtures use made-up words.

## Transport

Words and tokens travel only over HTTPS, the private network or loopback. Plain HTTP on a local network is refused (the owner's decision, 2026-12-29): for
words the phone does not send to such an address and T-Agent's route answers it `INPUT_WORDS_INSECURE`. Between engines the words travel only inside the sealed
envelopes of the service link.

## Audio

Recording starts only on the person's action, shows that it is on, stops on release or tap, and ends by itself after a few minutes (T-Agent's page
uses 5). Audio is not written to disk.
