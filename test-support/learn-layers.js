'use strict';
// For browser tests of Learn on a phone: resolves when a screen over the coach is closed and the page has taken its history entry back.
//
// Back closes the screen at once, but back.mjs takes the screen's history entry off later, with history.go, whose popstate arrives later still. The
// coach is drawn under the screen all along, so "the coach is visible" says nothing. A page.goto or page.reload started before that history.go runs
// is cancelled by it (net::ERR_ABORTED). So wait for: no screen and no dialog left, and the current history entry's depth (`h5Layer`) equal to the
// number of open layers (the modals and sub-pages back.mjs counts). Only for use while a layer stays open (Learn itself).
async function learnScreenClosed(page, options = { timeout: 60000 }) {
  await page.waitForFunction(() => {
    if (document.getElementById('h5-learn-mode') || document.querySelector('body > .MuiDialog-root')) return false;
    const open = document.querySelectorAll('body > .MuiModal-root:not(.MuiModal-hidden)').length + document.querySelectorAll('[data-sub][data-open]').length;
    return (history.state && history.state.h5Layer) === open;
  }, null, options);
}

module.exports = { learnScreenClosed };
