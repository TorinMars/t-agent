// The thumbnails and file chips of an answer ("Files in an answer" in docs/design/claude-chat-page.md). chat-markdown.mjs writes an empty
// placeholder for each referenced file; the Markdown component (chat-rows.jsx) draws these into them.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { useTheme } from '@mui/material/styles';
import { t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { ImageViewer } from '../ImageViewer.jsx';
import { TOUCH } from '../theme.mjs';
import { onStorage, sizeWords, storageHost } from './chat-files.mjs';

// `source(path)`: the addresses of a file of the session's machine, { image, raw } or { error } (h5.js chatFileSource); `open(path, line)`: the
// page's file viewer.
export const ChatFilesContext = createContext(null);

const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };
const MISSING = 'File not found';
const REASONS = { 403: 'Permission denied: the terminal user cannot read this file', 404: MISSING, 501: 'This Engine cannot show this file type' };
const CHECKED = new Set(['video', 'audio', 'pdf']); // the kinds the raw read serves, which answers HEAD
const ICONS = { video: 'videoFile', audio: 'musicNote', pdf: 'pdfFile', other: 'file', image: 'image' };

// Why a picture that did not load cannot be shown, in words. Asked only after its load failed.
async function whyNot(url) {
  const abort = new AbortController();
  try {
    const res = await fetch(url, { headers: HEADERS, signal: abort.signal });
    if (res.ok) { abort.abort(); return MISSING; } // it is there, but it is not a picture the browser can draw
    const data = await res.json().catch(() => null);
    return res.status === 404 ? MISSING : (data && data.message) || MISSING;
  } catch {
    return MISSING;
  }
}

// Whether a video, audio file or PDF is there, and its size: a HEAD request, so no body is read or sent. A HEAD answer holds no words, so its
// status says why. { size }, { error } or {} when it cannot be told.
async function head(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', headers: HEADERS });
    if (res.ok) {
      const length = res.headers.get('content-length');
      return { size: length === null ? undefined : Number(length) };
    }
    return REASONS[res.status] ? { error: REASONS[res.status] } : {};
  } catch {
    return {};
  }
}

let storage = null; // the upload storage's host, asked once, and only when an answer holds a web picture
const uploadHost = () => {
  if (!storage) storage = fetch('/api/oss/config', { headers: HEADERS }).then(res => (res.ok ? res.json() : null)).then(storageHost).catch(() => null);
  return storage;
};

// The element is near the view (at once where the browser cannot tell).
function useSeen(ref) {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setSeen(true); }, { rootMargin: '200px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref, seen]);
  return seen;
}

// The address of a picture or file of the session's machine: null until known.
function useSource(path) {
  const files = useContext(ChatFilesContext);
  const [found, setFound] = useState(null);
  useEffect(() => {
    if (!path) return undefined; // nothing to ask for
    let live = true;
    void Promise.resolve(files ? files.source(path) : null).then(value => { if (live) setFound(value || { error: MISSING }); });
    return () => { live = false; };
  }, [files && files.source, path]); // eslint-disable-line react-hooks/exhaustive-deps
  return found;
}

const stop = event => event.stopPropagation(); // an older answer opens its menu on a tap

const LINE = theme => ({ border: 1, borderColor: theme.chat.line, borderRadius: `${theme.chat.radius.inner}px`, boxSizing: 'border-box' });

const Chip = ({ children, sx, ...props }) => (
  <ButtonBase {...props} sx={theme => ({
    ...LINE(theme), display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-start', gap: 1, height: theme.chat.file.chip, maxWidth: '100%', minWidth: 0,
    px: 1.25, typography: 'chat', color: 'text.primary', verticalAlign: 'middle', textAlign: 'left', [TOUCH]: { height: theme.chat.file.chipTouch },
    '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main' }, '&.Mui-disabled': { color: 'text.disabled' }, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } }, ...sx,
  })}>{children}</ButtonBase>
);
const Words = ({ children, ...props }) => <Box component="span" {...props} sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...props.sx }}>{children}</Box>;

// Only a video, an audio file and a PDF are checked before the tap: there is no read of another file without its body.
function FileChip({ data }) {
  const files = useContext(ChatFilesContext);
  const ref = useRef(null);
  const seen = useSeen(ref);
  const source = useSource(seen && CHECKED.has(data.kind) ? data.src : '');
  const [state, setState] = useState({});
  useEffect(() => {
    if (!source) return undefined;
    if (source.error) { setState({ error: source.error }); return undefined; }
    let live = true;
    void head(source.raw).then(result => { if (live) setState(result); });
    return () => { live = false; };
  }, [source]);
  return (
    <Chip ref={ref} className="h5-chat-file" data-kind={data.kind} data-missing={state.error ? '' : undefined} disabled={Boolean(state.error)} title={data.src}
      onClick={event => { stop(event); if (files) files.open(data.src, Number(data.line) || null); }} onKeyDown={stop}>
      <Icon name={ICONS[data.kind] || 'file'} size={16} />
      <Words translate="no" sx={{ flex: '0 1 auto' }}>{data.name}</Words>
      {state.error ? <Words className="h5-chat-file-error" sx={{ flex: '0 0 auto' }}>{t(state.error)}</Words> : null}
      {!state.error && state.size !== undefined ? <Box component="span" className="h5-chat-file-size" sx={{ flex: '0 0 auto', typography: 'caption', color: 'text.disabled' }}>{sizeWords(state.size)}</Box> : null}
    </Chip>
  );
}

// The size of a loaded picture's frame: 120px high (`height` unset) and as wide as the ratio gives. A picture that would be wider than the reading
// column that way is as wide as the column (the frame's `maxWidth`), never wider than itself, and as high as its ratio gives: the box inside the 1px
// border keeps its proportion (`aspectRatio`), so it follows when the column is narrower still.
function frameSize(image, { thumb }) {
  const { naturalWidth: w, naturalHeight: h } = image;
  const column = image.closest('.h5-chat-md');
  const full = ((thumb - 2) * w) / h;
  if (!column || full + 2 <= column.clientWidth) return { frame: { width: Math.round(full) + 2 } };
  const inner = Math.round(Math.min(full, w));
  return { frame: { width: inner + 2, height: 'auto' }, image: { height: 'auto', aspectRatio: `${w} / ${h}` } };
}

// A thumbnail: its height is reserved before the picture arrives.
function Picture({ url, name, caption, error, onOpen }) {
  const { file } = useTheme().chat;
  const [size, setSize] = useState(null);
  const [failed, setFailed] = useState('');
  useEffect(() => { setFailed(''); setSize(null); }, [url]);
  const problem = error || failed;
  const fitted = problem ? null : size;
  return (
    <Box component="span" className="h5-chat-pic" sx={{ display: 'inline-grid', gridTemplateColumns: 'minmax(0, auto)', minWidth: caption ? file.captionMin : 0, maxWidth: '100%', verticalAlign: 'top' }}>
      <ButtonBase
        className="h5-chat-frame" data-picture={url && !problem ? url : undefined} data-name={caption || name} data-missing={problem ? '' : undefined} disabled={Boolean(problem) || !url}
        title={caption || name} onClick={event => { stop(event); onOpen(event.currentTarget); }} onKeyDown={stop}
        style={fitted ? fitted.frame : undefined}
        sx={theme => ({
          ...LINE(theme), height: file.thumb, minHeight: file.thumbLow, maxWidth: '100%', minWidth: file.thumbMin, overflow: 'hidden', justifySelf: 'start',
          width: problem ? 'auto' : file.thumbMin, px: problem ? 1 : 0, typography: 'caption', color: 'text.disabled', '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main' },
        })}
      >
        {problem ? <Box component="span" className="h5-chat-file-error">{t(problem)}</Box> : null}
        {!problem && url ? (
          <Box component="img" src={url} alt={caption || name} loading="lazy" decoding="async" draggable={false}
            onLoad={event => { if (event.currentTarget.naturalHeight) setSize(frameSize(event.currentTarget, file)); }}
            onError={() => { void whyNot(url).then(setFailed); }}
            style={fitted ? fitted.image : undefined}
            sx={{ display: 'block', width: '100%', height: '100%', minHeight: file.thumbLow - 2, objectFit: 'scale-down' }} />
        ) : null}
      </ButtonBase>
      {caption ? <Words className="h5-chat-caption" translate="no" sx={{ width: 0, minWidth: '100%', typography: 'caption', color: 'text.disabled' }}>{caption}</Words> : null}
    </Box>
  );
}

function LocalPicture({ data, onOpen }) {
  const source = useSource(data.src);
  return <Picture url={source && !source.error ? source.image : ''} error={source && source.error} name={data.name} caption={data.caption} onOpen={onOpen} />;
}

// A web address is asked for only after a tap, except on the owner's own upload storage.
function WebPicture({ data, onOpen }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let live = true;
    void uploadHost().then(host => { if (live && (onStorage(data.src, host) || (window.TAFileLinks && window.TAFileLinks.has(data.src)))) setShown(true); });
    return () => { live = false; };
  }, [data.src]);
  if (shown) return <Picture url={data.src} name={data.name} caption={data.caption} onOpen={onOpen} />;
  return (
    <Chip className="h5-chat-web" title={data.src} onClick={event => { stop(event); setShown(true); }} onKeyDown={stop}>
      <Icon name="image" size={16} />
      <Words>{tfill('Show picture from {1}', data.name)}</Words>
    </Chip>
  );
}

const TYPES = { picture: LocalPicture, web: WebPicture, file: FileChip };

// Draws the files into the placeholders of `root` (the answer's Markdown, `html` its current text). An element of its own per file is moved into the
// new placeholder when the text grows, so a picture is not asked for again while an answer streams.
export function AnswerFiles({ root, html }) {
  const hosts = useRef(new Map());
  const [list, setList] = useState([]);
  const [viewer, setViewer] = useState(undefined); // undefined: never opened
  useLayoutEffect(() => {
    const seen = new Map();
    const next = [];
    for (const slot of root.current ? root.current.querySelectorAll('.h5-chat-ref') : []) {
      const data = { ...slot.dataset };
      const id = `${data.type}\n${data.src}\n${data.caption || data.name}\n${data.line || ''}`;
      const count = seen.get(id) || 0;
      seen.set(id, count + 1);
      const key = `${id}\n${count}`;
      let host = hosts.current.get(key);
      if (!host) { host = document.createElement('span'); host.style.display = 'contents'; hosts.current.set(key, host); }
      slot.append(host);
      // A picture with nothing beside it in its paragraph: its caption may use the column's width (MARKDOWN_SX in chat-rows.jsx).
      slot.toggleAttribute('data-alone', data.type !== 'file' && [...slot.parentElement.childNodes].every(node => node === slot || node.nodeName === 'BR' || (node.nodeType === 3 && !node.textContent.trim())));
      next.push({ key, host, data });
    }
    setList(was => (was.length === next.length && was.every((item, index) => item.key === next[index].key) ? was : next));
  }, [root, html]);
  const open = frame => {
    const frames = [...root.current.querySelectorAll('[data-picture]')];
    const items = frames.map(node => {
      const image = node.querySelector('img');
      return { kind: 'img', src: node.dataset.picture, alt: node.dataset.name, natural: image && image.naturalWidth ? { w: image.naturalWidth, h: image.naturalHeight } : undefined };
    });
    setViewer({ items, index: Math.max(0, frames.indexOf(frame)) });
  };
  return (
    <>
      {list.map(({ key, host, data }) => { const Part = TYPES[data.type]; return Part ? createPortal(<Part data={data} onOpen={open} />, host, key) : null; })}
      {viewer !== undefined ? (
        <Box component="span" onClick={stop}>
          <ImageViewer items={viewer ? viewer.items : null} index={viewer ? viewer.index : 0} onIndex={index => setViewer(current => (current ? { ...current, index } : current))} onClose={() => setViewer(null)} />
        </Box>
      ) : null}
    </>
  );
}
