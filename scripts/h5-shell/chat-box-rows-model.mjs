// When the chat's input box is two rows ("The input box and the rows under it" in docs/design/claude-chat-composer.md): the draft over the controls.
// `focused`: the focus is in the box (the field or one of its controls); `draft`: the field holds any text; `images`: images wait in the box;
// `menu`: the focus is in a menu or a dialog (of the box's "+", or any other), or the person is at the request card that stands on the box; `held`: a microphone is held down; `was`: two rows now.
export function chatBoxRows({ was = false, focused = false, draft = false, images = 0, menu = false, held = false }) {
  if (held) return was; // nothing moves under the finger that holds the microphone
  if (draft || images > 0) return true;
  if (menu) return was; // a menu or the request card: the box stays as it is, so nothing moves under the pointer
  return focused;
}
