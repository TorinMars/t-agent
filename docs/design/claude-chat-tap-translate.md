# Tap translation in a Claude chat

Part of [DESIGN.md](../../DESIGN.md).

**In this file:** Tap (touch) or Option+click (pointer) translation of a word, sentence and paragraph in a Claude reply, the translation of a selection, the card, what is saved to Learn and the hint.

The owner reads Claude's English replies to learn English and wants to translate exactly the part that is hard, where it is, without switching anything on (approved prototypes `pr-08b02o1ecs` for a phone and `pr-1p52ks2quw` for a computer, 2026-12-29). Code: `chat/tap-translate.mjs` (pure: levels, taps, card place, the one card and its requests), `chat/TapTranslate.jsx` (handlers, tint, card, hint), `chat/SelectionTranslate.jsx`, `chat/reading-help-dom.mjs` (`spotOf`, `selectionParts`). The numbers are `theme.chat.tap`. No new translate routes: `POST /api/translate/word` and `/zh`.

## Which input

The press decides, not the device: a touch or pen press follows the touch rules (also on a computer or iPad with a touch screen), a mouse press the pointer rules. Only Claude's replies translate, never the person's own messages. While Claude works, finished text blocks translate; a block that still streams does not.

## Touch

- A tap shows no browser highlight over the reply ("The browser's tap highlight" in [page-shell.md](page-shell.md)).
- A tap on a word translates the word. A tap inside the tint widens to the sentence, then to the paragraph (one paragraph, list item, heading or table cell), then closes; a level with the same text is skipped. A word outside the tint starts again. Empty space, the close button, Escape and Back close. A first tap on the person's own message only closes.
- Links, buttons, file chips, referenced files and code blocks keep their own tap, and inline code is not looked up. A press over 600ms or moved over 8px, a tap that stops a scroll (not at the end of the list, where the list follows by itself), and a tap while text is selected translate nothing.
- In an older reply a tap on a word translates; the Copy menu opens from blank space.
- The word popover of reading help is not used by touch, so "Sentence in Chinese" is not there: the second tap gives the sentence. A marked word shows its meaning at once, and "Ask about it" (English learning mode) is on the word's card.

## Pointer

- Option+click (Alt+click on Windows and Linux) a word; again inside the tint for the sentence, the paragraph, close. A plain click elsewhere, Escape or the close button closes. Plain click, drag, double and triple click keep the browser's own behaviour; a selection they leave gets the button below (with reading help on, a plain click on a word opens its popover as before). Links keep the browser's Alt+click. The mousedown of an Option+click is cancelled, so a selection stays.
- Under the last reply: "⌥ Option+click a word to translate it" ("Alt+click ..."). It goes after three uses. The uses are the person's: the shared page state key `h5-chat-translate-used`, a flat map with one entry a use, merged per entry, so it is the same on every device and engine (`page_state_v1:<owner>` in [server-state-keys.md](server-state-keys.md)).

## A selection (pointer only)

A mouse release that leaves a selection of reply text (drag, double click, triple click, Shift+click) shows a "Translate" button at the end of its last line in view (also Option+T); nothing is sent before and the selection stays the browser's. A plain click and Option+click show none: without a drag, only a release that changed the selection counts. The card holds the translation, scrolls, and has "Copy translation". Code blocks, the person's messages and steps are left out and the card says so (not for what a triple click's range only reaches past, behind the selected text); a selection of only those has no button. One word opens the word card. Over 20,000 characters the card says so and nothing is sent. A long selection goes in pieces of about 1,500 characters, 3 at a time; Retry asks only for the missing ones.

## The card

Above the text, else below, else docked at the end of the view that hides less of it (at most 40% high, scrolling); the text never moves. It closes when its text scrolls out of view or the answer is drawn again. While it is open the list does not follow new text; it follows again when the card closes (`ChatList.jsx`). With the whole translation on the page a sentence or paragraph takes its Chinese from there when its sentences make up exactly that text, and the word's sentence stays lit. No connection is said with Retry, no translator with "Open settings".

## Learn

A word is saved to Learn only after its card has shown its meaning for 1 second (`readingHelp.keep`, the same card and count as reading help).

## The model call

`translateWord` asks DeepSeek without reasoning (GLM's switch already applies). `translateToChinese` is unchanged: the terminal's Translate button shares it.

## Tests

`test/claude-chat-tap-translate.test.js`, `scripts/test-h5-chat-reading-help-browser.cjs` (real touch taps and mouse cases).
