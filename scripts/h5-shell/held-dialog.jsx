// For a dialog that its owner draws only while something is to be shown (`{value ? <Dialog open …/> : null}`): it would fade in and vanish at once. <Held>
// keeps it drawn until its exit has played, with the value it last had ("One dialog pattern" in docs/design/page-dialogs.md).
//   <Held value={editing}>{(shown, held) => <EditDialog entry={shown} held={held} />}</Held>   and in the dialog: <Dialog {...held} …>
// `held` is { open, slotProps: { transition: { onExited } } }; a dialog with slot props of its own merges `held.slotProps` in. Each opening is a new
// mount, so nothing typed the last time comes back.
import { Fragment, useRef, useState } from 'react';

export function Held({ value, children }) {
  const last = useRef({ value: null, turn: 0, open: false, exited: false });
  const [, redraw] = useState(0);
  const now = last.current;
  if (value) {
    if (!now.open) now.turn += 1;
    now.value = value;
    if (!now.open) now.exited = false;
  } else if (now.exited) now.value = null; // it had gone before its owner dropped the value (a phone's page goes up first)
  now.open = Boolean(value);
  if (!now.value) return null;
  const onExited = () => {
    last.current.exited = true;
    if (last.current.open) return; // opened again while it was closing, or the owner has yet to drop it
    last.current.value = null;
    redraw(count => count + 1);
  };
  return <Fragment key={now.turn}>{children(now.value, { open: now.open, slotProps: { transition: { onExited } } })}</Fragment>;
}
