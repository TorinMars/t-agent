import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { DURATION, pulse } from './motion.mjs';
import { createPinStore, fanOut, placeOfPin, readMeta, readPlaces, PIN } from './prototype-pins.mjs';
import { pinPlace } from './prototypes-model.mjs';
import { tf } from './prototype-words.mjs';

// The pins of the comments over a prototype's screen ("Where a pin is drawn" in docs/design/prototypes.md). The screen is asked where the comments' elements are
// (tagent-proto-pins) and says so whenever that changes (tagent-proto-places); showing a comment is asked with tagent-proto-show.

const PENDING = 'pending:'; // a pin that is being written has an id of its own for each tap

// `drawn`: what the shown document is made from. When it changes the iframe loads again, and what the old document said is forgotten then and only then: a new
// version that leaves the screen as it is does not load it again, and nothing would say it a second time. `onReveal(point)`: bring a point (client px) into
// the stage. Returns { store, message(data), loaded(), show(comment, { restore, covered }) }.
export function useProtoPins({ frameRef, screenId, drawn, comments, pending, version, onReveal }) {
  const api = useRef(null);
  const latest = useRef({});
  const list = useMemo(() => [
    ...comments.filter(comment => comment.anchor).map(comment => ({ id: comment.id, anchor: comment.anchor, same: comment.version === version })),
    ...(pending && pending.anchor ? [{ id: pendingId(pending), anchor: pending.anchor, same: true }] : []),
  ], [comments, pending, version]);
  latest.current = { frameRef, screenId, list, version, onReveal };
  if (!api.current) {
    const store = createPinStore();
    let ready = null; // the iframe element whose document has loaded
    let asked = null; // the comment that is being shown: { comment, restore, from }
    let timer = 0;
    const post = message => { const frame = latest.current.frameRef.current; if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, '*'); };
    const isReady = () => Boolean(ready) && ready === latest.current.frameRef.current;
    const ask = () => {
      const { comment, restore } = asked;
      if (comment.screen !== latest.current.screenId) return;
      post({ type: 'tagent-proto-show', id: comment.id, anchor: comment.anchor || null, y: comment.y, same: comment.version === latest.current.version, restore });
    };
    const arrived = () => {
      const { comment } = asked;
      asked = null;
      const frame = latest.current.frameRef.current;
      const pin = frame && frame.parentElement.querySelector(`.h5-proto-pin[data-comment="${comment.id}"]`);
      if (!pin) return;
      const box = pin.getBoundingClientRect();
      latest.current.onReveal({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
      pulse(pin);
    };
    api.current = {
      store,
      send: () => { if (isReady()) post({ type: 'tagent-proto-pins', pins: latest.current.list }); },
      reset: () => { ready = null; store.clear(); },
      loaded: () => {
        ready = latest.current.frameRef.current;
        api.current.send();
        if (!asked) return;
        if (asked.comment.screen === latest.current.screenId) ask(); else asked = null;
      },
      message: data => {
        if (data.type === 'tagent-proto-meta') store.meta(readMeta(data));
        else if (data.type === 'tagent-proto-places') { const places = readPlaces(data); if (places) store.places(places); }
        else if (data.type === 'tagent-proto-shown' && asked && data.id === asked.comment.id) { clearTimeout(timer); timer = setTimeout(() => { if (asked) arrived(); }, Math.max(0, asked.from - Date.now())); }
      },
      // `restore`: scroll everything to where it was at the tap; `covered`: a sheet that closes now still lies over the screen, so the pulse waits for it.
      show: (comment, { restore = false, covered = false } = {}) => {
        clearTimeout(timer);
        asked = { comment, restore, from: covered ? Date.now() + DURATION.layerOut + 50 : 0 };
        if (isReady() && comment.screen === latest.current.screenId) ask(); // else when that screen has loaded
      },
      stop: () => clearTimeout(timer),
    };
  }
  useLayoutEffect(() => { api.current.reset(); }, [screenId, ...drawn]);
  useEffect(() => { api.current.send(); }, [list]);
  useEffect(() => () => api.current.stop(), []);
  return api.current;
}
const pendingId = pending => `${PENDING}${pending.x}:${pending.y}`;

// The ids of the comments whose place is uncertain on the shown screen.
export function useUncertain(store) {
  const text = useSyncExternalStore(store.subscribe, store.uncertain);
  return useMemo(() => new Set(text ? text.split(' ') : []), [text]);
}

export function PinLayer({ store, comments, pending, frame, scale, focus, onPin }) {
  const { meta, places } = useSyncExternalStore(store.subscribe, store.get);
  const shown = fanOut(comments.map(comment => { const place = placeOfPin(comment, { meta, places, frame }); return place ? { ...place, comment } : null; }).filter(Boolean), scale, frame);
  const writing = pending ? places.get(pendingId(pending)) : null;
  const first = pending ? (writing && writing.state === 'on' ? { left: writing.x, top: writing.y } : { left: pending.x * frame.width, top: pinPlace(pending, meta, frame).top }) : null;
  return (
    <Box className="h5-proto-pins" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {shown.map(pin => <Pin key={pin.comment.id} {...pin} scale={scale} focused={focus === pin.comment.id} onClick={event => onPin(pin.comment, event.currentTarget, pin.state)} />)}
      {first ? <Pin key="pending" pending state="on" left={first.left} top={first.top} scale={scale} /> : null}
    </Box>
  );
}

const TURN = { up: 0, right: 90, down: 180, left: 270 };
const nameOf = (state, n) => (state === 'out' ? tf('Comment {1}: scroll to it', n)
  : state === 'gone' ? tf('Comment {1}: place uncertain. The part it is about is not on this screen any more.', n)
    : state === 'hidden' ? tf('Comment {1}: place uncertain. The part it is about is not shown now.', n) : tf('Comment {1}', n));

// A numbered pin; an arrow with the number where its place is scrolled out of sight; a dashed one with a question mark where the place is uncertain. It lives
// inside the scaled frame (and inside the zoomed wrapper: `--h5-proto-zoom`), so it is scaled back to a constant size. `translate` and `transform` hold its
// place and size; the pulse has `scale` for itself.
function Pin({ comment, state, left, top, dx = 0, dy = 0, dir = '', scale, focused = false, pending = false, onClick }) {
  const open = pending || (comment && comment.status === 'open');
  const unsure = state === 'gone' || state === 'hidden';
  const out = state === 'out';
  const label = pending ? t('New comment') : nameOf(state, comment.n);
  const size = `(${1 / scale} / var(--h5-proto-zoom, 1))`;
  return (
    <ButtonBase className={`h5-proto-pin${pending ? ' h5-proto-pin-pending' : ''}`} data-comment={comment ? comment.id : undefined} data-state={state} data-dir={dir || undefined} disabled={pending} onClick={onClick}
      aria-label={label} title={label} style={{ left, top, translate: dx || dy ? `calc(${dx}px * ${size}) calc(${dy}px * ${size})` : undefined }}
      sx={theme => {
        const color = open ? theme.palette.primary.main : theme.palette.grey[600];
        const plain = !unsure && !out;
        const edge = unsure ? theme.palette.warning.main : out ? color : '#fff';
        return {
          position: 'absolute', width: PIN.size, height: PIN.size, m: `${-PIN.size / 2}px`, borderRadius: '50%', pointerEvents: pending ? 'none' : 'auto', transform: `scale(calc${size})`,
          bgcolor: plain ? color : theme.palette.background.paper, color: plain ? theme.palette.getContrastText(color) : theme.palette.text.primary,
          font: `600 ${plain ? 13 : 11}px/1 system-ui, sans-serif`, border: `2px ${unsure ? 'dashed' : 'solid'} ${edge}`, display: 'flex', flexDirection: dir === 'left' || dir === 'right' ? 'row' : 'column', alignItems: 'center', justifyContent: 'center',
          boxShadow: focused ? `0 0 0 4px ${alpha(theme.palette.primary.main, 0.5)}, 0 2px 6px rgba(0,0,0,0.5)` : '0 2px 6px rgba(0,0,0,0.5)',
          '& svg': { transform: `rotate(${TURN[dir] || 0}deg)`, flex: '0 0 auto', m: '-4px' },
          '&::after': { content: '""', position: 'absolute', inset: -8 },
        };
      }}>
      {out && (dir === 'up' || dir === 'left') ? <Icon name="chevronUp" size={18} /> : null}
      {pending ? '+' : unsure ? `${comment.n}?` : comment.n}
      {out && dir !== 'up' && dir !== 'left' ? <Icon name="chevronUp" size={18} /> : null}
    </ButtonBase>
  );
}
