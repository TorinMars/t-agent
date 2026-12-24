// How a browser script goes to a destination on a phone: the rail inside the navigation drawer ("The rail on a phone" in docs/design/page-navigation.md).
// The drawer is opened through the page's own action, so it works from any page, a Learn mode or a Settings group included; the tap on the rail's item is
// the person's. `view`: sessions, attention, settings, apps or an app's id.
async function phoneDrawer(page) {
  if (!(await page.evaluate(() => Boolean(window.H5UI.get().tasksOpen)))) await page.evaluate(() => window.H5UI.actions.openTasks());
  await page.waitForFunction(() => { const paper = document.querySelector('#h5-tasks .MuiDrawer-paper'); return paper && Math.abs(paper.getBoundingClientRect().left) < 0.5; });
}

async function phoneGo(page, view) {
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openTasks);
  await phoneDrawer(page);
  const item = view === 'apps' ? '#h5-drawer-rail #h5-nav-apps' : `#h5-drawer-rail .h5-nav-item[data-view="${view}"]`;
  await page.locator(item).tap();
  await page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
}

module.exports = { phoneDrawer, phoneGo };

// Opens T-Attention on any layout: the "More" item where its menu is open, else the computer's rail, else (a phone) the drawer's rail.
async function openAttention(page, how = 'click') {
  const more = page.locator('#h5-attention:visible');
  const rail = page.locator('#h5-columns-nav #h5-nav-attention:visible');
  if (await more.count()) await more[how]();
  else if (await rail.count()) await rail[how]();
  else if (page.viewportSize().width < 900) await phoneGo(page, 'attention');
  else await page.locator('#h5-attention')[how]();
}

// What says how many items need the person, as "Attention" or "Attention (N)": the "More" item's name where there is one (a computer), else what the
// phone's menu button says. An expression for `page.waitForFunction` and `page.evaluate`.
const ATTENTION_LABEL = `((document.getElementById('h5-attention') || {}).getAttribute
  ? document.getElementById('h5-attention').getAttribute('aria-label')
  : (found => found ? 'Attention (' + found[1] + ')' : 'Attention')(/(\\d+) items? needs? you/.exec((document.querySelector('#h5-open-tasks') || document.body).getAttribute('aria-label') || '')))`;
const attentionLabel = page => page.evaluate(ATTENTION_LABEL);

Object.assign(module.exports, { openAttention, ATTENTION_LABEL, attentionLabel });
