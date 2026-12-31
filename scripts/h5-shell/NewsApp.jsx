import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import mailHtml from '../../lib/mail-html.js';
import { Pill, api, errorText, named, t, tfill, keep } from './common.jsx';
import { LayerSub, TopLayer } from './TopLayer.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { useDocumentKey } from './document-key.mjs';
import { clockWords, sinceWords } from './ago.mjs';
import { isApp } from './store.mjs';
import { NEWS_URL, appendPage, failedFeeds, listBody, withRead } from './news-model.mjs';
import { feedName } from './news-name.mjs';

// The News app (docs/design/news.md): the articles of every feed that is on, newest first, filtered by source or to the unread ones, and the reader. The
// cached list shows at once; then the server is asked to read the feeds that are older than ten minutes. A computer shows the list and the reader side by
// side; on a phone the reader is a sub-page of the layer. The content of a feed is HTML from other people: it is drawn only in a sandboxed frame (no
// scripts, forms or same origin), with the page's colours, images loaded.
const PENDING_MS = 5000;
const EMPTY_LIST = { status: 'loading', articles: [], nextCursor: null, unread: 0, error: '', more: false };

function Row({ article, selected, onOpen }) {
  const unread = !article.read;
  return (
    <ListItemButton
      className="h5-news-row" data-id={article.id} data-unread={unread ? 'true' : 'false'} selected={selected} onClick={() => onOpen(article.id)}
      sx={{ display: 'block', px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider', [TOUCH]: { minHeight: 56, py: 0.75 } }}
    >
      <Typography className="h5-news-title" variant="body2" translate="no" sx={{ fontWeight: unread ? 700 : 400, color: unread ? 'text.primary' : 'text.secondary', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' }}>{article.title}</Typography>
      <Box sx={{ display: 'flex', gap: 1, minWidth: 0, color: 'text.disabled' }}>
        <Typography className="h5-news-source" variant="caption" translate="no" noWrap sx={{ flex: '0 1 auto', minWidth: 0 }}>{feedName(article.source, article.builtin)}</Typography>
        <Typography className="h5-news-time" variant="caption" translate="no" sx={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>{sinceWords(article.publishedAt, t)}</Typography>
      </Box>
    </ListItemButton>
  );
}

function Body({ article }) {
  const theme = useTheme();
  const look = useMemo(() => ({ scheme: theme.palette.mode, background: theme.palette.background.default, color: theme.palette.text.primary, link: theme.palette.primary.main, font: theme.typography.fontFamily }), [theme]);
  const doc = useMemo(() => mailHtml.frameDocument(article.html, { images: true, look }), [article.html, look]);
  const frameKey = useDocumentKey(doc);
  return <iframe key={frameKey} className="h5-news-frame" title={t('Article')} sandbox={mailHtml.FRAME_SANDBOX} referrerPolicy="no-referrer" srcDoc={doc} style={{ width: '100%', height: '100%', border: 0, display: 'block', background: theme.palette.background.default, colorScheme: theme.palette.mode }} />;
}

function Reader({ detail }) {
  const { article } = detail;
  if (detail.status === 'loading') return <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}><CircularProgress size={28} aria-label={t('Loading…')} /></Box>;
  if (detail.status === 'error') return <Typography className="h5-news-error" color="error" sx={{ p: 2, overflowWrap: 'anywhere' }}>{detail.error}</Typography>;
  if (!article) return null;
  return (
    <Box className="h5-news-reading" data-id={article.id} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box sx={{ px: 1.5, py: 1, borderBottom: 1, borderColor: 'divider', flex: '0 0 auto', maxHeight: '45%', overflowY: 'auto' }}>
        <Typography className="h5-news-heading" variant="subtitle1" component="h3" translate="no" sx={{ fontWeight: 500, lineHeight: '24px', overflowWrap: 'anywhere' }}>{article.title}</Typography>
        <Typography className="h5-news-meta" variant="caption" component="div" translate="no" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {[feedName(article.source, article.builtin), article.author, clockWords(article.publishedAt)].filter(Boolean).join(' · ')}
        </Typography>
        {article.url ? <Button className="h5-news-original" size="small" component="a" href={article.url} target="_blank" rel="noopener noreferrer" sx={{ ml: -1, minHeight: 28, [TOUCH]: { minHeight: 44 } }}>{t('Open original')}</Button> : null}
      </Box>
      <Box sx={{ flex: '1 1 auto', minHeight: 240, position: 'relative' }}>
        {article.html ? <Body article={article} /> : <Typography className="h5-news-no-text" color="text.secondary" sx={{ p: 2 }}>{t('This feed gives no text for the article. Open the original to read it.')}</Typography>}
      </Box>
    </Box>
  );
}

const CHIP = { flex: '0 0 auto', position: 'relative', [TOUCH]: { height: 32, borderRadius: 16, '&::after': { content: '""', position: 'absolute', inset: '-6px 0' } } };

export function NewsPage({ state, ui }) {
  const open = isApp(state, 'news');
  const wide = Boolean(state.wide);
  const [feeds, setFeeds] = useState(null);
  const [list, setList] = useState(EMPTY_LIST);
  const [feed, setFeed] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selected, setSelected] = useState(0);
  const [detail, setDetail] = useState({ status: 'idle', article: null, error: '' });
  const [refreshing, setRefreshing] = useState(false);
  const [marking, setMarking] = useState(false);
  const listRequests = useRef(0);
  const detailRequests = useRef(0);
  const view = useRef({ feed: '', unreadOnly: false });
  view.current = { feed, unreadOnly };
  const wasOpen = useRef(false);

  const readFeeds = useCallback(async () => {
    try { setFeeds((await api('GET', `${NEWS_URL}/feeds`)).feeds); } catch (error) { setList(current => ({ ...current, status: 'error', error: errorText(error) })); }
  }, []);
  const readList = useCallback(async ({ cursor = '', quiet = false } = {}) => {
    const mine = ++listRequests.current;
    if (cursor) setList(current => ({ ...current, more: true }));
    else if (!quiet) setList(current => ({ ...current, status: 'loading', error: '' }));
    try {
      const answer = await api('POST', `${NEWS_URL}/articles/list`, listBody({ feed: view.current.feed, unread: view.current.unreadOnly, cursor }));
      if (mine !== listRequests.current) return;
      setList(current => ({ status: 'ready', articles: cursor ? appendPage(current.articles, answer.articles) : answer.articles, nextCursor: answer.nextCursor, unread: answer.unread, error: '', more: false }));
    } catch (error) {
      if (mine === listRequests.current) setList(current => ({ ...current, status: cursor ? 'ready' : 'error', error: errorText(error), more: false }));
    }
  }, []);

  const refresh = useCallback(async force => {
    setRefreshing(true);
    try {
      const answer = await api('POST', `${NEWS_URL}/refresh`, { force });
      await readFeeds();
      if (answer.added > 0 || force) await readList({ quiet: true });
      // Some feeds are still being read: look again in a moment.
      if (answer.pending) setTimeout(() => { void readFeeds(); void readList({ quiet: true }); }, PENDING_MS);
    } catch (error) { ui.notify(`${t('Could not refresh the news')}: ${errorText(error)}`, 'error'); } finally { setRefreshing(false); }
  }, [readFeeds, readList, ui]);

  // Opened: the cached list at once, then the feeds older than ten minutes are read.
  useEffect(() => {
    if (!open) { wasOpen.current = false; return; }
    if (wasOpen.current) return;
    wasOpen.current = true;
    void readFeeds();
    void readList().then(() => refresh(false));
  }, [open, readFeeds, readList, refresh]);
  const filtered = useRef(false);
  useEffect(() => {
    if (!open) return;
    if (!filtered.current) { filtered.current = true; return; }
    void readList();
  }, [feed, unreadOnly]); // eslint-disable-line react-hooks/exhaustive-deps -- only a change of the filter
  // A feed that was turned off or removed while the filter named it.
  useEffect(() => { if (feed && feeds && !feeds.some(item => item.id === feed && item.enabled)) setFeed(''); }, [feeds, feed]);

  const openArticle = useCallback(async id => {
    setSelected(id);
    const mine = ++detailRequests.current;
    setDetail({ status: 'loading', article: null, error: '' });
    try {
      const article = await api('GET', `${NEWS_URL}/articles/${id}`);
      if (mine !== detailRequests.current) return;
      setDetail({ status: 'ready', article, error: '' });
      if (!article.read) {
        await api('POST', `${NEWS_URL}/articles/${id}/mark`, { read: true });
        setList(current => ({ ...current, articles: withRead(current.articles, [id], true), unread: Math.max(0, current.unread - 1) }));
        void readFeeds();
      }
    } catch (error) {
      if (mine === detailRequests.current) setDetail({ status: 'error', article: null, error: errorText(error) });
    }
  }, [readFeeds]);
  const closeReading = () => { detailRequests.current += 1; setSelected(0); setDetail({ status: 'idle', article: null, error: '' }); };

  const markAll = async () => {
    if (marking) return;
    setMarking(true);
    try {
      const { ids } = await api('POST', `${NEWS_URL}/articles/mark-all`, feed ? { feed } : {});
      setList(current => ({ ...current, articles: withRead(current.articles, ids, true), unread: 0 }));
      void readFeeds();
      const undo = async () => {
        try {
          await api('POST', `${NEWS_URL}/articles/mark-many`, { ids, read: false });
          await readFeeds();
          await readList({ quiet: true });
        } catch (error) { ui.notify(`${t('Could not undo')}: ${errorText(error)}`, 'error'); }
      };
      if (ids.length) ui.notify(tfill('{1} marked as read', ids.length), 'info', { action: { label: 'Undo', run: () => { void undo(); } } });
    } catch (error) { ui.notify(errorText(error), 'error'); } finally { setMarking(false); }
  };

  const openSettings = () => { ui.actions.closeNews(); ui.actions.openSettings('news-feeds'); };
  const shown = (feeds || []).filter(item => item.enabled);
  const failed = failedFeeds(feeds);
  const noFeeds = feeds !== null && !shown.length;

  const filters = feeds && shown.length ? (
    <Box className="h5-news-filters" sx={{ borderBottom: 1, borderColor: 'divider', flex: '0 0 auto' }}>
      <Box className="h5-news-sources" role="group" aria-label={t('Source')} sx={{ display: 'flex', gap: 0.5, px: 1, py: 0.75, flexWrap: wide ? 'wrap' : 'nowrap', overflowX: wide ? 'visible' : 'auto' }}>
        <Pill label={t('All')} className="h5-news-source-all" filled={!feed} tone={!feed ? 'primary' : 'default'} aria-pressed={!feed} onClick={() => setFeed('')} sx={CHIP} />
        {shown.map(item => (
          <Pill key={item.id} label={<span translate="no">{feedName(item.name, item.builtin)}</span>} className="h5-news-source-chip" data-feed={item.id} filled={feed === item.id} tone={feed === item.id ? 'primary' : 'default'} aria-pressed={feed === item.id} onClick={() => setFeed(item.id)} sx={CHIP} />
        ))}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 1, pb: 0.5 }}>
        <Pill id="h5-news-unread" label={list.unread ? tfill('Unread only ({1})', list.unread) : t('Unread only')} filled={unreadOnly} tone={unreadOnly ? 'primary' : 'default'} aria-pressed={unreadOnly} onClick={() => setUnreadOnly(value => !value)} sx={CHIP} />
        <Button id="h5-news-mark-all" size="small" disabled={marking || !list.unread} onClick={() => void markAll()} sx={{ minHeight: 28, fontSize: 13, whiteSpace: 'nowrap', [TOUCH]: { minHeight: 44 } }}>{t('Mark all read')}</Button>
      </Box>
    </Box>
  ) : null;

  const listPart = (
    <Box id="h5-news-list" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehaviorY: 'contain' }}>
      {failed.length ? (
        <Typography className="h5-news-failed" variant="body2" color="error" sx={{ px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
          {tfill('Could not load: {1}', failed.map(item => feedName(item.name, item.builtin)).join(', '))}
        </Typography>
      ) : null}
      {noFeeds ? (
        <Box className="h5-news-empty" sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'flex-start' }}>
          <Typography>{t('No feed is on.')}</Typography>
          <Button id="h5-news-add" variant="contained" onClick={openSettings}>{t('Open News settings')}</Button>
        </Box>
      ) : null}
      {!noFeeds && list.status === 'loading' ? <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}><CircularProgress size={28} aria-label={t('Loading…')} /></Box> : null}
      {list.status === 'error' ? <Box className="h5-news-error" sx={{ p: 2 }}><Typography color="error" sx={{ overflowWrap: 'anywhere' }}>{list.error}</Typography><Button sx={{ mt: 1 }} onClick={() => { void readFeeds(); void readList(); }}>{t('Try again')}</Button></Box> : null}
      {!noFeeds && list.status === 'ready' && !list.articles.length ? <Typography className="h5-news-empty" color="text.secondary" sx={{ p: 2 }}>{refreshing ? t('Loading the news…') : unreadOnly ? t('No unread articles.') : t('No articles yet.')}</Typography> : null}
      {!noFeeds && list.status !== 'loading' ? list.articles.map(article => <Row key={article.id} article={article} selected={article.id === selected} onOpen={id => void openArticle(id)} />) : null}
      {list.nextCursor && list.status === 'ready' ? <Box sx={{ p: 1, display: 'flex', justifyContent: 'center' }}><Button id="h5-news-more" disabled={list.more} onClick={() => void readList({ cursor: list.nextCursor })}>{list.more ? t('Loading…') : t('Load more')}</Button></Box> : null}
    </Box>
  );

  const reading = selected ? <Reader detail={detail} /> : null;
  const columns = (
    <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
      <Box className="h5-news-left" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: wide ? '0 0 400px' : '1 1 auto', borderRight: wide ? 1 : 0, borderColor: 'divider' }}>
        {filters}
        {listPart}
      </Box>
      {wide ? (
        <Box className="h5-news-right" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: '1 1 auto' }}>
          {reading || <Typography className="h5-news-none" color="text.secondary" sx={{ px: 2, py: 3 }}>{noFeeds ? '' : t('Select an article to read it.')}</Typography>}
        </Box>
      ) : null}
    </Box>
  );
  const readerOpen = !wide && Boolean(reading);
  const lastReading = useRef(null);
  if (reading) lastReading.current = reading;
  const reader = wide ? null : (
    <LayerSub id="h5-news-reader" className="h5-news-reader" open={readerOpen} label={t('Article')} onExited={() => { lastReading.current = null; }}>
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton className="h5-news-reader-back" onClick={closeReading} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Typography variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Article')}</Typography>
        </Toolbar>
      </AppBar>
      {reading || lastReading.current}
    </LayerSub>
  );
  const buttons = (
    <>
      <IconButton id="h5-news-refresh" disabled={refreshing} onClick={() => void refresh(true)} {...named(t('Refresh'))}>{refreshing ? <CircularProgress size={20} aria-label={t('Loading…')} /> : <Icon name="reload" size={22} />}</IconButton>
      <IconButton id="h5-news-settings" onClick={openSettings} {...named(t('News settings'))}><Icon name="setting" size={22} /></IconButton>
    </>
  );
  return (
    <TopLayer
      id="h5-news-page" surface="news" open={open} wide={wide} onClose={() => ui.actions.closeNews()} title={t('News')} titleId="h5-news-title" closeClass="h5-news-close" extra={buttons}
      menuId="h5-news-menu" rootProps={{ className: 'h5-news-page' }} paperClassName="h5-sheet-panel" onStep={readerOpen ? closeReading : undefined} sub={reader}
    >
      {columns}
    </TopLayer>
  );
}
