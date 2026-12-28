// Holding a button of T-Attention to speak ("Hold to speak" in docs/design/attention-assignees.md; the steward's tile and the microphone of its box,
// "Voice conversation" in docs/design/attention-steward.md): a press of `holdMs` records, letting go on the button hands the words over, sliding away,
// Escape or a hidden page throws them away. The recording is assignee-voice.mjs; the box beside the button says who listens and for how long.
import { useEffect, useRef, useState } from 'react';
import Fade from '@mui/material/Fade';
import Paper from '@mui/material/Paper';
import Portal from '@mui/material/Portal';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { keep, t, tfill } from './common.jsx';
import { createRecorder } from './assignee-voice.mjs';

// `id`: the recorder's hidden box; `name`: the overlay is `#<name>-listening`. `ready(target)`: false refuses the recording (it said why itself).
// `onText(target, text)`: the words. `onClick(target, event)`: a short press or the keyboard. `onStart()`: a recording starts.
export function useHoldToSpeak({ ui, open = true, id, name, ready = null, onStart = null, onText, onClick }) {
  const theme = useTheme();
  const sizes = theme.assignees;
  const [voice, setVoice] = useState(null); // { id, name, cancel, since, rect, sending }
  const press = useRef(null);
  const suppress = useRef(false);
  const recorder = useRef(undefined);
  const voiceRef = useRef(null);
  const latest = useRef({});
  latest.current = { ready, onStart, onText, onClick };
  const showVoice = next => { voiceRef.current = next; setVoice(next); };

  const setUp = () => ui.actions.openSettings('translation');
  const recorderNow = () => {
    if (recorder.current === undefined) {
      recorder.current = createRecorder({ id });
      if (recorder.current) {
        recorder.current.onFail(detail => {
          showVoice(null);
          press.current = null;
          ui.notify(t(detail.message || 'Voice input failed'), 'error', detail.notConfigured ? { action: { label: 'Set up', run: setUp } } : undefined);
        });
      }
    }
    return recorder.current;
  };
  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer); if (recorder.current) recorder.current.dispose(); recorder.current = undefined; }, []);

  const startVoice = () => {
    const held = press.current;
    if (!held) return;
    suppress.current = true;
    if (latest.current.ready && !latest.current.ready(held.target)) return;
    const mic = recorderNow();
    if (!mic) { ui.notify(t('Voice input is not available in this browser'), 'error'); return; }
    if (!mic.enabled) { ui.notify(t('Voice input is turned off'), 'warning', { action: { label: 'Set up', run: setUp } }); return; }
    held.recording = true;
    if (latest.current.onStart) latest.current.onStart();
    const started = mic.start(() => { if (voiceRef.current && voiceRef.current.id === held.target.id) showVoice({ ...voiceRef.current, since: Date.now() }); });
    if (!started) { held.recording = false; return; }
    if (!mic.failure) showVoice({ id: held.target.id, name: held.target.name, cancel: false, since: 0, rect: held.rect, sending: false });
  };
  // Ends the press: `send` when the pointer was let go on the button, else the recording is thrown away.
  const endPress = send => {
    const held = press.current;
    press.current = null;
    if (!held) return;
    clearTimeout(held.timer);
    const mic = recorder.current;
    if (!held.recording) { if (mic) mic.unprime(); return; }
    if (!send || (voiceRef.current && voiceRef.current.cancel)) { mic.cancel(); showVoice(null); return; }
    if (voiceRef.current) showVoice({ ...voiceRef.current, sending: true });
    void mic.finish().then(({ text, failure }) => {
      showVoice(null);
      if (failure) return; // said by onFail
      if (!text) { ui.notify(t('Nothing heard'), 'info'); return; }
      latest.current.onText(held.target, text);
    });
  };
  const away = event => {
    const rect = press.current.rect;
    const dx = Math.max(rect.left - event.clientX, 0, event.clientX - rect.right);
    const dy = Math.max(rect.top - event.clientY, 0, event.clientY - rect.bottom);
    return Math.hypot(dx, dy) > sizes.away;
  };
  // `target`: { id, name }.
  const props = target => ({
    onPointerDown: event => {
      if (event.button || press.current || voiceRef.current) return;
      suppress.current = false;
      const node = event.currentTarget;
      try { node.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
      const mic = recorderNow();
      if (mic && mic.enabled) mic.prime();
      press.current = { target, pointerId: event.pointerId, rect: node.getBoundingClientRect(), recording: false, timer: setTimeout(startVoice, sizes.holdMs) };
    },
    onPointerMove: event => {
      const held = press.current;
      if (!held || held.pointerId !== event.pointerId) return;
      const gone = away(event);
      if (!held.recording) { if (gone) { suppress.current = true; endPress(false); } return; }
      if (voiceRef.current && voiceRef.current.cancel !== gone) showVoice({ ...voiceRef.current, cancel: gone });
    },
    onPointerUp: event => {
      if (!press.current || press.current.pointerId !== event.pointerId) return;
      if (latest.current.onStart && press.current.recording) latest.current.onStart(); // the release is a gesture too (speech on iOS)
      endPress(!away(event));
    },
    onPointerCancel: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(false); },
    onLostPointerCapture: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(false); },
    onContextMenu: event => event.preventDefault(),
    onClick: event => {
      if (suppress.current) { suppress.current = false; return; }
      latest.current.onClick(target, event);
    },
  });
  // Escape and a hidden page end a recording without sending it.
  useEffect(() => {
    const key = event => { if (event.key === 'Escape' && press.current && press.current.recording) { event.preventDefault(); event.stopImmediatePropagation(); endPress(false); } };
    const hidden = () => { if (document.hidden) endPress(false); };
    window.addEventListener('keydown', key, true);
    document.addEventListener('visibilitychange', hidden);
    return () => { window.removeEventListener('keydown', key, true); document.removeEventListener('visibilitychange', hidden); };
  });
  useEffect(() => { if (!open) endPress(false); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return { props, overlay: <Listening name={name} voice={voice} touch={ui.get().input !== 'pointer'} /> };
}

// ---- While a button is held ----
const HEIGHT = 140; // room kept for the box
function Listening({ name, voice, touch }) {
  const theme = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const since = voice ? voice.since : 0;
  useEffect(() => {
    if (!since) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [since]);
  if (!voice) return null;
  const seconds = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const width = theme.assignees.listening;
  // With a pointer beside the button; above it where the window has no room at its right (the microphone of an input box).
  const beside = () => (voice.rect.right + 8 + width + 8 <= window.innerWidth
    ? { top: Math.max(8, Math.min(voice.rect.top, window.innerHeight - HEIGHT)), left: voice.rect.right + 8, width }
    : { top: Math.max(8, voice.rect.top - HEIGHT), left: Math.max(8, voice.rect.right - width), width });
  const place = touch ? { top: 'calc(env(safe-area-inset-top, 0px) + 8px)', left: 8, right: 8 } : beside();
  return (
    <Portal>
      <Fade in appear>
        <Paper
          id={`${name}-listening`} role="status" elevation={8} data-cancel={voice.cancel ? 'true' : undefined}
          sx={{ position: 'fixed', zIndex: theme.zIndex.tooltip, px: 2, py: 1.5, textAlign: 'center', pointerEvents: 'none', ...place }}
        >
          <Typography variant="subtitle1" component="p" translate="no">{tfill('Listening to {1}\u2026', keep(voice.name))}</Typography>
          <Typography variant="h6" component="p" className={`${name}-timer`} sx={{ fontVariantNumeric: 'tabular-nums', color: since ? 'primary.light' : 'text.disabled' }}>{clock}</Typography>
          <Typography variant="caption" component="p" sx={{ color: voice.cancel ? 'error.light' : 'text.secondary' }}>
            {voice.sending ? t('Sending\u2026') : voice.cancel ? t('Release to cancel') : t('Release to send \u00b7 slide away to cancel')}
          </Typography>
        </Paper>
      </Fade>
    </Portal>
  );
}
