import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Paper from '@mui/material/Paper';
import Slide from '@mui/material/Slide';
import Slider from '@mui/material/Slider';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { api, errorText, named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import './learn-icons.mjs';
import { NAV_WIDTH } from './columns.mjs';
import { TOUCH } from './theme.mjs';
import {
  MAX_WORDS, RANGES, afterEnd, cleanCues, cueAt, cueStart, estimateCues, formatTime, lineParts, makingText, mixSummary, nextIndex, nextRepeat,
  normalizeSet, pickRecentSet, prevIndex, rangeKnown, rangeLabel, rangeOf, trackSeconds, wordsIn,
} from './learn-listen.mjs';
import { audioUrl, createListenApi, listenError, readyProblem } from './learn-listen-api.mjs';

// Listen, the recent-words radio of the Learn page (its own lazy chunk, screen-learn-listen.jsx, loaded when the Listen card of the Learn home is
// tapped; "Listen" in docs/design/learn-english-page.md). The server writes short stories and dialogues with the person's recent words and reads
// them with the Bailian voice; this player plays them one after the other like music:
// - one HTMLAudioElement for the tracks (the server's WAV of each track; the next one is set when one ends, so it goes on by itself, also with the
//   screen locked), the Media Session (title, previous / next, seek) for the lock screen and the headphone buttons, and the audio session type
//   'playback' while it plays (restored when the player goes);
// - the line being read follows the cues of the track (tap a line to hear it from there), with the recent words of that line marked;
// - shapes: 'full' (a full-screen page on a phone, a side panel right of the Learn page on a computer) and 'mini' (a bar at the bottom of Learn that
//   keeps playing while the person moves inside Learn). Learn draws the player at one place of its tree, so changing the shape keeps the playback;
//   closing Learn ends it.

const listenApi = createListenApi(api);
const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
const plural = (n, one, many) => (n === 1 ? t(one) : tf(many, n));
export const MINI_HEIGHT = 64;
export const SIDE_WIDTH = 400;
const PHONE_ROOT = { top: 0, bottom: 'auto', height: 'calc(var(--h5-height, 100dvh) - var(--h5-bnav-space, 0px))', transform: 'translateZ(0)' };
const PAPER = { backgroundImage: 'none', bgcolor: 'background.default' };
const KIND_LABELS = { story: 'Story', dialogue: 'Dialogue' };
const REPEAT_LABELS = { off: 'Repeat: off', all: 'Repeat all', track: 'Repeat this track' };
const CHIP_SX = theme => ({ height: 20, typography: 'caption', fontWeight: 'fontWeightMedium', color: 'primary.main', bgcolor: alpha(theme.palette.primary.main, 0.12), '& .MuiChip-label': { px: 1 } });
const modalAbove = () => [...document.body.children].some(el => el.classList && el.classList.contains('MuiModal-root') && !el.classList.contains('MuiModal-hidden'));

// Waiting for a make that another request started: the server's own limit for one is about six minutes (two model tries of 180 s at most).
export const MAKE_WAIT_MS = 6 * 60 * 1000;
export const MAKE_POLL_MS = 4000;
const isMakeBusy = failure => listenError({ status: failure && failure.status, message: '', code: failure && failure.data && failure.data.code, raw: failure && failure.message }).kind === 'making';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Polls GET /sets until a set for the range that was not there before appears (then it is read and returned), or null when the page is gone or the
// make that was running ended with a set of another range (the caller asks to make again). Past the deadline it fails like any other error.
async function waitForSet(days, list, known, deadline, live) {
  while (live()) {
    if (Date.now() >= deadline) throw new Error('The mix is taking too long. Try again.');
    await pause(MAKE_POLL_MS);
    if (!live()) return null;
    const sets = await listenApi.sets().catch(() => null);
    if (!sets || !live()) continue;
    const added = sets.filter(one => one && !known.has(String(one.id)));
    const recent = pickRecentSet(added, days);
    if (recent) {
      const set = normalizeSet(await listenApi.set(recent.id).catch(() => null), null, list);
      if (set && set.tracks.length) return set;
    }
    if (added.length) { added.forEach(one => known.add(String(one.id))); return null; }
  }
  return null;
}

// ── The mix: the words of the range, then today's mix of that range or a new one ──
function useMix(settings, setSettings, speedRef) {
  const [range, setRange] = useState(() => rangeOf(settings));
  const chosen = useRef(false);
  const [mix, setMix] = useState({ status: 'loading', words: [], set: null, error: null, startedAt: 0 });
  const seq = useRef(0);
  const load = useCallback(async (days, { fresh = false } = {}) => {
    seq.current += 1;
    const mine = seq.current;
    const live = () => mine === seq.current;
    setMix(prev => ({ ...prev, status: 'loading', error: null, set: fresh ? prev.set : null }));
    let list = [];
    let before = null; // the saved sets seen before the make
    try {
      const words = await listenApi.words(days, MAX_WORDS);
      if (!live()) return;
      list = Array.isArray(words && words.words) ? words.words : [];
      const problem = readyProblem(words);
      if (problem) { setMix({ status: 'error', words: list, set: null, error: problem, startedAt: 0 }); return; }
      if (!list.length) { setMix({ status: 'empty', words: list, set: null, error: null, startedAt: 0 }); return; }
      if (!fresh) {
        before = await listenApi.sets().catch(() => []);
        const recent = pickRecentSet(before, days);
        if (!live()) return;
        if (recent) {
          const set = normalizeSet(await listenApi.set(recent.id).catch(() => null), null, list);
          if (!live()) return;
          if (set && set.tracks.length) { setMix({ status: 'ready', words: list, set, error: null, startedAt: 0 }); return; }
        }
      }
      setMix(prev => ({ ...prev, status: 'making', words: list, error: null, startedAt: Date.now() }));
      const known = new Set((before || await listenApi.sets().catch(() => [])).map(one => String(one && one.id)));
      if (!live()) return;
      const makeOnce = async () => normalizeSet(await listenApi.make({ days, max: MAX_WORDS, speed: speedRef.current, fresh }), null, list);
      const deadline = Date.now() + MAKE_WAIT_MS;
      let set = null;
      // A make of this owner is already running (this page was closed and opened again, or another device started it): the server allows one at a
      // time and keeps working, so wait here, in the same "making" state, for the set it saves, then show it as if this page had made it.
      for (let done = false; !done;) {
        try { set = await makeOnce(); done = true; } catch (failure) {
          if (!isMakeBusy(failure)) throw failure;
          set = await waitForSet(days, list, known, deadline, live);
          if (!live()) return;
          done = set !== null;
        }
      }
      if (!live()) return;
      if (!set || !set.tracks.length) throw new Error('The mix came back empty. Try again.');
      setMix({ status: 'ready', words: list, set, error: null, startedAt: 0 });
    } catch (failure) {
      if (!live()) return;
      const error = listenError({ status: failure && failure.status, message: errorText(failure), code: failure && failure.data && failure.data.code, raw: failure && failure.message });
      setMix(prev => ({ ...prev, status: 'error', error }));
    }
  }, [speedRef]);
  useEffect(() => { void load(range); return () => { seq.current += 1; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the player opens; a make still running goes on at the server
  // The settings may arrive after the player opened: their range, until the person picks one here.
  const stored = settings ? settings.listen_days : undefined;
  useEffect(() => {
    const next = rangeOf(settings);
    if (!chosen.current && settings && next !== range) { setRange(next); void load(next); }
  }, [stored]); // eslint-disable-line react-hooks/exhaustive-deps -- only a new stored value
  const choose = next => {
    if (mix.status === 'making' || (next === range && mix.status !== 'error')) return;
    chosen.current = true;
    setRange(next);
    // A preference of the person: the shared learning settings keep it when the server knows `listen_days` (else it lasts while the page is open).
    if (rangeKnown(settings)) api('PUT', '/api/learn/settings', { listen_days: next }).then(value => { if (value && setSettings) setSettings(value); }, () => {});
    void load(next);
  };
  return { range, choose, mix, load };
}

// ── Playback: one audio element, the playlist, the cues, the Media Session ──
function usePlayback(set, { onPlay, hush }) {
  const audio = useMemo(() => (typeof window !== 'undefined' && typeof window.Audio === 'function' ? new window.Audio() : null), []);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [speed, setSpeed] = useState('normal');
  const [repeat, setRepeat] = useState('all'); // the playlist loops like music until the person changes it
  const [failed, setFailed] = useState('');
  const [, setCuesSeen] = useState(0);
  const cues = useRef(new Map()); // `${set}|${track}|${speed}` -> { duration, cues } (or a promise while it is asked)
  const loaded = useRef(''); // the key of the track whose audio is the element's source
  const pending = useRef(null); // { line, ratio }: where to go once the audio (and its cues) are known
  const session = useRef(null);
  const lastPosition = useRef(0);
  const st = useRef({});
  st.current = { set, index, speed, repeat, time, playing };
  // Read through the ref: the element's handlers were made at the first render.
  const keyOf = (track, at) => `${st.current.set ? st.current.set.id : ''}|${track ? track.id : ''}|${at}`;
  const cuesOf = (track, at) => { const value = cues.current.get(keyOf(track, at)); return value && !value.then ? value : null; };

  const ensureCues = useCallback((track, at) => {
    const now = st.current.set;
    if (!now || !track) return Promise.resolve(null);
    const key = `${now.id}|${track.id}|${at}`;
    const have = cues.current.get(key);
    if (have) return have.then ? have : Promise.resolve(have);
    const asked = listenApi.cues(now.id, track.id, at).then(value => {
      const out = { duration: Number(value && value.duration) || 0, cues: cleanCues(value) };
      cues.current.set(key, out);
      setCuesSeen(n => n + 1);
      return out;
    }, () => { cues.current.delete(key); return null; });
    cues.current.set(key, asked);
    return asked;
  }, []);

  // The audio session: 'playback' while Listen plays (music-like listening, not mixed), the previous type back when the player goes.
  const claimSession = () => {
    if (session.current) return;
    try {
      const value = navigator.audioSession;
      if (!value || value.type === 'play-and-record') return;
      const previous = value.type;
      value.type = 'playback';
      if (value.type === 'playback') session.current = { value, previous };
    } catch { /* the browser owns the audio session */ }
  };
  const releaseSession = () => {
    const entry = session.current;
    session.current = null;
    try { if (entry && entry.value.type === 'playback') entry.value.type = entry.previous; } catch { /* the browser owns the audio session */ }
  };

  const durationNow = () => {
    const track = st.current.set && st.current.set.tracks[st.current.index];
    const known = cuesOf(track, st.current.speed);
    if (audio && Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    return (known && known.duration) || 0;
  };
  const applyPending = () => {
    const want = pending.current;
    if (!want || !audio || !(audio.readyState >= 1)) return;
    const track = st.current.set && st.current.set.tracks[st.current.index];
    const known = cuesOf(track, st.current.speed);
    let at = null;
    if (want.line !== null && want.line !== undefined) {
      at = known ? cueStart(known.cues, want.line) : null;
      if (at === null && !known) return; // wait for the cues
      if (at === null) at = cueStart(estimateCues(track.lines, durationNow()), want.line);
    }
    if (at === null && want.ratio > 0) at = want.ratio * durationNow();
    pending.current = null;
    if (at !== null && at > 0) { try { audio.currentTime = at; setTime(at); } catch { /* not seekable yet */ } }
  };

  const playNow = () => {
    if (!audio) return;
    if (onPlay) onPlay();
    claimSession();
    setFailed('');
    let result = null;
    try { result = audio.play(); } catch (error) { result = Promise.reject(error); }
    if (result && typeof result.catch === 'function') {
      result.catch(error => {
        setPlaying(false);
        setWaiting(false);
        if (!error || error.name !== 'AbortError') setFailed(error && error.name === 'NotAllowedError' ? t('Tap Play to start.') : t('This track could not be played.'));
      });
    }
  };
  // Track `to` at `at` speed: its audio as the source (from where `pending` says), its cues, and the cues of the next track asked for early (the
  // server may still be making its audio).
  const start = (to, { at = st.current.speed, play = true, line = null, ratio = 0 } = {}) => {
    const now = st.current.set;
    const track = now && now.tracks[to];
    if (!audio || !track) return;
    st.current = { ...st.current, index: to, speed: at };
    setIndex(to);
    setTime(0);
    setLength(0);
    pending.current = line !== null || ratio > 0 ? { line, ratio } : null;
    loaded.current = keyOf(track, at);
    audio.preload = 'auto';
    audio.src = audioUrl(now.id, track.id, at);
    if (play) playNow();
    void ensureCues(track, at).then(() => applyPending());
    const after = nextIndex(to, now.tracks.length, 'all');
    if (after >= 0 && after !== to) void ensureCues(now.tracks[after], at);
  };

  const act = useRef({});
  act.current = {
    toggle() {
      const now = st.current.set;
      if (!audio || !now || !now.tracks.length) return;
      const track = now.tracks[st.current.index];
      if (loaded.current !== keyOf(track, st.current.speed)) { start(st.current.index); return; }
      if (audio.paused) playNow(); else audio.pause();
    },
    play() { if (audio && audio.paused) act.current.toggle(); },
    pause() { if (audio && !audio.paused) audio.pause(); },
    playTrack(to) { start(to); },
    next() {
      const now = st.current.set;
      if (!now) return;
      const to = nextIndex(st.current.index, now.tracks.length, st.current.repeat);
      if (to >= 0) start(to);
    },
    prev() {
      const now = st.current.set;
      if (!now) return;
      const to = prevIndex(st.current.index, now.tracks.length, audio ? audio.currentTime : 0, st.current.repeat);
      if (to === st.current.index && loaded.current) act.current.seek(0);
      else if (to >= 0) start(to);
    },
    seek(seconds) {
      if (!audio || !loaded.current) return;
      const value = Math.max(0, Math.min(Number(seconds) || 0, durationNow() || Number(seconds) || 0));
      try { audio.currentTime = value; } catch { /* not seekable yet */ }
      setTime(value);
    },
    seekBy(delta) { if (audio) act.current.seek(audio.currentTime + delta); },
    seekLine(line, starts) {
      const track = st.current.set && st.current.set.tracks[st.current.index];
      if (!track) return;
      if (!loaded.current) { start(st.current.index, { line }); return; }
      const at = cueStart(starts, line);
      if (at !== null) act.current.seek(at);
      if (audio.paused) playNow();
    },
    speed(next) {
      if (next === st.current.speed) return;
      const wasPlaying = audio && !audio.paused;
      const track = st.current.set && st.current.set.tracks[st.current.index];
      const known = cuesOf(track, st.current.speed);
      const line = known && known.cues.length ? cueAt(known.cues, audio ? audio.currentTime : 0) : null;
      const total = durationNow();
      const ratio = total > 0 && audio ? audio.currentTime / total : 0;
      setSpeed(next);
      if (loaded.current && track) start(st.current.index, { at: next, play: wasPlaying, line, ratio });
      else st.current = { ...st.current, speed: next };
    },
    repeat() { setRepeat(value => nextRepeat(value)); },
  };

  // The element's events.
  useEffect(() => {
    if (!audio) return undefined;
    const position = force => {
      const ms = navigator.mediaSession;
      const total = durationNow();
      if (!ms || typeof ms.setPositionState !== 'function' || !(total > 0)) return;
      const nowMs = Date.now();
      if (!force && nowMs - lastPosition.current < 1000) return;
      lastPosition.current = nowMs;
      try { ms.setPositionState({ duration: total, playbackRate: audio.playbackRate || 1, position: Math.min(Math.max(0, audio.currentTime || 0), total) }); } catch { /* an older browser */ }
    };
    const on = {
      timeupdate: () => { setTime(audio.currentTime || 0); position(false); },
      loadedmetadata: () => { setLength(durationNow()); applyPending(); position(true); },
      durationchange: () => setLength(durationNow()),
      play: () => setPlaying(true),
      playing: () => { setPlaying(true); setWaiting(false); },
      pause: () => setPlaying(false),
      waiting: () => setWaiting(true),
      canplay: () => setWaiting(false),
      seeked: () => position(true),
      error: () => { if (!loaded.current) return; setPlaying(false); setWaiting(false); setFailed(t('This track could not be played.')); },
      ended: () => {
        const now = st.current.set;
        const to = afterEnd(st.current.index, now ? now.tracks.length : 0, st.current.repeat);
        if (to < 0) { setPlaying(false); return; }
        if (to === st.current.index) { try { audio.currentTime = 0; } catch { /* reloads below */ } playNow(); return; }
        start(to);
      },
    };
    for (const [name, handler] of Object.entries(on)) audio.addEventListener(name, handler);
    return () => { for (const [name, handler] of Object.entries(on)) audio.removeEventListener(name, handler); };
  }, [audio]); // eslint-disable-line react-hooks/exhaustive-deps -- the handlers read the refs

  // Lock screen and headphones (Media Session): the handlers once, the title with each track, the state with each play and pause.
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
    if (!ms || typeof ms.setActionHandler !== 'function') return undefined;
    const handlers = {
      play: () => act.current.play(),
      pause: () => act.current.pause(),
      previoustrack: () => act.current.prev(),
      nexttrack: () => act.current.next(),
      seekto: details => act.current.seek(details && details.seekTime),
      seekbackward: details => act.current.seekBy(-((details && details.seekOffset) || 10)),
      seekforward: details => act.current.seekBy((details && details.seekOffset) || 10),
    };
    for (const [name, handler] of Object.entries(handlers)) { try { ms.setActionHandler(name, handler); } catch { /* not supported here */ } }
    return () => {
      for (const name of Object.keys(handlers)) { try { ms.setActionHandler(name, null); } catch { /* not supported here */ } }
      try { ms.metadata = null; ms.playbackState = 'none'; } catch { /* an older browser */ }
    };
  }, []);
  const track = set ? set.tracks[index] : null;
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
    if (!ms || !track || typeof window.MediaMetadata !== 'function') return;
    try { ms.metadata = new window.MediaMetadata({ title: track.title || t('Listen'), artist: 'T-Agent Learn', album: t('Listen · Recent words') }); } catch { /* an older browser */ }
  }, [track && track.id, set && set.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a new track
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
    if (ms && loaded.current) { try { ms.playbackState = playing ? 'playing' : 'paused'; } catch { /* an older browser */ } }
  }, [playing]);

  // A new mix: the old audio goes, the first track is next.
  useEffect(() => {
    if (audio) { audio.pause(); audio.removeAttribute('src'); }
    loaded.current = '';
    pending.current = null;
    setIndex(0); setTime(0); setLength(0); setPlaying(false); setWaiting(false); setFailed('');
  }, [set && set.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a new set only
  // A practice session opened in Learn: Listen pauses (its sound would cover the cards).
  useEffect(() => { if (hush && audio && !audio.paused) audio.pause(); }, [hush, audio]);
  // The player goes (Learn closes, or the person closes it): the sound stops and the audio session is given back.
  useEffect(() => () => {
    if (audio) { audio.pause(); audio.removeAttribute('src'); try { audio.load(); } catch { /* a stand-in element */ } }
    releaseSession();
  }, [audio]); // eslint-disable-line react-hooks/exhaustive-deps -- on unmount

  const known = cuesOf(track, speed);
  const total = length || (known && known.duration) || (track ? trackSeconds(track, 0, speed) : 0);
  const starts = known && known.cues.length ? known.cues : track ? estimateCues(track.lines, total) : [];
  const line = track ? Math.max(0, cueAt(starts, time)) : 0;
  const durations = {};
  if (set) for (const one of set.tracks) { const value = cuesOf(one, speed); if (value && value.duration) durations[one.id] = value.duration; }
  if (track && length) durations[track.id] = length;
  return { audio, index, track, playing, time, total, waiting, speed, repeat, failed, line, starts, durations, started: Boolean(loaded.current), act: act.current };
}

// ── The player ──
export function ListenPlayer({ shape, phone, pane = false, settings, setSettings, hush = false, onShape, onClose, onPlay, openVoiceSettings, openTranslator }) {
  const speedRef = useRef('normal');
  const { range, choose, mix, load } = useMix(settings, setSettings, speedRef);
  const set = mix.set;
  const play = usePlayback(set, { onPlay, hush });
  speedRef.current = play.speed;
  const [gist, setGist] = useState(false);
  const full = shape === 'full';
  // Room for the mini bar (and the side panel on a computer): Learn's pages end above it.
  useEffect(() => {
    const style = document.documentElement.style;
    if (shape === 'mini') style.setProperty('--h5-learn-mini', `${MINI_HEIGHT}px`); else style.removeProperty('--h5-learn-mini');
    if (!phone && full) style.setProperty('--h5-learn-side', `${SIDE_WIDTH}px`); else style.removeProperty('--h5-learn-side');
    return () => { style.removeProperty('--h5-learn-mini'); style.removeProperty('--h5-learn-side'); };
  }, [shape, phone, full]);
  // Leaving the full player: to the mini bar while there is something to play on, else closed.
  const leave = () => { if (play.started) onShape('mini'); else onClose(); };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  // Computer: Escape leaves the side panel before Learn takes it.
  useEffect(() => {
    if (phone || !full) return undefined;
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || modalAbove()) return;
      event.preventDefault();
      leaveRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [phone, full]);

  const body = (
    <ListenBody mix={mix} range={range} choose={choose} load={load} play={play} gist={gist} setGist={setGist} phone={phone}
      openVoiceSettings={openVoiceSettings} openTranslator={openTranslator} />
  );
  const transport = set ? <Transport play={play} set={set} /> : null;
  const title = t('Listen · Recent words');
  const mini = shape === 'mini' ? <MiniBar play={play} set={set} phone={phone} pane={pane} onExpand={() => onShape('full')} onClose={onClose} /> : null;
  if (phone) {
    return (
      <>
        <Dialog id="h5-learn-listen" open={full} fullScreen onClose={leave} aria-labelledby="h5-learn-listen-title" sx={PHONE_ROOT}
          slots={{ transition: Slide }} slotProps={{ transition: { direction: 'up' }, paper: { className: 'h5-learn-listen-page', sx: PAPER } }}>
          <AppBar position="static" color="default" enableColorOnDark elevation={0} sx={{ borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
            <Toolbar disableGutters sx={{ minHeight: 56, px: 0.5, gap: 0.5 }}>
              <IconButton id="h5-learn-listen-back" onClick={leave} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
              <Typography id="h5-learn-listen-title" variant="subtitle1" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0, fontWeight: 500 }}>{title}</Typography>
            </Toolbar>
          </AppBar>
          <Box className="h5-learn-listen-scroll" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: 2, display: 'flex', flexDirection: 'column', gap: 2, '& > *': { flexShrink: 0 } }}>{body}</Box>
          {transport ? <Box sx={{ flexShrink: 0, borderTop: 1, borderColor: 'divider', px: 2, pt: 1, pb: 1.5 }}>{transport}</Box> : null}
        </Dialog>
        {mini}
      </>
    );
  }
  return (
    <>
      {full ? (
        <Box id="h5-learn-listen" role="region" aria-labelledby="h5-learn-listen-title" data-layout="side"
          sx={{ position: 'fixed', top: 0, right: 0, bottom: 0, width: SIDE_WIDTH, zIndex: 1256, display: 'flex', flexDirection: 'column', bgcolor: 'background.default', color: 'text.primary', borderLeft: 1, borderColor: 'divider' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 64, pl: 3, pr: 1.5, flexShrink: 0 }}>
            <Typography id="h5-learn-listen-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{title}</Typography>
            <IconButton id="h5-learn-listen-minimize" onClick={() => onShape('mini')} {...named(t('Minimize player'))}><Icon name="chevronDown" size={20} /></IconButton>
            <IconButton id="h5-learn-listen-close" onClick={onClose} {...named(t('Close player'))}><Icon name="close" size={20} /></IconButton>
          </Box>
          <Box className="h5-learn-listen-scroll" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: 3, pb: 2, display: 'flex', flexDirection: 'column', gap: 2, '& > *': { flexShrink: 0 } }}>{body}</Box>
          {transport ? <Box sx={{ flexShrink: 0, borderTop: 1, borderColor: 'divider', px: 3, pt: 1, pb: 2 }}>{transport}</Box> : null}
        </Box>
      ) : null}
      {mini}
    </>
  );
}

function ListenBody({ mix, range, choose, load, play, gist, setGist, phone, openVoiceSettings, openTranslator }) {
  const set = mix.set;
  const busy = mix.status === 'loading' || mix.status === 'making';
  const summary = set ? mixSummary(set, play.durations, play.speed) : null;
  const words = set ? set.words : mix.words;
  const parts = summary ? [plural(summary.words, '1 recent word', '{1} recent words'), plural(summary.tracks, '1 track', '{1} tracks'), tf('{1} min', summary.minutes)]
    : words.length ? [plural(words.length, '1 recent word', '{1} recent words')] : [];
  return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
          <Typography id="h5-learn-listen-mix" variant="subtitle1" component="h3" sx={{ fontWeight: 500, lineHeight: 1.3 }}>{t("Today's mix")}</Typography>
          <Typography id="h5-learn-listen-summary" variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{parts.join(' · ') || ' '}</Typography>
        </Box>
        <Button id="h5-learn-listen-play-all" variant="contained" disabled={!set} startIcon={<Icon name="listenPlay" size={18} />} onClick={() => play.act.playTrack(0)}>{t('Play all')}</Button>
      </Box>
      <Box id="h5-learn-listen-ranges" role="group" aria-label={t('Words from')} sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {RANGES.map(value => {
          const on = value === range;
          return (
            <Chip key={value} id={`h5-learn-listen-range-${value}`} label={t(rangeLabel(value))} clickable aria-pressed={on ? 'true' : 'false'}
              color={on ? 'primary' : 'default'} variant={on ? 'filled' : 'outlined'} disabled={mix.status === 'making'} onClick={() => choose(value)}
              sx={{ [TOUCH]: { height: 44, borderRadius: 22 } }} />
          );
        })}
      </Box>
      <MixState mix={mix} range={range} load={load} openVoiceSettings={openVoiceSettings} openTranslator={openTranslator} />
      {set ? (
        <>
          <List id="h5-learn-listen-tracks" disablePadding aria-label={t('Tracks')} sx={{ mx: phone ? -2 : -3 }}>
            {set.tracks.map((track, i) => {
              const current = i === play.index;
              return (
                <ListItemButton key={track.id} className="h5-learn-listen-track" data-index={i} selected={current} aria-current={current ? 'true' : undefined}
                  onClick={() => play.act.playTrack(i)} sx={{ minHeight: 56, px: phone ? 2 : 3, gap: 1.5 }}>
                  <Box aria-hidden="true" sx={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center', color: current ? 'primary.main' : 'text.secondary', typography: 'body2', fontVariantNumeric: 'tabular-nums' }}>
                    {current && play.playing ? <Icon name="listenPlay" size={18} /> : i + 1}
                  </Box>
                  <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
                    <Typography variant="body1" noWrap translate="no" sx={{ color: current ? 'primary.main' : 'text.primary' }}>{track.title || tf('Track {1}', i + 1)}</Typography>
                    <Chip size="small" label={t(KIND_LABELS[track.kind])} sx={CHIP_SX} />
                  </Box>
                  <Typography variant="caption" color="text.secondary" className="h5-learn-listen-length" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                    {formatTime(trackSeconds(track, play.durations[track.id], play.speed))}
                  </Typography>
                </ListItemButton>
              );
            })}
          </List>
          <NowPlaying play={play} set={set} gist={gist} setGist={setGist} phone={phone} />
          {set.missing.length ? (
            <Typography id="h5-learn-listen-missing" variant="caption" component="p" color="text.secondary" sx={{ m: 0 }}>
              {t('Not in this mix:')} <Box component="span" translate="no">{set.missing.map(word => word.word).join(', ')}</Box>
            </Typography>
          ) : null}
          <Box>
            <Button id="h5-learn-listen-new" variant="outlined" disabled={busy} startIcon={<Icon name="reload" size={18} />} onClick={() => load(range, { fresh: true })}>{t('Make a new mix')}</Button>
          </Box>
        </>
      ) : null}
    </>
  );
}

// Loading, the mix being written, no words, and the errors (no Bailian key, no model, an engine without Listen, anything else).
function MixState({ mix, range, load, openVoiceSettings, openTranslator }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (mix.status !== 'making') return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [mix.status]);
  if (mix.status === 'loading') {
    return (
      <Box id="h5-learn-listen-loading">
        <LinearProgress sx={{ height: 4, borderRadius: 2 }} aria-label={t('Loading…')} />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('Loading…')}</Typography>
      </Box>
    );
  }
  if (mix.status === 'making') {
    const elapsed = Math.max(0, now - mix.startedAt);
    return (
      <Card id="h5-learn-listen-making" sx={{ p: 2 }} role="status">
        <Typography variant="body1" id="h5-learn-listen-making-text">{t(makingText(elapsed))}</Typography>
        <LinearProgress sx={{ height: 4, borderRadius: 2, my: 1.5 }} aria-label={t('Writing your listening…')} />
        <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
          {t('A new mix usually takes one to three minutes.')} {tf('{1} s', Math.round(elapsed / 1000))}
        </Typography>
      </Card>
    );
  }
  if (mix.status === 'empty') {
    return (
      <Card id="h5-learn-listen-empty" sx={{ p: 2 }}>
        <Typography variant="subtitle1" component="p" sx={{ fontWeight: 500 }}>{range === 'due' ? t('No words are due now') : tf('No words learned in the last {1} days', range)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('Pick a longer range, or learn a few words first.')}</Typography>
      </Card>
    );
  }
  if (mix.status !== 'error' || !mix.error) return null;
  const { kind, message } = mix.error;
  if (kind === 'voice') {
    return (
      <Card id="h5-learn-listen-no-voice" sx={{ p: 2 }}>
        <Typography variant="subtitle1" component="p" sx={{ fontWeight: 500 }}>{t('Listening needs the Bailian voice')}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('The stories and dialogues are read by the Bailian voice. Add its API key in Learn settings → Audio → Voice.')}</Typography>
        <Button id="h5-learn-listen-voice-settings" sx={{ mt: 1, ml: -1 }} onClick={openVoiceSettings}>{t('Open voice settings')}</Button>
      </Card>
    );
  }
  if (kind === 'model') {
    return (
      <Card id="h5-learn-listen-no-model" sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">{t('Set up the translation service in Settings')}</Typography>
        <Button id="h5-learn-listen-translator" sx={{ mt: 1, ml: -1 }} onClick={openTranslator}>{t('Open Settings')}</Button>
      </Card>
    );
  }
  const text = kind === 'older' ? t('This engine cannot make listening mixes yet. Update it first.')
    : kind === 'busy' ? t('Too many requests right now. Try again in a moment.') : message || t('Could not make the mix.');
  return (
    <Alert id="h5-learn-listen-error" severity="error" action={<Button color="inherit" size="small" onClick={() => load(range)}>{t('Retry')}</Button>}>{text}</Alert>
  );
}

// The line being read, big, with the line before and after dimmed (tap one to hear it from there); the gist in Chinese; the recent words, those of
// the current line marked.
function NowPlaying({ play, set, gist, setGist, phone }) {
  const track = play.track;
  if (!track) return null;
  const around = phone ? 1 : 2;
  const from = Math.max(0, play.line - around);
  const shown = track.lines.slice(from, play.line + around + 1).map((line, k) => ({ ...line, i: from + k }));
  const current = track.lines[play.line] || track.lines[0];
  const hits = current ? wordsIn(current.text, set.words) : new Set();
  return (
    <Card id="h5-learn-listen-now" sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="overline" component="p" color="text.secondary" sx={{ lineHeight: 1.6 }}>{t('Now playing')}</Typography>
      <Box id="h5-learn-listen-lines" translate="no" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mx: -1 }}>
        {shown.map(line => {
          const on = line.i === play.line;
          return (
            <ButtonBase key={line.i} className="h5-learn-listen-line" data-line={line.i} data-current={on ? 'true' : undefined} id={on ? 'h5-learn-listen-line' : undefined}
              onClick={() => play.act.seekLine(line.i, play.starts)} aria-label={tf('Play from: {1}', line.text)}
              sx={{ display: 'block', textAlign: 'left', borderRadius: 1, px: 1, py: 0.5, minHeight: 44, width: '100%', typography: on ? 'h6' : 'body1', fontWeight: on ? 500 : 400, color: on ? 'text.primary' : 'text.disabled' }}>
              {line.speaker ? <Box component="span" sx={{ typography: 'caption', color: 'text.secondary', mr: 1 }}>{line.speaker}</Box> : null}
              {lineParts(line.text, on ? set.words : []).map((part, n) => (
                part.id === null ? <span key={n}>{part.text}</span>
                  : <Box key={n} component="span" className="h5-learn-listen-hit" sx={{ color: 'primary.main', textDecoration: 'underline', textUnderlineOffset: '0.2em' }}>{part.text}</Box>
              ))}
            </ButtonBase>
          );
        })}
      </Box>
      {track.gist ? (
        <Box>
          <Button id="h5-learn-listen-gist-toggle" size="small" aria-expanded={gist ? 'true' : 'false'} onClick={() => setGist(!gist)} sx={{ ml: -1 }}>{gist ? t('Hide gist') : t('Show gist')}</Button>
          {gist ? <Typography id="h5-learn-listen-gist" variant="body2" color="text.secondary" lang="zh" sx={{ mt: 0.5 }}>{track.gist}</Typography> : null}
        </Box>
      ) : null}
      {track.grammar ? (
        <Box id="h5-learn-listen-grammar" sx={{ borderLeft: 3, borderColor: 'primary.main', pl: 1.5 }}>
          <Typography variant="overline" color="text.secondary" component="div">{t('Grammar')}</Typography>
          <Typography variant="subtitle2" translate="no">{track.grammar}</Typography>
          {track.grammarZh ? <Typography variant="body2" color="text.secondary" lang="zh" translate="no">{track.grammarZh}</Typography> : null}
        </Box>
      ) : null}
      {set.words.length ? (
        <Box id="h5-learn-listen-words" aria-label={t('Recent words')} translate="no" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
          {set.words.map(word => {
            const on = hits.has(word.id);
            return <Chip key={word.id} size="small" className="h5-learn-listen-word" data-on={on ? 'true' : undefined} label={word.word} title={word.zh || word.word}
              color={on ? 'primary' : 'default'} variant={on ? 'filled' : 'outlined'} />;
          })}
        </Box>
      ) : null}
    </Card>
  );
}

// The seek bar with its times, and the controls: repeat, previous, play / pause, next, the speed.
function Transport({ play, set }) {
  const [drag, setDrag] = useState(null);
  const count = set.tracks.length;
  const atEnd = nextIndex(play.index, count, play.repeat) < 0;
  const value = drag !== null ? drag : Math.min(play.time, play.total || play.time);
  return (
    <Box id="h5-learn-listen-transport">
      <Slider id="h5-learn-listen-seek" size="small" min={0} max={Math.max(1, play.total)} step={0.1} value={value} disabled={!play.started}
        aria-label={t('Seek')} getAriaValueText={formatTime}
        onChange={(event, next) => setDrag(Array.isArray(next) ? next[0] : next)}
        onChangeCommitted={(event, next) => { setDrag(null); play.act.seek(Array.isArray(next) ? next[0] : next); }}
        sx={{ display: 'block', py: 1.5, [TOUCH]: { py: 2 } }} />
      <Box sx={{ display: 'flex', alignItems: 'center', mt: -0.5, typography: 'caption', color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>
        <span id="h5-learn-listen-time">{formatTime(value)}</span>
        <Box component="span" id="h5-learn-listen-note" sx={{ flex: '1 1 auto', textAlign: 'center', px: 1 }} role="status">
          {play.failed || (play.waiting && play.playing ? t('Loading the audio…') : '')}
        </Box>
        <span id="h5-learn-listen-duration">{formatTime(play.total)}</span>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
        <IconButton id="h5-learn-listen-repeat" data-repeat={play.repeat} aria-pressed={play.repeat !== 'off' ? 'true' : 'false'} onClick={play.act.repeat}
          {...named(t(REPEAT_LABELS[play.repeat]))} sx={{ color: play.repeat === 'off' ? 'text.secondary' : 'primary.main', position: 'relative' }}>
          <Icon name="listenRepeat" size={22} />
          {play.repeat === 'track' ? <Box component="span" aria-hidden="true" sx={{ position: 'absolute', right: 4, bottom: 4, typography: 'caption', fontSize: 10, fontWeight: 700, lineHeight: 1 }}>1</Box> : null}
        </IconButton>
        <Box sx={{ flex: '1 1 auto', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1 }}>
          <IconButton id="h5-learn-listen-prev" onClick={play.act.prev} {...named(t('Previous track'))}><Icon name="listenPrev" size={24} /></IconButton>
          <IconButton id="h5-learn-listen-play" onClick={play.act.toggle} data-playing={play.playing ? 'true' : 'false'} {...named(play.playing ? t('Pause') : t('Play'))}
            sx={theme => ({ width: 56, height: 56, color: 'primary.contrastText', bgcolor: 'primary.main', '&:hover': { bgcolor: theme.palette.primary.dark } })}>
            <Icon name={play.playing ? 'listenPause' : 'listenPlay'} size={28} />
          </IconButton>
          <IconButton id="h5-learn-listen-next" onClick={play.act.next} disabled={atEnd} {...named(t('Next track'))}><Icon name="listenNext" size={24} /></IconButton>
        </Box>
        <ToggleButtonGroup id="h5-learn-listen-speed" size="small" exclusive value={play.speed} aria-label={t('Speed')}
          onChange={(event, next) => { if (next) play.act.speed(next); }}>
          <ToggleButton id="h5-learn-listen-speed-normal" value="normal" sx={{ px: 1.25, [TOUCH]: { minHeight: 44 } }}>{t('Normal')}</ToggleButton>
          <ToggleButton id="h5-learn-listen-speed-slow" value="slow" sx={{ px: 1.25, [TOUCH]: { minHeight: 44 } }}>{t('Slow')}</ToggleButton>
        </ToggleButtonGroup>
      </Box>
    </Box>
  );
}

// The mini bar at the bottom of Learn: the track and its line, play / pause, next, close; tapping it opens the player again.
function MiniBar({ play, set, phone, pane, onExpand, onClose }) {
  const track = play.track;
  const line = track && track.lines[play.line];
  const progress = play.total > 0 ? Math.min(100, (play.time / play.total) * 100) : 0;
  const bar = (
    <Paper id="h5-learn-listen-mini" role="region" aria-label={t('Listen player')} elevation={8} square
      sx={{
        position: 'fixed', left: phone || pane ? 0 : NAV_WIDTH, right: 0, bottom: phone ? 'var(--h5-bnav-space, 0px)' : 0, height: MINI_HEIGHT,
        zIndex: phone ? 1301 : 1256, display: 'flex', alignItems: 'center', gap: 0.5, pl: 0, pr: 1, boxSizing: 'border-box',
      }}>
      <LinearProgress variant="determinate" value={progress} aria-hidden="true" sx={{ position: 'absolute', left: 0, right: 0, top: 0, height: 2 }} />
      <ButtonBase id="h5-learn-listen-expand" onClick={onExpand} {...named(t('Open the player'))}
        sx={{ flex: '1 1 auto', minWidth: 0, height: '100%', justifyContent: 'flex-start', textAlign: 'left', px: 2, gap: 1.5 }}>
        <Box sx={{ color: 'primary.main', display: 'flex', flexShrink: 0 }} aria-hidden="true"><Icon name="chevronUp" size={20} /></Box>
        <Box sx={{ minWidth: 0 }} translate="no">
          <Typography variant="body2" noWrap sx={{ fontWeight: 500 }} id="h5-learn-listen-mini-title">{track ? track.title : set ? t("Today's mix") : t('Listen · Recent words')}</Typography>
          <Typography variant="caption" component="p" noWrap color="text.secondary" sx={{ m: 0 }} id="h5-learn-listen-mini-line">{line ? line.text : ' '}</Typography>
        </Box>
      </ButtonBase>
      <IconButton id="h5-learn-listen-mini-play" disabled={!set} onClick={play.act.toggle} {...named(play.playing ? t('Pause') : t('Play'))}>
        <Icon name={play.playing ? 'listenPause' : 'listenPlay'} size={24} />
      </IconButton>
      <IconButton id="h5-learn-listen-mini-next" disabled={!set || nextIndex(play.index, set.tracks.length, play.repeat) < 0} onClick={play.act.next} {...named(t('Next track'))}>
        <Icon name="listenNext" size={22} />
      </IconButton>
      <IconButton id="h5-learn-listen-mini-close" onClick={onClose} {...named(t('Close player'))}><Icon name="close" size={20} /></IconButton>
    </Paper>
  );
  return typeof document === 'undefined' ? bar : createPortal(bar, document.body);
}
