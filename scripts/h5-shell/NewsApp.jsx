import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import mailHtml from '../../lib/mail-html.js';
import { Pill, api, errorText, named, t, tfill, keep } from './common.jsx';
import { LayerSub, TopLayer } from './TopLayer.jsx';
import { Icon } from './Icons.jsx';
import { MONO_FONT, TOUCH } from './theme.mjs';
import { useDocumentKey } from './document-key.mjs';
import { clockWords, sinceWords } from './ago.mjs';
import { isApp } from './store.mjs';
import { NewsFeedsSection } from './NewsSettings.jsx';
import { NEWS_URL, appendPage, failedFeeds, listBody, unreadTotal, withRead } from './news-model.mjs';
import { feedName } from './news-name.mjs';

// The News app (docs/design/news.md). A computer shows three columns: the sources with their unread counts, the articles (newest first) and the reader.
// A phone has a row of source chips over the list, and the reader is a sub-page of the layer. The cached list shows at once; then the server is asked
// to read the feeds that are older than ten minutes. "News settings" (the gear) is the same component as the app's page in Settings, shown in the panel.
// The content of a feed is HTML from other people: it is drawn only in a sandboxed frame (no scripts, forms or same origin), with the page's colours,
// images loaded.
const PENDING_MS = 5000;
const MEASURE = 720; // the width of the reader's text
const EMPTY_LIST = { status: 'loading', articles: [], nextCursor: null, unread: 0, error: '', more: false };
const NARROW = '@media (max-width: 1199px)';
const MONO = { fontFamily: MONO_FONT };
const TOOL = { minHeight: 28, fontSize: 13, whiteSpace: 'nowrap', [TOUCH]: { minHeight: 44 } };

function Row({ article, selected, wide, onOpen }) {
  const unread = !article.read;
  return (
    <ListItemButton
      className="h5-news-row" data-id={article.id} data-unread={unread ? 'true' : 'false'} selected={selected} onClick={() => onOpen(article.id)}
      sx={{ display: 'flex', alignItems: 'flex-start', flex: '0 0 auto', minHeight: 44, pl: 0, pr: 1.5, py: '4px', borderBottom: 1, borderColor: 'divider', [TOUCH]: { minHeight: 56, py: 0.75 } }}
    >
      <Box component="span" sx={{ flex: '0 0 20px', display: 'flex', justifyContent: 'center', pt: '7px' }}>
        {unread ? <Box component="span" className="h5-news-dot" sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'primary.main' }} /> : null}
      </Box>
      <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>
        <Typography
          className="h5-news-title" variant="body2" component="span" translate="no" noWrap={wide}
          sx={[{ display: 'block', fontWeight: unread ? 700 : 400, color: unread ? 'text.primary' : 'text.secondary' }, !wide && { overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' }]}
        >{article.title}</Typography>
        <Box component="span" sx={{ display: 'flex', gap: 1, minWidth: 0, color: 'text.disabled' }}>
          <Typography className="h5-news-source" variant="caption" translate="no" noWrap sx={{ ...MONO, flex: '0 1 auto', minWidth: 0 }}>{feedName(article.source, article.builtin)}</Typography>
          <Typography className="h5-news-time" variant="caption" translate="no" sx={{ ...MONO, ml: 'auto', flex: '0 0 auto', whiteSpace: 'nowrap' }}>{sinceWords(article.publishedAt, t)}</Typography>
        </Box>
      </Box>
    </ListItemButton>
  );
}

function Body({ article }) {
  const theme = useTheme();
  const look = useMemo(() => ({ scheme: theme.palette.mode, background: theme.palette.background.default, color: theme.palette.text.primary, link: theme.palette.primary.main, font: theme.typography.fontFamily, maxWidth: MEASURE }), [theme]);
  const doc = useMemo(() => mailHtml.frameDocument(article.html, { images: true, look }), [article.html, look]);
  const frameKey = useDocumentKey(doc);
  return <iframe key={frameKey} className="h5-news-frame" title={t('Article')} sandbox={mailHtml.FRAME_SANDBOX} referrerPolicy="no-referrer" srcDoc={doc} style={{ width: '100%', height: '100%', border: 0, display: 'block', background: theme.palette.background.default, colorScheme: theme.palette.mode }} />;
}

// A labelled address of an item that has no text of its own.
const Address = ({ label, url, children }) => (
  <Box sx={{ mb: 1.25, ...MONO }}>
    <Typography variant="caption" component="div" color="text.disabled" sx={MONO}>{t(label)}</Typography>
    <Typography variant="caption" component="a" href={url} target="_blank" rel="noopener noreferrer" translate="no" sx={{ ...MONO, display: 'block', color: 'text.secondary', textDecoration: 'none', overflowWrap: 'anywhere' }}>{keep(url)}</Typography>
    {children}
  </Box>
);

const ACTION = { minHeight: 32, [TOUCH]: { minHeight: 44 } };

function Reader({ detail, wide }) {
  const { article } = detail;
  if (detail.status === 'loading') return <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}><CircularProgress size={28} aria-label={t('Loading…')} /></Box>;
  if (detail.status === 'error') return <Typography className="h5-news-error" color="error" sx={{ p: 2, overflowWrap: 'anywhere' }}>{detail.error}</Typography>;
  if (!article) return null;
  const side = wide ? 3 : 2;
  const { link } = article;
  return (
    <Box className="h5-news-reading" data-id={article.id} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box sx={{ px: side, pt: wide ? 2 : 1.5, flex: '0 0 auto', maxHeight: '55%', overflowY: 'auto' }}>
        <Box sx={{ maxWidth: MEASURE - 24, borderBottom: 1, borderColor: 'divider', pb: 1.5 }}>
          <Typography className="h5-news-heading" variant="h6" component="h3" translate="no" sx={{ overflowWrap: 'anywhere' }}>{article.title}</Typography>
          <Typography className="h5-news-meta" variant="caption" component="div" translate="no" color="text.secondary" sx={{ ...MONO, mt: 0.75, mb: 1.25, overflowWrap: 'anywhere' }}>
            {[feedName(article.source, article.builtin), article.author].filter(Boolean).join(' · ')}<br />{clockWords(article.publishedAt)}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {article.url ? <Button className="h5-news-original" variant="outlined" size="small" component="a" href={article.url} target="_blank" rel="noopener noreferrer" startIcon={<Icon name="link" size={16} />} sx={ACTION}>{t('Open original')}</Button> : null}
            {link && link.comments ? <Button className="h5-news-comments" size="small" component="a" href={link.comments} target="_blank" rel="noopener noreferrer" sx={ACTION}>{t('Comments')}</Button> : null}
          </Box>
        </Box>
      </Box>
      {article.html ? (
        <Box sx={{ flex: '1 1 auto', minHeight: 200, pl: wide ? 1.5 : 0.5, pr: wide ? 0 : 0.5 }}><Body article={article} /></Box>
      ) : (
        <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: side, py: 1.5 }}>
          <Typography className="h5-news-no-text" variant="body2" color="text.disabled" sx={{ mb: 1.25 }}>{link ? t('This feed item is only a link.') : t('The feed has no text for this item.')}</Typography>
          {article.url ? <Address label="Link" url={article.url} /> : null}
          {link && link.comments ? (
            <Address label="Discussion" url={link.comments}>
              <Typography variant="caption" component="div" color="text.secondary" sx={MONO}>{tfill('{1} points · {2} comments when fetched', link.points, link.count)}</Typography>
            </Address>
          ) : null}
        </Box>
      )}
    </Box>
  );
}

const CHIP = { flex: '0 0 auto', position: 'relative', gap: 0.75, [TOUCH]: { height: 28, borderRadius: 2, '&::after': { content: '""', position: 'absolute', inset: '-8px 0' } } };
const Warning = () => <Box component="span" className="h5-news-source-warning" sx={{ display: 'inline-flex', flex: '0 0 auto', color: 'warning.main' }}><Icon name="warning" size={12} /></Box>;
const Count = ({ value }) => <Typography component="span" variant="caption" translate="no" className="h5-news-count" sx={{ ...MONO, flex: '0 0 auto', opacity: 0.7 }}>{value || ''}</Typography>;

export function NewsPage({ state, ui }) {
  const open = isApp(state, 'news');
  const wide = Boolean(state.wide);
  const [feeds, setFeeds] = useState(null);
  const [list, setList] = useState(EMPTY_LIST);
  const [feed, setFeed] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selected, setSelected] = useState(0);
  const [detail, setDetail] = useState({ status: 'idle', article: null, error: '' });
  const [settings, setSettings] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [marking, setMarking] = useState(false);
  const listRequests = useRef(0);
  const detailRequests = useRef(0);
  const view = useRef({ feed: '', unreadOnly: false });
  view.current = { feed, unreadOnly };
  const wasOpen = useRef(false);

  const readFeeds = useCallback(async () => {
    try {
      const answer = await api('GET', `${NEWS_URL}/feeds`);
      setFeeds(answer.feeds);
      return answer.feeds;
    } catch (error) { setList(current => ({ ...current, status: 'error', error: errorText(error) })); return null; }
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

  // `force`: every feed, whatever its age (the Refresh and Retry buttons). Resolves { added, pending, feeds }, null when the request failed.
  const refresh = useCallback(async force => {
    setRefreshing(true);
    try {
      const answer = await api('POST', `${NEWS_URL}/refresh`, { force });
      const now = await readFeeds();
      if (answer.added > 0 || force) await readList({ quiet: true });
      // Some feeds are still being read: look again in a moment.
      if (answer.pending) setTimeout(() => { void readFeeds(); void readList({ quiet: true }); }, PENDING_MS);
      return { ...answer, feeds: now };
    } catch (error) { ui.notify(`${t('Could not refresh the news')}: ${errorText(error)}`, 'error'); return null; } finally { setRefreshing(false); }
  }, [readFeeds, readList, ui]);
  const refreshPressed = async () => {
    const answer = await refresh(true);
    if (!answer || answer.pending) return;
    ui.notify(answer.added === 1 ? t('1 new article') : answer.added ? tfill('{1} new articles', answer.added) : t('No new articles'), 'info');
  };
  const retry = async () => {
    const answer = await refresh(true);
    if (!answer || answer.pending) return;
    ui.notify(failedFeeds(answer.feeds).length ? t('Still could not be loaded') : t('Sources loaded'), 'info');
  };

  // Opened: the cached list at once, then the feeds older than ten minutes are read.
  useEffect(() => {
    if (!open) { wasOpen.current = false; setSettings(false); return; }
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

  const closeReading = useCallback(() => { detailRequests.current += 1; setSelected(0); setDetail({ status: 'idle', article: null, error: '' }); }, []);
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
  const chooseFeed = id => { setFeed(id); closeReading(); };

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
      if (ids.length) ui.notify(tfill('{1} articles marked as read', ids.length), 'info', { action: { label: 'Undo', run: () => { void undo(); } } });
    } catch (error) { ui.notify(errorText(error), 'error'); } finally { setMarking(false); }
  };

  const openSettings = () => setSettings(true);
  const closeSettings = () => { setSettings(false); void readFeeds(); void readList({ quiet: true }); };
  const shown = (feeds || []).filter(item => item.enabled);
  const failed = failedFeeds(feeds);
  const noFeeds = feeds !== null && !shown.length;
  const total = unreadTotal(feeds);
  const sources = [{ id: '', name: t('All sources'), short: t('All'), unread: total, error: '' }, ...shown.map(item => ({ ...item, name: feedName(item.name, item.builtin) }))];

  const column = wide && shown.length ? (
    <Box className="h5-news-sources" role="group" aria-label={t('Source')} sx={{ flex: '0 0 192px', [NARROW]: { flexBasis: 160 }, minWidth: 0, overflowY: 'auto', py: 0.5, borderRight: 1, borderColor: 'divider' }}>
      {sources.map(item => (
        <ListItemButton
          key={item.id} className={item.id ? 'h5-news-source-chip' : 'h5-news-source-all'} data-feed={item.id || undefined} selected={feed === item.id} aria-pressed={feed === item.id} onClick={() => chooseFeed(item.id)}
          sx={{ gap: 1, minHeight: 28, py: 0, px: 1.5, color: feed === item.id ? 'primary.main' : 'text.secondary', [TOUCH]: { minHeight: 44 } }}
        >
          <Typography component="span" variant="body2" noWrap translate="no" title={item.name} sx={{ flex: '1 1 auto', minWidth: 0 }}>{item.name}</Typography>
          {item.error ? <Warning /> : null}
          <Count value={item.unread} />
        </ListItemButton>
      ))}
    </Box>
  ) : null;

  const chips = !wide && shown.length ? (
    <Box className="h5-news-sources" role="group" aria-label={t('Source')} sx={{ display: 'flex', flex: '0 0 auto', gap: 0.75, px: 1, py: 1, overflowX: 'auto', scrollbarWidth: 'none', borderBottom: 1, borderColor: 'divider' }}>
      {sources.map(item => (
        <Pill
          key={item.id} className={item.id ? 'h5-news-source-chip' : 'h5-news-source-all'} data-feed={item.id || undefined} filled={feed === item.id} tone={feed === item.id ? 'primary' : 'default'} aria-pressed={feed === item.id} onClick={() => chooseFeed(item.id)} sx={CHIP}
          label={<><span translate="no">{item.short || item.name}</span>{item.error ? <Warning /> : null}<Count value={item.unread} /></>}
        />
      ))}
    </Box>
  ) : null;

  const tools = feeds && shown.length ? (
    <Box className="h5-news-tools" sx={{ display: 'flex', flex: '0 0 auto', alignItems: 'center', justifyContent: 'space-between', gap: 1, pl: 1.5, pr: 1, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
      <ToggleButtonGroup size="small" exclusive color="primary" value={unreadOnly ? 'unread' : 'all'} onChange={(event, value) => { if (value) { setUnreadOnly(value === 'unread'); closeReading(); } }} aria-label={t('Show')}>
        <ToggleButton id="h5-news-all" value="all" sx={{ ...TOOL, px: 1.5, py: 0 }}>{t('All')}</ToggleButton>
        <ToggleButton id="h5-news-unread" value="unread" sx={{ ...TOOL, px: 1.5, py: 0 }}>{tfill('Unread only ({1})', list.unread)}</ToggleButton>
      </ToggleButtonGroup>
      <Button id="h5-news-mark-all" size="small" disabled={marking || !list.unread} onClick={() => void markAll()} sx={TOOL}>{t('Mark all read')}</Button>
    </Box>
  ) : null;

  const failedNames = failed.map(item => feedName(item.name, item.builtin)).join(', ');
  const failLine = failed.length ? (
    <Box className="h5-news-failed" sx={{ display: 'flex', flex: '0 0 auto', alignItems: 'center', gap: 1, minHeight: 32, pl: 1.5, pr: 1, borderBottom: 1, borderColor: 'divider', color: 'warning.main' }}>
      <Icon name="warning" size={14} />
      <Typography variant="caption" noWrap title={failedNames} sx={{ flex: '1 1 auto', minWidth: 0 }}>{failed.length === 1 ? tfill('1 source could not be loaded: {1}', failedNames) : tfill('{1} sources could not be loaded: {2}', failed.length, failedNames)}</Typography>
      <Button id="h5-news-retry" size="small" disabled={refreshing} onClick={() => void retry()} sx={{ minHeight: 24, [TOUCH]: { minHeight: 44 } }}>{t('Retry')}</Button>
    </Box>
  ) : null;

  const empty = (text, label, run) => (
    <Box className="h5-news-empty" sx={{ px: 2, py: 3, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}>
      <Typography variant="body2" color="text.secondary">{text}</Typography>
      {label ? <Button className="h5-news-empty-action" variant="outlined" size="small" onClick={run} sx={ACTION}>{label}</Button> : null}
    </Box>
  );
  let nothing = null;
  if (noFeeds) nothing = empty(t('No sources are on.'), t('Open News settings'), openSettings);
  else if (list.status === 'ready' && !list.articles.length) {
    if (refreshing) nothing = empty(t('Loading the news…'));
    else if (unreadOnly) nothing = empty(t('Nothing unread. You are up to date.'), t('Show all articles'), () => setUnreadOnly(false));
    else nothing = empty(t('No articles from this source yet.'), t('Refresh'), () => void refreshPressed());
  }

  const listPart = (
    <Box id="h5-news-list" sx={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehaviorY: 'contain' }}>
      {nothing}
      {!noFeeds && list.status === 'loading' ? <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}><CircularProgress size={28} aria-label={t('Loading…')} /></Box> : null}
      {list.status === 'error' ? <Box className="h5-news-error" sx={{ p: 2 }}><Typography color="error" sx={{ overflowWrap: 'anywhere' }}>{list.error}</Typography><Button sx={{ mt: 1 }} onClick={() => { void readFeeds(); void readList(); }}>{t('Try again')}</Button></Box> : null}
      {!noFeeds && list.status !== 'loading' ? list.articles.map(article => <Row key={article.id} article={article} wide={wide} selected={article.id === selected} onOpen={id => void openArticle(id)} />) : null}
      {list.nextCursor && list.status === 'ready' ? <Box sx={{ p: 1, display: 'flex', flex: '0 0 auto', justifyContent: 'center' }}><Button id="h5-news-more" disabled={list.more} onClick={() => void readList({ cursor: list.nextCursor })}>{list.more ? t('Loading…') : t('Load more')}</Button></Box> : null}
    </Box>
  );

  const reading = selected ? <Reader detail={detail} wide={wide} /> : null;
  const columns = (
    <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
      {column}
      <Box className="h5-news-left" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: wide ? '0 0 440px' : '1 1 auto', ...(wide ? { [NARROW]: { flexBasis: 360 }, borderRight: 1, borderColor: 'divider' } : {}) }}>
        {chips}
        {tools}
        {failLine}
        {listPart}
      </Box>
      {wide ? (
        <Box className="h5-news-right" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, flex: '1 1 auto', bgcolor: 'background.default' }}>
          {reading || <Typography className="h5-news-none" variant="body2" color="text.secondary" sx={{ px: 2, py: 3 }}>{noFeeds || feeds === null ? '' : tfill('{1} unread. Select an article to read it.', total)}</Typography>}
        </Box>
      ) : null}
    </Box>
  );
  const readerOpen = !wide && Boolean(reading);
  const lastReading = useRef(null);
  if (reading) lastReading.current = { node: reading, title: detail.article ? feedName(detail.article.source, detail.article.builtin) : t('Article') };
  const settingsBody = (
    <Box className="h5-news-settings" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
      <NewsFeedsSection ui={ui} opened={open && settings} inPanel />
    </Box>
  );
  const subHeader = (title, onBack, className) => (
    <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
        <IconButton className={className} onClick={onBack} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
        <Typography variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{title}</Typography>
      </Toolbar>
    </AppBar>
  );
  const subs = wide ? null : (
    <>
      <LayerSub id="h5-news-reader" className="h5-news-reader" open={readerOpen && !settings} label={t('Article')} onExited={() => { lastReading.current = null; }}>
        {subHeader(lastReading.current ? <span translate="no">{lastReading.current.title}</span> : t('Article'), closeReading, 'h5-news-reader-back')}
        {reading || (lastReading.current && lastReading.current.node)}
      </LayerSub>
      <LayerSub id="h5-news-settings-sub" open={settings} label={t('News settings')}>
        {subHeader(t('News settings'), closeSettings, 'h5-news-settings-back')}
        {settingsBody}
      </LayerSub>
    </>
  );
  const inSettings = wide && settings;
  const buttons = inSettings ? null : (
    <>
      <IconButton id="h5-news-refresh" disabled={refreshing} onClick={() => void refreshPressed()} {...named(t('Refresh'))}>{refreshing ? <CircularProgress size={20} aria-label={t('Loading…')} /> : <Icon name="reload" size={22} />}</IconButton>
      <IconButton id="h5-news-settings" onClick={openSettings} {...named(t('News settings'))}><Icon name="setting" size={22} /></IconButton>
    </>
  );
  return (
    <TopLayer
      id="h5-news-page" surface="news" open={open} wide={wide} onClose={() => ui.actions.closeNews()} title={inSettings ? t('News settings') : t('News')} titleId="h5-news-title" closeClass="h5-news-close" extra={buttons}
      start={inSettings ? <IconButton className="h5-news-settings-back" onClick={closeSettings} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton> : null}
      menuId="h5-news-menu" rootProps={{ className: 'h5-news-page' }} paperClassName="h5-sheet-panel" onStep={settings ? closeSettings : readerOpen ? closeReading : undefined} sub={subs}
    >
      {inSettings ? settingsBody : columns}
    </TopLayer>
  );
}
