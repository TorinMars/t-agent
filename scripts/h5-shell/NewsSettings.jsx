import { useCallback, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Actions, Feedback, Field, Hint, Section, SwitchRow, useFeedback, useOnOpen } from './Form.jsx';
import { Icon } from './Icons.jsx';
import { NEWS_URL } from './news-model.mjs';
import { feedName } from './news-name.mjs';

// The "Feeds" part of the News app's page (Settings, app:news; docs/design/news.md): each feed with its switch and its last error, remove (at once, with
// Undo) and the form that adds one (the server reads the feed before it keeps it).
export function NewsFeedsSection({ ui, opened }) {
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
    <Section id="news-feeds" title="Feeds">
      {feeds === null ? <Hint>{t('Loading…')}</Hint> : null}
      {feeds && !feeds.length ? <Hint>{t('No feed is added yet.')}</Hint> : null}
      {(feeds || []).map(feed => (
        <Box key={feed.id} className="h5-news-feed" data-feed={feed.id} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, borderBottom: 1, borderColor: 'divider', minWidth: 0 }}>
          <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
            <SwitchRow
              inputClassName="h5-news-feed-switch" label={<span translate="no">{feedName(feed.name, feed.builtin)}</span>} inputLabel={tfill('Show the articles of {1}', feedName(feed.name, feed.builtin))}
              secondary={feed.error ? <Box component="span" className="h5-news-feed-error" sx={{ color: 'error.main' }}>{t(feed.error)}</Box> : <span translate="no">{keep(feed.url)}</span>}
              checked={feed.enabled} onChange={enabled => void toggle(feed, enabled)}
            />
          </Box>
          <IconButton className="h5-news-feed-remove" onClick={() => void remove(feed)} {...named(t('Remove'))}><Icon name="delete" size={20} /></IconButton>
        </Box>
      ))}
      <Box component="form" onSubmit={add} sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1.5 }}>
        <Field id="h5-news-url" label="Feed address" type="url" value={url} onChange={event => setUrl(event.target.value)} />
        <Field id="h5-news-name" label="Name (optional)" value={name} onChange={event => setName(event.target.value)} />
        <Feedback id="h5-news-feedback" feedback={feedback} />
        <Actions>
          <Button id="h5-news-feed-add" type="submit" variant="contained" disabled={busy || !url.trim()}>{busy ? t('Checking the feed…') : t('Add feed')}</Button>
        </Actions>
      </Box>
    </Section>
  );
}
