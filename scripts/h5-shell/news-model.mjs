// The pure helpers of the News app (NewsApp.jsx; docs/design/news.md): the addresses of the requests and the list edits. No React and no requests
// (test/h5-news-model.test.js runs them in Node).
export const NEWS_URL = '/api/news';
export const PAGE_SIZE = 50;

export const listBody = ({ feed = '', unread = false, cursor = '' } = {}) => ({ ...(feed ? { feed } : {}), ...(unread ? { unread: true } : {}), ...(cursor ? { cursor } : {}), limit: PAGE_SIZE });

// The next page after the shown rows, without a row twice.
export function appendPage(shown, next) {
  const ids = new Set(shown.map(item => item.id));
  return [...shown, ...next.filter(item => !ids.has(item.id))];
}

// The rows with the read state of `ids` changed.
export function withRead(articles, ids, read) {
  const wanted = new Set(ids);
  return articles.map(item => (wanted.has(item.id) && item.read !== read ? { ...item, read } : item));
}

// The names of the feeds that could not be read, as one text; only feeds that are on.
export const failedFeeds = feeds => (feeds || []).filter(item => item.enabled && item.error);

// The unread articles of every feed that is on.
export const unreadTotal = feeds => (feeds || []).reduce((sum, item) => sum + (item.enabled ? item.unread || 0 : 0), 0);
