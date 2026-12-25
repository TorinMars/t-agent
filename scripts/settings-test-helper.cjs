// The one way the headless browser scripts (scripts/test-*-browser.cjs) move around the Settings page (scripts/h5-shell/Settings.jsx, "Settings page"
// in docs/design/page-files-and-settings.md). Not a test itself: the name stays outside the `test-*-browser.cjs` pattern of npm test.
// On a computer (`#h5-settings[data-layout="wide"]`) a group is chosen in the group list at the left; on a phone the list is the first page and a
// group opens its own page (`#h5-settings-page`, a sub-page that slides in inside the layer: `data-open` while it is open), left with its back arrow. Every helper works on a Page or a Frame.
const { settled } = require('./browser-test-wait.cjs');

// The ids of the groups before the four sections (the tests still say 'info', 'tencent-cloud', ...): each opens the page of the home that holds it now
// (settings-groups.mjs). A group with the Shared / device tab row (Engines, Account and security, Connection details) opens on the tab
// the page chooses; `tab` names another one.
const GROUP_OF = {
  'main-engine': 'engines', info: 'engines', connection: 'engines', 'tencent-cloud': 'keys-storage', 'alibaba-cloud': 'keys-storage', deepseek: 'keys-storage', glm: 'keys-storage',
  security: 'account-security', account: 'account-security', claude: 'new-sessions', 'usage-data': 'usage-recording', apps: 'phone-mac-apps', keyboard: 'sound-vibration',
};

// The kind of tab an old id stood for: its group was drawn in the Shared tab or in a device's tab only. A page of the home that has the tab row opens on the tab the
// page chooses; an old id then moves to a tab of its kind when another kind is chosen (a device tab stays as it is).
const LEGACY_KIND = { 'main-engine': 'shared', security: 'shared', info: 'device', connection: 'device', account: 'device' };

const wideLayout = target => target.evaluate(() => Boolean(document.querySelector('#h5-settings[data-layout="wide"]')));
const groupShown = (target, id) => target.evaluate(group => {
  const node = document.getElementById(`h5-set-${group}`);
  if (!node || node.hidden || document.querySelector('.h5-plugin-page')) return false; // a page opened from Settings stands in its place (or over it)
  const page = document.getElementById('h5-settings-page');
  return !page || !page.contains(node) || page.hasAttribute('data-open');
}, GROUP_OF[id] || id);
const pageOf = target => (typeof target.page === 'function' ? target.page() : target);

// Shows group `id` ('engines', 'translation', 'plugins', ... or an id of before the four sections) and waits until it is drawn and nothing moves any more.
async function openGroup(target, id, tab = null) {
  const group = GROUP_OF[id] || id;
  await target.locator('#h5-settings').waitFor({ state: 'visible' });
  await target.locator(`#h5-settings-group-${group}`).waitFor({ state: 'visible', timeout: 1500 }).catch(() => {}); // the phone's list is under an open page
  if (!(await groupShown(target, group))) {
    if (!(await wideLayout(target))) await backToList(target);
    await target.locator(`#h5-settings-group-${group}`).scrollIntoViewIfNeeded();
    await target.locator(`#h5-settings-group-${group}`).click();
    await target.waitForFunction(value => {
      const node = document.getElementById(`h5-set-${value}`);
      if (!node || node.hidden) return false;
      const page = document.getElementById('h5-settings-page');
      return !page || !page.contains(node) || page.hasAttribute('data-open');
    }, group);
    await settled(pageOf(target));
  }
  if (!tab && LEGACY_KIND[id]) {
    const chosen = await chosenDeviceTab(target);
    if (chosen && (LEGACY_KIND[id] === 'shared') !== (chosen === 'shared')) tab = LEGACY_KIND[id] === 'shared' ? 'shared' : 'local';
  }
  if (tab && (await target.locator(`#h5-set-${group} #h5-settings-tabs-row`).count())) await chooseDeviceTab(target, tab);
}

// A row of "Keys and storage" or "Translation and voice input" that opens its form (`cos`, `oss`, `deepseek`, `glm`, `translate`, `voice`): opened, unless it is open already. `force`: a phone's test may
// have the row under a sticky bar.
async function openRow(target, sec) {
  const line = target.locator(`#h5-sec-${sec} .h5-row-line`).first(); // the part "voice" has a second row (the microphone) under its form row
  await line.waitFor({ state: 'visible' });
  if ((await line.getAttribute('aria-expanded')) !== 'true') await line.click();
  await target.locator(`#h5-sec-${sec} .h5-row-form`).first().waitFor({ state: 'visible' });
}

// On a phone: back from a group's page to the group list (nothing to do when the list is shown, or on a computer).
async function backToList(target) {
  if (await wideLayout(target)) return;
  while (await target.locator('.h5-plugin-page').count()) await closePluginPage(target); // the pages opened from the list or from a group, one step each
  const open = await target.evaluate(() => { const page = document.getElementById('h5-settings-page'); return Boolean(page && page.hasAttribute('data-open')); });
  if (!open) return;
  await target.locator('#h5-settings-back').click();
  await target.waitForFunction(() => { const page = document.getElementById('h5-settings-page'); return !page || !page.hasAttribute('data-open'); });
  await settled(pageOf(target));
}

// The device switch of a page with per-device parts (SettingsTabs.jsx): the row of tabs on a computer, the select "Settings of" on a phone. The chosen
// entry is `data-tab` of the row in both.
const chosenDeviceTab = target => target.evaluate(() => { const row = document.getElementById('h5-settings-tabs-row'); return row ? row.dataset.tab : null; });
const isSelect = target => target.evaluate(() => Boolean(document.getElementById('h5-settings-device')));
// Chooses the entry `value` and waits for nothing more: a question about unsaved edits may come first. `press` clicks or taps a tab.
async function pressDeviceTab(target, value, press = locator => locator.click()) {
  if (await isSelect(target)) {
    await target.locator('#h5-settings-device').selectOption(String(value));
    return;
  }
  const tab = target.locator(`#h5-settings-tab-${value}`);
  await tab.scrollIntoViewIfNeeded();
  await press(tab);
}
async function chooseDeviceTab(target, value, press) {
  if ((await chosenDeviceTab(target)) !== String(value)) await pressDeviceTab(target, value, press);
  await target.waitForFunction(wanted => document.getElementById('h5-settings-tabs-row').dataset.tab === wanted, String(value));
  await settled(pageOf(target));
}
// The entries: [tab, words, disabled].
async function deviceTabs(target) {
  return (await isSelect(target) ? target.locator('#h5-settings-device option') : target.locator('#h5-settings-tabs [role="tab"]'))
    .evaluateAll(nodes => nodes.map(node => [node.dataset.tab, (node.tagName === 'OPTION' ? node.textContent : node.innerText).replace(/\s+/g, ' ').trim(), node.disabled || node.getAttribute('aria-disabled') === 'true']));
}

// The groups in the home's list, in order (their ids), and their titles (the rows of the apps and the pages are not groups).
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

// Opens the page of a plugin of the Plugin market (PluginMarketGroup.jsx, PluginPage.jsx; "Apps and plugins" in docs/design/plugin-market.md): `id` is
// the id of its row ('telegram', 'claude', 'widget', a market plugin's name) or of an app ('feature:browser', 'feature:learn': the page `app:<id>`) or T-Attention ('feature:attention'). The row is taken from
// the Installed tab, or from the Available tab for a plugin that is not installed; the page is drawn over the Settings page. Returns the page's locator.
const pluginPage = (target, id) => target.locator(`.h5-plugin-page[data-page="${id}"]`).last();
async function openPluginPage(target, id) {
  // The features of the market are apps now (the page `app:<id>`, AppPage.jsx) or T-Attention's page: opened as the home's rows do, through openSettings.
  if (id.startsWith('feature:')) {
    const page = id === 'feature:attention' ? 'feature:attention' : `app:${id.slice('feature:'.length)}`;
    if (!(await pluginPage(target, page).isVisible().catch(() => false))) {
      await pageOf(target).evaluate(wanted => (typeof window.H5UI.actions.openSettings === 'function' ? window.H5UI.actions.openSettings(wanted) : window.H5UI.set({ settingsOpen: true, settingsTarget: { id: wanted, seq: Date.now() } })), id === 'feature:attention' ? 'attention' : page); // h5.js registers the action; a test page without it sets the target itself
      await pluginPage(target, page).waitFor({ state: 'visible' });
      await settled(pageOf(target));
    }
    return pluginPage(target, page);
  }
  if (await pluginPage(target, id).isVisible().catch(() => false)) return pluginPage(target, id); // already open
  await openGroup(target, 'plugins');
  await target.locator('#h5-plugins-tab-installed').click();
  const installed = target.locator(`#h5-plugins-installed .h5-catalog-row[data-type="plugin"][data-id="${id}"] .h5-catalog-open`);
  await target.locator('#h5-plugins-installed').waitFor({ state: 'attached' });
  await installed.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (!(await installed.count())) {
    await target.locator('#h5-plugins-tab-available').click();
    await target.locator(`#h5-market-list .h5-catalog-row[data-type="plugin"][data-id="${id}"] .h5-catalog-open`).click();
  } else {
    await installed.scrollIntoViewIfNeeded();
    await installed.click();
  }
  const page = pluginPage(target, id);
  await page.waitFor({ state: 'visible' });
  await settled(pageOf(target));
  return page;
}
// Away from the page on top: its back line (to the page or the group under it). A computer's page with a row of its own has none: another row is chosen, "Apps and plugins".
async function closePluginPage(target) {
  const count = await target.locator('.h5-plugin-page').count();
  if (!count) return;
  const back = target.locator('.h5-plugin-page').last().locator('.h5-plugin-page-back');
  if (await back.count()) await back.click();
  else await target.locator('#h5-settings-group-plugins').click();
  await target.waitForFunction(before => document.querySelectorAll('.h5-plugin-page').length < before, count);
  await settled(pageOf(target));
}

// The mouse handle's switches (Settings, "Mouse handle"): opened the way the fan's "Handle settings" does, then closed again.
async function openMouseHandle(page) {
  await page.evaluate(() => window.H5UI.actions.openSettings('mouse-handle'));
  await page.locator('#h5-sec-mouse-handle').waitFor({ state: 'visible' });
  await settled(page);
}
async function closeMouseHandle(page) {
  await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
  await page.waitForFunction(() => !document.getElementById('h5-settings') && !document.getElementById('h5-settings-page'));
  await settled(page);
}
// The ids the header's More menu no longer holds.
const GONE_FROM_MORE = ['h5-mouse-ball-program', 'h5-mouse-handle-shown', 'h5-handle-fan-switch', 'h5-handle-fade-switch', 'h5-header-vscode', 'h5-header-workflow'];

module.exports = { openRow, chosenDeviceTab, deviceTabs, pressDeviceTab, chooseDeviceTab, openMouseHandle, closeMouseHandle, GONE_FROM_MORE, openGroup, backToList, groupShown, listedGroups, listedTitles, engineAction, engineActions, wideLayout, openPluginPage, closePluginPage, pluginPage };
