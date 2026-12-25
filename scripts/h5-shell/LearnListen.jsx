import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
import Popover from '@mui/material/Popover';
import Slider from '@mui/material/Slider';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { api, errorText, named, t, useShared } from './common.jsx';
import { Icon } from './Icons.jsx';
import './learn-icons.mjs';
import { readShared } from './shared-store.mjs';
import { TOUCH, dense, DENSE_SIZES } from './theme.mjs';
import { BottomSheet } from './BottomSheet.jsx';
import {
  MAX_WORDS, POSITION_KEY, RANGES, continueParts, decodePosition, formatTime, fromWhen, isToday, lineParts, makingText, mixSummary, nextIndex, normalizeSet,
  pickLatestSet, rangeKnown, rangeLabel, rangeOf, trackSeconds, wordSheet, wordsIn,
} from './learn-listen.mjs';
import { listenError, readyProblem } from './learn-listen-api.mjs';
import { act, engine, listenApi } from './learn-listen-engine.mjs';
import { dock } from './listen-dock.mjs';
import { screenDialog, useLeave } from './screen-dialog.mjs';
import { useBackSurface } from './use-back-surface.mjs';

// Listen, the recent-words radio of the Learn page (its own lazy chunk, screen-learn-listen.jsx, loaded when the Listen card of the Learn home is
// tapped; "Listen" in docs/design/learn-english-page.md and "Listen on every page" in docs/design/learn-english-listen.md). The server writes
// short stories and dialogues with the person's recent words and reads them with the Bailian voice. This file is the SCREEN: a view onto the player
// (learn-listen-engine.mjs: the one audio element, the playlist, the cues, the Media Session, the remembered position), which keeps playing when the
// screen closes; the shell's mini bar (ListenDock.jsx) then shows it on every page.
// - nothing is made behind the person's back: opening Listen shows the newest stored mix of the range (of any day) and a button that makes a new one;
// - the line being read follows the cues of the track (tap a line to hear it from there), the recent words of that line are tappable (the word sheet);
// - shapes: a full-screen page on a phone, a side panel right of the Learn page on a computer.

const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
const plural = (n, one, many) => (n === 1 ? t(one) : tf(many, n));
export const SIDE_WIDTH = 400;
const PHONE_ROOT = { top: 0, bottom: 'auto', height: 'var(--h5-height, 100dvh)', transform: 'translateZ(0)' };
const PAPER = { backgroundImage: 'none', bgcolor: 'background.default' };
const KIND_LABELS = { story: 'Story', dialogue: 'Dialogue' };
const REPEAT_LABELS = { off: 'Repeat: off', all: 'Repeat all', track: 'Repeat this track', line: 'Repeat this line' };
const CHIP_SX = theme => ({ height: 20, typography: 'caption', fontWeight: 'fontWeightMedium', color: 'primary.main', bgcolor: alpha(theme.palette.primary.main, 0.12), '& .MuiChip-label': { px: 1 } });
// (the Learn layer itself is a modal, and the player is inside it: it does not count)
const modalAbove = () => [...document.body.children].some(el => el.classList && el.classList.contains('MuiModal-root') && !el.classList.contains('MuiModal-hidden') && el.id !== 'h5-learn');
// Something the person types in: the keys of the player (Space, arrows, R) leave it alone.
const typing = el => Boolean(el) && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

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
    const recent = pickLatestSet(added, days);
    if (recent) {
      const set = normalizeSet(await listenApi.set(recent.id).catch(() => null), null, list);
      if (set && set.tracks.length) return set;
    }
    if (added.length) { added.forEach(one => known.add(String(one.id))); return null; }
  }
  return null;
}

const errorOf = failure => listenError({ status: failure && failure.status, message: errorText(failure), code: failure && failure.data && failure.data.code, raw: failure && failure.message });

// ── The mix: the words of the range and the newest stored mix of it; a new one only when the person asks ──
function useMix(settings, setSettings) {
  const [range, setRange] = useState(() => rangeOf(settings));
  const chosen = useRef(false);
  // status: loading, idle (no stored mix for the range), making, ready, empty (no words), error
  const [mix, setMix] = useState({ status: 'loading', words: [], set: null, error: null, startedAt: 0 });
  const seq = useRef(0);
  const wordsRef = useRef([]);
  wordsRef.current = mix.words;
  // Reads the words of the range and the newest stored mix of it, of any day. `show`: a mix to show instead (Continue). The mix the player holds
  // (playing or paused) for this range is shown as it is, so opening Listen never replaces what is playing.
  const load = useCallback(async (days, { show = null } = {}) => {
    seq.current += 1;
    const mine = seq.current;
    const live = () => mine === seq.current;
    setMix(prev => ({ ...prev, status: 'loading', error: null, set: null }));
    try {
      const words = await listenApi.words(days, MAX_WORDS);
      if (!live()) return;
      const list = Array.isArray(words && words.words) ? words.words : [];
      const problem = readyProblem(words);
      if (problem) { setMix({ status: 'error', words: list, set: null, error: problem, startedAt: 0 }); return; }
      if (!list.length) { setMix({ status: 'empty', words: list, set: null, error: null, startedAt: 0 }); return; }
      const held = engine.get();
      let set = show;
      if (!set && held.started && held.set && String(held.set.days) === String(days)) set = held.set;
      if (!set) {
        const latest = pickLatestSet(await listenApi.sets().catch(() => []), days);
        if (!live()) return;
        if (latest) set = normalizeSet(await listenApi.set(latest.id).catch(() => null), null, list);
        if (!live()) return;
      }
      if (set && set.tracks.length) setMix({ status: 'ready', words: list, set, error: null, startedAt: 0 });
      else setMix({ status: 'idle', words: list, set: null, error: null, startedAt: 0 });
    } catch (failure) {
      if (!live()) return;
      setMix(prev => ({ ...prev, status: 'error', error: errorOf(failure) }));
    }
  }, []);
  // Makes a new mix (the button): the model and the voice are used. A make that is already running (another device, or this page before it was
  // closed) is waited for in the same "making" state and shown as if this page had made it; a second one is never started.
  const make = useCallback(async (days, { fresh = false, speed = 'normal' } = {}) => {
    seq.current += 1;
    const mine = seq.current;
    const live = () => mine === seq.current;
    const list = wordsRef.current;
    setMix(prev => ({ ...prev, status: 'making', error: null, startedAt: Date.now() }));
    try {
      const known = new Set((await listenApi.sets().catch(() => [])).map(one => String(one && one.id)));
      if (!live()) return;
      const makeOnce = async () => normalizeSet(await listenApi.make({ days, max: MAX_WORDS, speed, fresh }), null, list);
      const deadline = Date.now() + MAKE_WAIT_MS;
      let set = null;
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
      setMix(prev => ({ ...prev, status: 'ready', set, error: null, startedAt: 0 }));
    } catch (failure) {
      if (!live()) return;
      setMix(prev => ({ ...prev, status: 'error', error: errorOf(failure) }));
    }
  }, []);
  useEffect(() => { void load(range); return () => { seq.current += 1; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the screen opens; a make still running goes on at the server
  // The settings may arrive after the screen opened: their range, until the person picks one here.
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
  // Shows a mix of another range (Continue): its range is chosen, its words are read again.
  const show = set => {
    const days = RANGES.find(value => String(value) === String(set.days));
    chosen.current = true;
    if (days !== undefined) setRange(days);
    void load(days === undefined ? range : days, { show: set });
  };
  return { range, choose, mix, load, make, show };
}

// The player's state for a view: the engine's snapshot and what is derived from it.
function usePlayback(set) {
  const snap = useSyncExternalStore(engine.subscribe, engine.get, engine.get);
  const track = snap.set ? snap.set.tracks[snap.index] : null;
  const starts = engine.starts();
  const known = track ? engine.cuesOf(track, snap.speed) : null;
  const total = snap.length || (known && known.duration) || (track ? trackSeconds(track, 0, snap.speed) : 0);
  const line = track ? Math.max(0, starts.length ? starts.reduce((found, cue) => (cue.start <= snap.time + 0.05 ? cue.i : found), starts[0].i) : 0) : 0;
  // The shown mix is the player's: its tracks are marked, the transport belongs to it.
  const mine = Boolean(set && snap.set && String(set.id) === String(snap.set.id));
  return { ...snap, track, total, line, starts, durations: engine.durations(), mine, act };
}

// ── The screen ──
export function ListenPlayer({ phone, settings, setSettings, hush = false, onClose, openVoiceSettings, openTranslator, hear, autoResume = false }) {
  const { range, choose, mix, load, make, show } = useMix(settings, setSettings);
  const set = mix.set;
  const play = usePlayback(set);
  const [gist, setGist] = useState(false);
  const [word, setWord] = useState(null); // { word, anchor }: the word sheet
  // The screen is on screen: the shell's bar steps aside.
  useEffect(() => { dock.screen(true); return () => dock.screen(false); }, []);
  // The shown mix is the player's until something else is playing (then it only becomes the player's when a track of it is played).
  useEffect(() => { if (set && !engine.get().started) act.load(set); }, [set]);
  // A practice session opened in Learn: Listen pauses (its sound would cover the cards).
  useEffect(() => { if (hush) act.pause(); }, [hush]);
  // Room beside the side panel: the Learn page narrows.
  useEffect(() => {
    const style = document.documentElement.style;
    if (!phone) style.setProperty('--h5-learn-side', `${SIDE_WIDTH}px`);
    return () => style.removeProperty('--h5-learn-side');
  }, [phone]);
  const position = decodePosition(useShared(POSITION_KEY));
  // Continue: the remembered mix and track, from the remembered time (a tap, so the sound may start).
  const resuming = useRef(false);
  const resume = useCallback(async () => {
    const saved = decodePosition(readShared(POSITION_KEY));
    if (!saved || resuming.current) return;
    resuming.current = true;
    try {
      let target = mix.set && String(mix.set.id) === saved.set ? mix.set : engine.get().set && String(engine.get().set.id) === saved.set ? engine.get().set : null;
      let fetched = false;
      if (!target) { target = normalizeSet(await listenApi.set(saved.set).catch(() => null), null, mix.words); fetched = true; }
      if (!target || !target.tracks.length || !act.resume(target, saved)) return;
      if (fetched || !mix.set || String(mix.set.id) !== saved.set) show(target);
    } finally { resuming.current = false; }
  }, [mix.set, mix.words]); // eslint-disable-line react-hooks/exhaustive-deps -- show is stable enough: it reads refs
  const resumeRef = useRef(resume);
  resumeRef.current = resume;
  useEffect(() => { if (autoResume) void resumeRef.current(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when opened by the Continue entry of Learn

  const gone = useLeave(phone); // the phone's page goes back up before its owner removes it
  const leave = () => gone.leave(onClose);
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useBackSurface(!phone, () => leaveRef.current()); // Back leaves the side panel, as Escape does
  // Computer: Escape leaves the side panel before Learn takes it.
  useEffect(() => {
    if (phone) return undefined;
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || modalAbove()) return;
      event.preventDefault();
      leaveRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [phone]);
  // Computer keys while Listen is on screen and no field has the focus: Space play / pause, Left / Right the previous / next line, Shift with them the
  // previous / next track, R the repeat mode.
  useEffect(() => {
    if (phone) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target) || typing(document.activeElement) || modalAbove()) return;
      if (!engine.get().set) return;
      if (event.key === ' ' || event.code === 'Space') act.toggle();
      else if (event.key === 'ArrowLeft') { if (event.shiftKey) act.prev(); else act.lineStep(-1); }
      else if (event.key === 'ArrowRight') { if (event.shiftKey) act.next(); else act.lineStep(1); }
      else if ((event.key === 'r' || event.key === 'R') && !event.shiftKey) act.repeat();
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [phone]);

  const openWord = (value, anchor) => setWord({ word: value, anchor });
  const sheet = word ? <WordSheet word={word.word} anchor={word.anchor} play={play} set={play.set || set} phone={phone} hear={hear} onClose={() => setWord(null)} /> : null;
  const body = (
    <ListenBody mix={mix} range={range} choose={choose} load={load} make={make} play={play} gist={gist} setGist={setGist} phone={phone} position={position} resume={resume}
      openWord={openWord} openVoiceSettings={openVoiceSettings} openTranslator={openTranslator} />
  );
  const transport = play.set ? <Transport play={play} set={play.set} /> : null;
  const title = t('Listen · Recent words');
  if (phone) {
    return (
      <>
        <Dialog id="h5-learn-listen" data-surface="learn:listen" open={gone.open} {...screenDialog(true)} onClose={leave} aria-labelledby="h5-learn-listen-title" sx={PHONE_ROOT}
          slotProps={{ transition: { onExited: gone.onExited }, paper: { className: 'h5-learn-listen-page', sx: PAPER } }}>
          <AppBar position="static" color="default" enableColorOnDark elevation={0} sx={{ borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
            <Toolbar disableGutters sx={{ minHeight: 56, px: 0.5, gap: 0.5 }}>
              <IconButton id="h5-learn-listen-back" onClick={leave} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
              <Typography id="h5-learn-listen-title" variant="subtitle1" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0, fontWeight: 500 }}>{title}</Typography>
            </Toolbar>
          </AppBar>
          <Box className="h5-learn-listen-scroll" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', p: 2, display: 'flex', flexDirection: 'column', gap: 2, '& > *': { flexShrink: 0 } }}>{body}</Box>
          {transport ? <Box sx={{ flexShrink: 0, borderTop: 1, borderColor: 'divider', px: 2, pt: 1, pb: 1.5 }}>{transport}</Box> : null}
        </Dialog>
        {sheet}
      </>
    );
  }
  return (
    <>
      <Box id="h5-learn-listen" data-surface="learn:listen" role="region" aria-labelledby="h5-learn-listen-title" data-layout="side"
        sx={{ position: 'fixed', top: 56, ...dense({ top: DENSE_SIZES.titleRow }), right: 0, bottom: 'var(--h5-listen-bar, 0px)', width: SIDE_WIDTH, zIndex: 1256, display: 'flex', flexDirection: 'column', bgcolor: 'background.default', color: 'text.primary', borderLeft: 1, borderColor: 'divider' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 64, pl: 3, pr: 1.5, flexShrink: 0 }}>
          <Typography id="h5-learn-listen-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{title}</Typography>
          <IconButton id="h5-learn-listen-close" onClick={leave} {...named(t('Close Listen'))}><Icon name="close" size={20} /></IconButton>
        </Box>
        <Box className="h5-learn-listen-scroll" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: 3, pb: 2, display: 'flex', flexDirection: 'column', gap: 2, '& > *': { flexShrink: 0 } }}>{body}</Box>
        {transport ? <Box sx={{ flexShrink: 0, borderTop: 1, borderColor: 'divider', px: 3, pt: 1, pb: 2 }}>{transport}</Box> : null}
      </Box>
      {sheet}
    </>
  );
}

function ListenBody({ mix, range, choose, load, make, play, gist, setGist, phone, position, resume, openWord, openVoiceSettings, openTranslator }) {
  const set = mix.set;
  const busy = mix.status === 'loading' || mix.status === 'making';
  const summary = set ? mixSummary(set, play.durations, play.speed) : null;
  const when = set ? fromWhen(set.createdAt) : null;
  const todays = Boolean(set) && isToday(set.createdAt);
  const noMake = mix.status === 'empty' || (mix.status === 'error' && mix.error && ['voice', 'model', 'older'].includes(mix.error.kind));
  const showMake = !busy && !noMake;
  const caption = [plural(mix.words.length, '1 recent word', '{1} recent words'), t('uses the model and the voice'), t('about 1 to 3 minutes, you can leave and come back')].join(' · ');
  const label = set ? (todays ? t('Make a new mix') : t("Make today's mix")) : t('Make a mix');
  const parts = summary ? [when.date ? tf(when.text, when.date) : t(when.text), plural(summary.tracks, '1 track', '{1} tracks'), tf('{1} min', summary.minutes)] : [];
  const where = continueParts(position);
  // A remembered position is offered while the player holds nothing (after a reload, or after Close).
  const canContinue = Boolean(position) && !play.started && !busy;
  return (
    <>
      {set ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
            <Typography id="h5-learn-listen-mix" variant="subtitle1" component="h3" sx={{ fontWeight: 500, lineHeight: 1.3 }}>{t('Latest mix')}</Typography>
            <Typography id="h5-learn-listen-summary" variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{parts.join(' · ')}</Typography>
          </Box>
          <Button id="h5-learn-listen-play-all" variant="outlined" startIcon={<Icon name="listenPlay" size={18} />} onClick={() => play.act.playSet(set, 0)}>{t('Play all')}</Button>
        </Box>
      ) : null}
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
      {canContinue ? (
        <Box>
          <Button id="h5-learn-listen-continue" variant="outlined" startIcon={<Icon name="listenPlay" size={18} />} onClick={resume}>
            {tf('Continue · Track {1}, {2}', where[0], where[1])}
          </Button>
        </Box>
      ) : null}
      <MixState mix={mix} range={range} load={load} openVoiceSettings={openVoiceSettings} openTranslator={openTranslator} />
      {showMake ? (
        <Box>
          <Button id="h5-learn-listen-make" variant="contained" startIcon={<Icon name="reload" size={18} />} onClick={() => make(range, { fresh: todays, speed: play.speed })}>{label}</Button>
          <Typography id="h5-learn-listen-make-note" variant="caption" color="text.secondary" component="p" sx={{ mt: 1, mb: 0 }}>{caption}</Typography>
        </Box>
      ) : null}
      {set ? (
        <>
          <List id="h5-learn-listen-tracks" disablePadding aria-label={t('Tracks')} sx={{ mx: phone ? -2 : -3 }}>
            {set.tracks.map((track, i) => {
              const current = play.mine && i === play.index && play.started;
              return (
                <ListItemButton key={track.id} className="h5-learn-listen-track" data-index={i} selected={current} aria-current={current ? 'true' : undefined}
                  // A tap on the track that is playing pauses or resumes it; any other track plays from its start.
                  onClick={() => { if (current) play.act.toggle(); else play.act.playSet(set, i); }} sx={{ minHeight: 56, px: phone ? 2 : 3, gap: 1.5 }}>
                  <Box aria-hidden="true" sx={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center', color: current ? 'primary.main' : 'text.secondary', typography: 'body2', fontVariantNumeric: 'tabular-nums' }}>
                    {current && play.playing ? <Icon name="listenPlay" size={18} /> : i + 1}
                  </Box>
                  <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
                    <Typography variant="body1" noWrap translate="no" sx={{ color: current ? 'primary.main' : 'text.primary' }}>{track.title || tf('Track {1}', i + 1)}</Typography>
                    <Chip size="small" label={t(KIND_LABELS[track.kind])} sx={CHIP_SX} />
                  </Box>
                  <Typography variant="caption" color="text.secondary" className="h5-learn-listen-length" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                    {formatTime(trackSeconds(track, play.mine ? play.durations[track.id] : 0, play.speed))}
                  </Typography>
                </ListItemButton>
              );
            })}
          </List>
          <NowPlaying play={play} gist={gist} setGist={setGist} phone={phone} openWord={openWord} />
          {set.missing.length ? (
            <Typography id="h5-learn-listen-missing" variant="caption" component="p" color="text.secondary" sx={{ m: 0 }}>
              {t('Not in this mix:')} <Box component="span" translate="no">{set.missing.map(word => word.word).join(', ')}</Box>
            </Typography>
          ) : null}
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
// the current line marked. A recent word (in the line or among the chips) opens the word sheet.
function NowPlaying({ play, gist, setGist, phone, openWord }) {
  const track = play.track;
  const set = play.set;
  if (!track || !set) return null;
  const around = phone ? 1 : 2;
  const from = Math.max(0, play.line - around);
  const shown = track.lines.slice(from, play.line + around + 1).map((line, k) => ({ ...line, i: from + k }));
  const current = track.lines[play.line] || track.lines[0];
  const hits = current ? wordsIn(current.text, set.words) : new Set();
  const byId = id => set.words.find(word => word.id === id);
  const tap = (word, event) => { event.stopPropagation(); if (word) openWord(word, event.currentTarget); };
  return (
    <Card id="h5-learn-listen-now" sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="overline" component="p" color="text.secondary" sx={{ lineHeight: 1.6 }}>{t('Now playing')}</Typography>
      <Box id="h5-learn-listen-lines" translate="no" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mx: -1 }}>
        {shown.map(line => {
          const on = line.i === play.line;
          return (
            <ButtonBase key={line.i} component="div" className="h5-learn-listen-line" data-line={line.i} data-current={on ? 'true' : undefined} id={on ? 'h5-learn-listen-line' : undefined}
              onClick={() => play.act.seekLine(line.i)} aria-label={tf('Play from: {1}', line.text)}
              sx={{ display: 'block', textAlign: 'left', borderRadius: 1, px: 1, py: 0.5, minHeight: 44, width: '100%', typography: on ? 'h6' : 'body1', fontWeight: on ? 500 : 400, color: on ? 'text.primary' : 'text.disabled' }}>
              {line.speaker ? <Box component="span" sx={{ typography: 'caption', color: 'text.secondary', mr: 1 }}>{line.speaker}</Box> : null}
              {lineParts(line.text, on ? set.words : []).map((part, n) => (
                part.id === null ? <span key={n}>{part.text}</span>
                  : (
                    <Box key={n} component="span" role="button" tabIndex={0} className="h5-learn-listen-hit" aria-label={tf('Look up {1}', part.text)}
                      onClick={event => tap(byId(part.id), event)} onKeyDown={event => { if (event.key === 'Enter') tap(byId(part.id), event); }}
                      sx={{ color: 'primary.main', textDecoration: 'underline', textUnderlineOffset: '0.2em', cursor: 'pointer' }}>{part.text}</Box>
                  )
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
        <Box id="h5-learn-listen-words" aria-label={t('Recent words')} translate="no" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, [TOUCH]: { rowGap: '20px', pt: '2px' } }}>
          {set.words.map(word => {
            const on = hits.has(word.id);
            return <Chip key={word.id} size="small" className="h5-learn-listen-word" data-on={on ? 'true' : undefined} label={word.word} title={word.zh || word.word}
              color={on ? 'primary' : 'default'} variant={on ? 'filled' : 'outlined'} clickable onClick={event => openWord(word, event.currentTarget)} />;
          })}
        </Box>
      ) : null}
    </Card>
  );
}

// ── The word sheet: a bottom sheet on a phone, a popover on a computer ──
// The word, its phonetics, part of speech and Chinese meaning (the card Learn has: GET /api/learn/cards, no model is asked), the sentence of the track
// it came from, Hear it (the voice Learn uses for words) and Add to review. Playback goes on while it is open.
function useCard(word) {
  const [state, setState] = useState({ status: 'loading', card: null });
  const reload = useCallback(() => api('GET', `/api/learn/cards?kind=word&q=${encodeURIComponent(word.word)}&limit=20`).then(
    data => {
      const cards = Array.isArray(data && data.cards) ? data.cards : [];
      const found = cards.find(card => String(card.en || '').toLowerCase() === word.word.toLowerCase()) || null;
      setState({ status: 'ready', card: found });
    },
    () => setState({ status: 'ready', card: null }),
  ), [word.word]);
  useEffect(() => { setState({ status: 'loading', card: null }); void reload(); }, [reload]);
  return { ...state, reload };
}
function WordSheet({ word, anchor, play, set, phone, hear, onClose }) {
  const { card, status, reload } = useCard(word);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const track = play.track || (set && set.tracks[0]);
  const info = wordSheet(word, card, track, set ? set.words : [], play.line);
  const add = async () => {
    setBusy(true);
    setProblem('');
    try {
      if (card && card.suspended) await api('PATCH', `/api/learn/cards/${encodeURIComponent(card.id)}`, { suspended: false });
      else if (!card) await api('POST', '/api/learn/cards', { kind: 'word', en: word.word, zh: word.zh || '', source: 'lookup', context: info.sentence });
      await reload();
    } catch (failure) { setProblem(errorText(failure) || t('Could not add the word.')); }
    setBusy(false);
  };
  const meaning = info.pos ? `${info.pos} ${info.meaning}` : info.meaning;
  const content = (
    <Box id="h5-learn-listen-word-sheet" sx={{ px: 3, pt: 1.5, pb: 2, maxWidth: 480, boxSizing: 'border-box' }}>
      {phone ? (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mx: -1.5 }}>
            <Box sx={{ flex: '1 1 auto', minWidth: 0, pl: 1.5 }} translate="no">
              <Typography variant="overline" component="p" color="primary" sx={{ m: 0, lineHeight: 1.4 }}>{t('Listen')}</Typography>
              <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>{play.track ? `${tf('Track {1}', play.index + 1)} · ${play.track.title}` : ''}</Typography>
            </Box>
            {play.started ? <IconButton id="h5-learn-listen-sheet-play" onClick={play.act.toggle} {...named(play.playing ? t('Pause') : t('Play'))}><Icon name={play.playing ? 'listenPause' : 'listenPlay'} size={24} /></IconButton> : null}
            <IconButton id="h5-learn-listen-sheet-close" onClick={onClose} {...named(t('Close'))}><Icon name="close" size={20} /></IconButton>
          </Box>
          {/* The sheet's grip sits here, between the player and the word (BottomSheet's own grip is left out). */}
          <Box className="h5-learn-listen-grip" aria-hidden="true" data-sheet-grip="" sx={{ display: 'none', width: 32, height: 4, borderRadius: 2, bgcolor: 'divider', mx: 'auto', my: 1.5, [TOUCH]: { display: 'block' } }} />
        </>
      ) : null}
      <Typography id="h5-learn-listen-word-title" variant="h5" component="h3" translate="no">{info.word}</Typography>
      {info.phonetic ? <Typography id="h5-learn-listen-word-phonetic" variant="body2" color="text.secondary" translate="no" sx={{ mt: 0.25 }}>{info.phonetic}</Typography> : null}
      {meaning ? <Typography id="h5-learn-listen-word-meaning" variant="subtitle1" lang="zh" sx={{ mt: 0.5 }}>{meaning}</Typography> : null}
      {info.sentence ? (
        <Box id="h5-learn-listen-word-source" sx={{ mt: 1.5 }}>
          <Typography variant="overline" component="p" color="text.secondary" sx={{ m: 0, lineHeight: 1.6 }}>{play.track ? tf('From track {1}', play.index + 1) : t('From this mix')}</Typography>
          <Box sx={{ borderLeft: 3, borderColor: 'primary.main', pl: 1.5 }} translate="no">
            <Typography variant="body2">
              {lineParts(info.sentence, [word]).map((part, n) => (part.id === null ? <span key={n}>{part.text}</span>
                : <Box key={n} component="span" sx={{ color: 'primary.main', textDecoration: 'underline', textUnderlineOffset: '0.2em' }}>{part.text}</Box>))}
            </Typography>
          </Box>
        </Box>
      ) : null}
      {problem ? <Typography variant="caption" color="error" component="p" role="alert" sx={{ mt: 1, mb: 0 }}>{problem}</Typography> : null}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 2, mx: -1 }}>
        {hear ? <Button id="h5-learn-listen-word-hear" onClick={() => hear(word.word)}>{t('Hear it')}</Button> : null}
        <Button id="h5-learn-listen-word-add" disabled={busy || status === 'loading' || info.inReview} onClick={add}>{info.inReview ? t('In your review') : t('Add to review')}</Button>
      </Box>
    </Box>
  );
  if (phone) {
    return (
      <BottomSheet id="h5-learn-listen-word-drawer" open onClose={onClose} grip={false} ModalProps={{ keepMounted: false }} sx={theme => ({ zIndex: theme.zIndex.modal + 1 })}
        slotProps={{ paper: { sx: { backgroundImage: 'none', pb: 'env(safe-area-inset-bottom)' } } }}>
        {content}
      </BottomSheet>
    );
  }
  return (
    <Popover id="h5-learn-listen-word-popover" open anchorEl={anchor && anchor.isConnected ? anchor : null} onClose={onClose}
      anchorReference={anchor && anchor.isConnected ? 'anchorEl' : 'anchorPosition'} anchorPosition={{ top: 160, left: 200 }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }} transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      slotProps={{ paper: { sx: { backgroundImage: 'none', minWidth: 280 } } }}>
      {content}
    </Popover>
  );
}

// The seek bar with its times, and the controls: replay line, previous, play / pause, next, repeat; the speed in a row of its own.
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
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 1 }}>
        <IconButton id="h5-learn-listen-replay" disabled={!play.started} onClick={play.act.replayLine} {...named(t('Replay this line'))} sx={{ color: 'primary.main' }}>
          <Icon name="undo" size={22} />
        </IconButton>
        <Box sx={{ flex: '1 1 auto', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1 }}>
          <IconButton id="h5-learn-listen-prev" onClick={play.act.prev} {...named(t('Previous track'))}><Icon name="listenPrev" size={24} /></IconButton>
          <IconButton id="h5-learn-listen-play" onClick={play.act.toggle} data-playing={play.playing ? 'true' : 'false'} {...named(play.playing ? t('Pause') : t('Play'))}
            sx={theme => ({ width: 56, height: 56, color: 'primary.contrastText', bgcolor: 'primary.main', '&:hover': { bgcolor: theme.palette.primary.dark } })}>
            <Icon name={play.playing ? 'listenPause' : 'listenPlay'} size={28} />
          </IconButton>
          <IconButton id="h5-learn-listen-next" onClick={play.act.next} disabled={atEnd} {...named(t('Next track'))}><Icon name="listenNext" size={24} /></IconButton>
        </Box>
        <IconButton id="h5-learn-listen-repeat" data-repeat={play.repeat} aria-pressed={play.repeat !== 'off' ? 'true' : 'false'} onClick={() => play.act.repeat()}
          {...named(t(REPEAT_LABELS[play.repeat]))}
          sx={theme => ({ color: play.repeat === 'off' ? 'text.secondary' : 'primary.main', position: 'relative', borderRadius: 4, gap: 0.5, ...(play.repeat === 'line' ? { bgcolor: alpha(theme.palette.primary.main, 0.14), px: 1.25 } : {}) })}>
          <Icon name="listenRepeat" size={22} />
          {play.repeat === 'track' ? <Box component="span" aria-hidden="true" sx={{ position: 'absolute', right: 4, bottom: 4, typography: 'caption', fontSize: 10, fontWeight: 700, lineHeight: 1 }}>1</Box> : null}
          {play.repeat === 'line' ? <Box component="span" aria-hidden="true" sx={{ typography: 'caption', fontWeight: 500 }}>{t('Line')}</Box> : null}
        </IconButton>
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'center', mt: 1 }}>
        <ToggleButtonGroup id="h5-learn-listen-speed" size="small" exclusive value={play.speed} aria-label={t('Speed')}
          onChange={(event, next) => { if (next) play.act.speed(next); }}>
          <ToggleButton id="h5-learn-listen-speed-normal" value="normal" sx={{ px: 2, [TOUCH]: { minHeight: 44 } }}>{t('Normal')}</ToggleButton>
          <ToggleButton id="h5-learn-listen-speed-slow" value="slow" sx={{ px: 2, [TOUCH]: { minHeight: 44 } }}>{t('Slow')}</ToggleButton>
        </ToggleButtonGroup>
      </Box>
    </Box>
  );
}
