// The one way the headless browser scripts (scripts/test-*-browser.cjs) move around the Settings page (scripts/h5-shell/Settings.jsx, "Settings page"
// in docs/design/page-files-and-settings.md). Not a test itself: the name stays outside the `test-*-browser.cjs` pattern of npm test.
// On a computer (`#h5-settings[data-layout="wide"]`) a group is chosen in the group list at the left; on a phone the list is the first page and a
// group opens its own full-screen page (`#h5-settings-page`), left with its back arrow. Every helper works on a Page or a Frame.
const { settled } = require('./browser-test-wait.cjs');

const wideLayout = target => target.evaluate(() => Boolean(document.querySelector('#h5-settings[data-layout="wide"]')));
const groupShown = (target, id) => target.evaluate(group => {
  const node = document.getElementById(`h5-set-${group}`);
  if (!node || node.hidden) return false;
  const page = document.getElementById('h5-settings-page');
  return !page || !page.contains(node) || !page.classList.contains('MuiModal-hidden');
}, id);
const pageOf = target => (typeof target.page === 'function' ? target.page() : target);

// The groups of the Shared tab (settings-tabs.mjs SHARED_GROUPS); the other groups are drawn in a device tab.
const SHARED_GROUPS = ['main-engine', 'tencent-cloud', 'alibaba-cloud', 'deepseek', 'glm', 'translation', 'security', 'claude', 'plugins', 'usage-data'];

// Shows group `id` ('info', 'connection', 'translation', 'plugins', ...) and waits until it is drawn and nothing moves any more. When the page has tabs and the group
// belongs to the other one, the tab is chosen first (Shared for a shared group, this device for a device group); `tab` names another tab to use.
async function openGroup(target, id, tab = null) {
  await target.locator('#h5-settings').waitFor({ state: 'visible' });
  await target.locator(`#h5-settings-group-${id}`).waitFor({ state: 'visible', timeout: 1500 }).catch(() => {}); // the phone's list is under an open page
  if (await groupShown(target, id)) return;
  if (!(await wideLayout(target))) await backToList(target);
  if (!(await target.locator(`#h5-settings-group-${id}`).count())) {
    const wanted = tab || (SHARED_GROUPS.includes(id) ? 'shared' : 'local');
    const button = target.locator(`#h5-settings-tab-${wanted}`);
    if (await button.count()) {
      await button.scrollIntoViewIfNeeded();
      await button.click();
      await target.waitForFunction(value => document.getElementById(`h5-settings-tab-${value}`).getAttribute('aria-selected') === 'true', wanted);
      await settled(pageOf(target));
    }
  }
  await target.locator(`#h5-settings-group-${id}`).click();
  await target.waitForFunction(group => {
    const node = document.getElementById(`h5-set-${group}`);
    if (!node || node.hidden) return false;
    const page = document.getElementById('h5-settings-page');
    return !page || !page.contains(node) || !page.classList.contains('MuiModal-hidden');
  }, id);
  await settled(pageOf(target));
}

// On a phone: back from a group's page to the group list (nothing to do when the list is shown, or on a computer).
async function backToList(target) {
  if (await wideLayout(target)) return;
  const open = await target.evaluate(() => { const page = document.getElementById('h5-settings-page'); return Boolean(page && !page.classList.contains('MuiModal-hidden')); });
  if (!open) return;
  await target.locator('#h5-settings-back').click();
  await target.waitForFunction(() => { const page = document.getElementById('h5-settings-page'); return !page || page.classList.contains('MuiModal-hidden'); });
  await settled(pageOf(target));
}

// The groups in the group list, in order (their ids), and their titles: a group with nothing in the chosen device tab is not listed.
const listedGroups = target => target.locator('#h5-settings-groups .h5-settings-group-item').evaluateAll(nodes => nodes.map(node => node.dataset.group));
const listedTitles = target => target.locator('#h5-settings-groups .h5-settings-group-item .MuiListItemText-primary').allTextContents();

// Runs one action of a device row's "more" menu (Engines.jsx): `engine` is 'local' or a remote engine's id, `action` the class of the menu item
// ('h5-engine-rename', 'h5-engine-check', 'h5-engine-update', 'h5-engine-edit', 'h5-engine-remove').
async function engineAction(target, engine, action) {
  await target.locator(`.h5-engine-row[data-engine="${engine}"] .h5-engine-more`).click();
  const item = target.locator(`#h5-engine-menu-${engine} .${action}`);
  await item.waitFor({ state: 'visible' });
  await settled(pageOf(target));
  await item.click();
  await target.locator(`#h5-engine-menu-${engine} .${action}`).waitFor({ state: 'detached' }).catch(() => {});
}
// The actions a device row's menu offers (the classes of its items), closing the menu again.
async function engineActions(target, engine) {
  await target.locator(`.h5-engine-row[data-engine="${engine}"] .h5-engine-more`).click();
  await target.locator(`#h5-engine-menu-${engine} [role="menuitem"]`).first().waitFor({ state: 'visible' });
  const names = await target.locator(`#h5-engine-menu-${engine} [role="menuitem"]`).evaluateAll(nodes => nodes.map(node => [...node.classList].find(name => name.startsWith('h5-engine-'))));
  await pageOf(target).keyboard.press('Escape');
  await target.locator(`#h5-engine-menu-${engine} [role="menuitem"]`).first().waitFor({ state: 'detached' }).catch(() => {});
  return names;
}

// Opens the page of a plugin of the Plugin market (PluginMarketGroup.jsx, PluginPage.jsx; "The Plugin market" in docs/design/plugin-market.md): `id` is
// the id of its row ('feature:browser', 'feature:attention', 'feature:learn', 'telegram', 'claude', 'widget', a market plugin's name). The row is taken from
// the Installed tab, or from the Market tab for a plugin that is not installed; the page is drawn over the Settings page. Returns the page's locator.
const pluginPage = (target, id) => target.locator(`.h5-plugin-page[data-page="${id}"]`).last();
async function openPluginPage(target, id) {
  if (await pluginPage(target, id).isVisible().catch(() => false)) return pluginPage(target, id); // already open
  await openGroup(target, 'plugins');
  const installed = target.locator(`#h5-plugins-installed .h5-catalog-row[data-id="${id}"] .h5-catalog-open`);
  await target.locator('#h5-plugins-installed, #h5-plugins-panel-installed .h5-setting-hint').first().waitFor({ state: 'visible' });
  await installed.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (!(await installed.count())) {
    await target.locator('#h5-plugins-tab-market').click();
    await target.locator(`#h5-market-list .h5-catalog-row[data-id="${id}"] .h5-catalog-open`).click();
  } else {
    await installed.scrollIntoViewIfNeeded();
    await installed.click();
  }
  const page = pluginPage(target, id);
  await page.waitFor({ state: 'visible' });
  await settled(pageOf(target));
  return page;
}
// Back from the page on top (to the page under it, or to the Plugin market).
async function closePluginPage(target) {
  const count = await target.locator('.h5-plugin-page').count();
  if (!count) return;
  await target.locator('.h5-plugin-page').last().locator('.h5-plugin-page-back').click();
  await target.waitForFunction(before => document.querySelectorAll('.h5-plugin-page').length < before, count);
  await settled(pageOf(target));
}

module.exports = { openGroup, backToList, groupShown, listedGroups, listedTitles, engineAction, engineActions, wideLayout, openPluginPage, closePluginPage, pluginPage };
