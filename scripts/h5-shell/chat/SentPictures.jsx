// The pictures of the person's message ("Pictures of the person's messages" in docs/design/claude-chat-page.md): thumbnails in its block, with the
// room of each kept before it has loaded, and the viewer of the chat's other pictures over them.
import { useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { ImageViewer } from '../ImageViewer.jsx';
import { TOUCH } from '../theme.mjs';
import { sentUrl } from './sent-pictures.mjs';

// The words where no picture can be shown (an older engine, a queued chip).
export const imageWords = count => (count === 1 ? t('1 image') : tfill('{1} images', count));

// The width of a thumbnail of this size: as high as `sent.height`, between `least` and `width` (beyond it the picture is cut).
const widthOf = (size, sent) => (size ? Math.min(sent.width, Math.max(sent.least, Math.round((sent.height * size.width) / size.height))) : sent.height);

function Thumbnail({ url, fallback, size, name, onOpen }) {
  const [src, setSrc] = useState(''); // the server's address, after the local one failed
  const [failed, setFailed] = useState(false);
  const shown = src || url;
  return (
    <ButtonBase className="h5-chat-sent-picture" data-missing={failed ? '' : undefined} disabled={failed} {...named(name)}
      onClick={event => { event.stopPropagation(); onOpen(); }} onKeyDown={event => event.stopPropagation()}
      sx={theme => ({
        // Over the wider tap area of the block, which is drawn after it.
        position: 'relative', zIndex: 1, flex: '0 0 auto', height: theme.chat.sent.height, width: widthOf(size, theme.chat.sent), maxWidth: '100%', overflow: 'hidden',
        boxSizing: 'border-box', border: 1, borderColor: theme.chat.line, borderRadius: `${theme.chat.radius.inner}px`, color: 'text.disabled',
        '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main' }, [TOUCH]: { minWidth: theme.chat.sent.least },
      })}>
      {failed ? <Icon name="image" size={16} /> : (
        <Box component="img" src={shown} alt={name} loading="lazy" decoding="async" draggable={false}
          onError={() => { if (shown !== fallback) setSrc(fallback); else setFailed(true); }}
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }} />
      )}
    </ButtonBase>
  );
}

// `source(index)`: the server's address of a picture of this message.
export function SentPictures({ id, pictures, source }) {
  // Made when the viewer opens and kept while it is open: a new list would set its zoom back. null: closed; undefined: never opened.
  const [viewer, setViewer] = useState(undefined);
  const name = i => tfill('Picture {1} of {2}', i + 1, pictures.length);
  const address = i => sentUrl(id, i) || source(i);
  const open = index => setViewer({ index, items: pictures.map((size, i) => ({ kind: 'img', src: address(i), alt: name(i), ...(size ? { natural: { w: size.width, h: size.height } } : {}) })) });
  return (
    <>
      <Box className="h5-chat-sent-pictures" sx={theme => ({ display: 'flex', flexWrap: 'wrap', gap: `${theme.chat.sent.gap}px`, maxWidth: '100%' })}>
        {pictures.map((size, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <Thumbnail key={i} url={address(i)} fallback={source(i)} size={size} name={name(i)} onOpen={() => open(i)} />
        ))}
      </Box>
      {viewer !== undefined ? (
        // The viewer is drawn elsewhere, but its events pass through here on their way up: its taps are not the block's. Keys go on: the viewer
        // reads them from the window.
        <Box component="span" onClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}>
          <ImageViewer items={viewer ? viewer.items : null} index={viewer ? viewer.index : 0} onIndex={index => setViewer(current => (current ? { ...current, index } : current))} onClose={() => setViewer(null)} />
        </Box>
      ) : null}
    </>
  );
}
