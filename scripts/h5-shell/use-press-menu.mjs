import { useEffect, useRef } from 'react';

// Touch and hold and right click on an element, a module of its own so a part that only needs it does not pull in the app menu (AppMenu.jsx).
const LONG_PRESS_MS = 500;
const LIFT_OPEN_MS = 400; // a long press without a following click (some browsers send none) opens the menu this long after the lift

// Touch and hold and right click on an element, as the terminal width button does it (Header.jsx `WidthButton`): a long press is only marked while the finger is down and the
// menu opens from the click that follows the lift (it lands on the element, before the menu's backdrop exists; opening on the lift let that click close the menu at once). A
// browser that sends no click after a long press opens it LIFT_OPEN_MS after the lift. A right click opens it at once; a touch long press, which also fires `contextmenu` on
// Android, waits for the lift. Returns { props, clicked }: spread `props` on the element, and call `clicked(event)` first in its onClick: it returns true when the click was the end of a
// long press (the menu is opening and the tap must not open the app). `open(element)` opens the menu for the element.
export function usePressMenu(open) {
  const press = useRef({ timer: 0, long: false, touch: false, lift: 0, element: null });
  const latest = useRef(open);
  latest.current = open;
  const stop = () => { clearTimeout(press.current.timer); press.current.timer = 0; };
  useEffect(() => () => { clearTimeout(press.current.timer); clearTimeout(press.current.lift); }, []);
  const props = {
    onPointerDown: event => {
      press.current.touch = event.pointerType !== 'mouse';
      press.current.element = event.currentTarget;
      if (event.button) return;
      stop();
      press.current.long = false;
      press.current.timer = setTimeout(() => { press.current.timer = 0; press.current.long = true; }, LONG_PRESS_MS);
    },
    onPointerUp: () => {
      stop();
      if (!press.current.long) return;
      clearTimeout(press.current.lift);
      press.current.lift = setTimeout(() => { press.current.lift = 0; if (press.current.long) { press.current.long = false; latest.current(press.current.element); } }, LIFT_OPEN_MS);
    },
    onPointerLeave: stop,
    onPointerCancel: () => { stop(); press.current.long = false; },
    onContextMenu: event => {
      event.preventDefault();
      press.current.element = event.currentTarget;
      if (press.current.touch) { stop(); press.current.long = true; } else latest.current(event.currentTarget);
    },
  };
  const clicked = () => {
    if (!press.current.long) return false;
    press.current.long = false;
    clearTimeout(press.current.lift);
    press.current.lift = 0;
    latest.current(press.current.element);
    return true;
  };
  return { props, clicked };
}
