import { useCallback, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Feedback, Field, Hint, INPUT_INSIDE, useFeedback, useOnOpen } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { MONO_FONT, TOUCH } from './theme.mjs';
import { NEWS_URL } from './news-model.mjs';
import { feedName } from './news-name.mjs';

// The sources of the News app (docs/design/news.md): each feed with its address, its last error, its switch and remove (at once, with Undo), and the
// form that adds one (the server reads the feed before it keeps it). One component, shown twice: "News settings" inside the News panel (`inPanel`: with
// its own padding) and the app's own page app:news in Settings.
const MONO = { fontFamily: MONO_FONT };
const Heading = ({ id, children }) => <Typography id={id} variant="overline" component="h3" color="text.disabled" sx={{ display: 'block', pt: 1 }}>{children}</Typography>;

export function NewsFeedsSection({ ui, opened, inPanel = false }) {
  const [feeds, setFeeds] = useState(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const load = useCallback(async () => {
    try { setFeeds((await api('GET', `${NEWS_URL}/feeds`)).feeds); } catch (error) { say(errorText(error), true); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useOnOpen(opened, load);

  const toggle = async (feed, enabled) => {
    setFeeds(current => current.map(item => (item.id === feed.id ? { ...item, enabled } : item)));
    try { await api('PATCH', `${NEWS_URL}/feeds/${feed.id}`, { enabled }); } catch (error) { ui.notify(errorText(error), 'error'); void load(); }
  };
  const remove = async feed => {
    try {
      await ui.undoableDelete.run({
        text: tfill('Removed the feed {1}', feedName(feed.name, feed.builtin)),
        remove: async () => { await api('DELETE', `${NEWS_URL}/feeds/${feed.id}`); return { undo: true }; },
        restore: async () => { await api('POST', `${NEWS_URL}/feeds/${feed.id}/restore`, {}); await load(); },
        gone: () => setFeeds(current => current.filter(item => item.id !== feed.id)),
      });
    } catch (error) { ui.notify(errorText(error), 'error'); }
  };
  const add = async event => {
    event.preventDefault();
    if (busy || !url.trim()) return;
    setBusy(true);
    say('');
    try {
      await api('POST', `${NEWS_URL}/feeds`, { url: url.trim(), name: name.trim() });
      setUrl('');
      setName('');
      say('Feed added');
      await load();
    } catch (error) { say(errorText(error), true); } finally { setBusy(false); }
  };

  return (
    <Box component="section" id="h5-sec-news-feeds" aria-labelledby="h5-sec-news-feeds-title" className="h5-setting-section" sx={{ maxWidth: 720, minWidth: 0, ...(inPanel ? { px: 2, pb: 4 } : {}) }}>
      <Heading id="h5-sec-news-feeds-title">{t('Sources')}</Heading>
      {feeds === null ? <Hint>{t('Loading…')}</Hint> : null}
      {feeds && !feeds.length ? <Hint>{t('No feed is added yet.')}</Hint> : null}
      {(feeds || []).map(feed => (
        <Box key={feed.id} className="h5-news-feed" data-feed={feed.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 44, borderBottom: 1, borderColor: 'divider', minWidth: 0, [TOUCH]: { minHeight: 52 } }}>
          <Box sx={{ flex: '1 1 auto', minWidth: 0, py: 0.5 }}>
            <Typography variant="body2" noWrap translate="no">{feedName(feed.name, feed.builtin)}</Typography>
            <Typography variant="caption" component="div" noWrap translate="no" color="text.disabled" title={feed.url} sx={MONO}>{keep(feed.url.replace(/^https?:\/\//, ''))}</Typography>
            {feed.error ? <Typography className="h5-news-feed-error" variant="caption" component="div" color="error" sx={{ overflowWrap: 'anywhere' }}>{tfill('Last fetch: {1}', t(feed.error))}</Typography> : null}
          </Box>
          <Switch
            checked={feed.enabled} onChange={event => void toggle(feed, event.target.checked)} sx={{ flexShrink: 0 }}
            slotProps={{ input: { className: 'h5-news-feed-switch', 'aria-label': tfill('Show the articles of {1}', feedName(feed.name, feed.builtin)), style: INPUT_INSIDE } }}
          />
          <IconButton className="h5-news-feed-remove" onClick={() => void remove(feed)} {...named(t('Remove'))}><Icon name="delete" size={18} /></IconButton>
        </Box>
      ))}
      <Heading>{t('Add a source')}</Heading>
      <Box component="form" noValidate onSubmit={add} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 1, pt: 1 }}>
        <Field id="h5-news-url" label="Feed URL (RSS or Atom)" type="url" value={url} onChange={event => setUrl(event.target.value)} sx={{ flex: '3 1 260px', width: 'auto' }} />
        <Field id="h5-news-name" label="Name (optional)" value={name} onChange={event => setName(event.target.value)} sx={{ flex: '1 1 150px', width: 'auto', [TOUCH]: { flexBasis: '100%' } }} />
        <Button id="h5-news-feed-add" type="submit" variant="contained" disabled={busy || !url.trim()} sx={{ ml: 'auto', minHeight: 40, [TOUCH]: { minHeight: 44 } }}>{busy ? t('Checking the feed…') : t('Add')}</Button>
        <Box sx={{ flexBasis: '100%' }}><Feedback id="h5-news-feedback" feedback={feedback} /></Box>
      </Box>
    </Box>
  );
}
