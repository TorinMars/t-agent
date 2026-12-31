// The pure helpers of the News page (scripts/h5-shell/news-model.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');

test('the list body, appending a page, the read state and the failed feeds', async () => {
  const { listBody, appendPage, withRead, failedFeeds, PAGE_SIZE } = await import('../scripts/h5-shell/news-model.mjs');
  assert.deepEqual(listBody(), { limit: PAGE_SIZE });
  assert.deepEqual(listBody({ feed: 'nf-1', unread: true, cursor: '1.2' }), { feed: 'nf-1', unread: true, cursor: '1.2', limit: PAGE_SIZE });
  assert.deepEqual(appendPage([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }]).map(item => item.id), [1, 2, 3]);
  const rows = [{ id: 1, read: false }, { id: 2, read: false }];
  const marked = withRead(rows, [2], true);
  assert.equal(marked[0], rows[0]);
  assert.equal(marked[1].read, true);
  assert.deepEqual(failedFeeds([{ enabled: true, error: 'x' }, { enabled: false, error: 'y' }, { enabled: true, error: '' }]).map(item => item.error), ['x']);
});
