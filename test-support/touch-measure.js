// The 44px fingertip check of the page's touch targets (scripts/test-h5-touch-targets-browser.cjs; the Claude chat's screens in
// scripts/test-h5-claude-chat-browser.cjs). `measure` runs in the page (`page.evaluate(measure, 44)`).
// In the page: every visible control that is not covered (by a backdrop, a sheet) and the points of its 44px circle that land on something else.
function measure(min) {
  const SEL = 'button, a[href], input:not([type=hidden]):not([type=file]), textarea, select, [role=button], [role=menuitem], [role=checkbox], [role=switch], [role=tab], label.MuiButtonBase-root';
  const seen = new Set();
  const out = [];
  for (const el of document.querySelectorAll(SEL)) {
    if (el.closest('.xterm, [inert], [aria-hidden="true"], [hidden]')) continue; // the terminal's own input; whatever sits behind a modal
    // A switch row of Settings (Form.jsx SwitchRow) is one <label>: a tap anywhere on the row toggles its switch, so the row is the control.
    const control = el.closest('.h5-switch-row') || el.closest('.MuiInputBase-root, .MuiButtonBase-root, .MuiFormControlLabel-root') || el;
    if (seen.has(control)) continue;
    seen.add(control);
    const style = getComputedStyle(control);
    const box = control.getBoundingClientRect();
    if (style.visibility === 'hidden' || box.width === 0 || box.height === 0) continue;
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
    const owns = node => Boolean(node) && (node === control || control.contains(node));
    if (!owns(document.elementFromPoint(cx, cy))) continue; // covered, or scrolled out of a scrolling row
    // A link inside a sentence is exempt (WCAG 2.5.8 "inline"); a link that is a button (MUI Button with href) is not.
    if (control.tagName === 'A' && !control.classList.contains('MuiButtonBase-root')) { out.push({ name: control.textContent.trim().slice(0, 40), inline: true }); continue; }
    // The visible part of a scrolling row: points outside it are not tested (that part is scrolled away; the row's own box is checked).
    let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let node = control.parentElement; node; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (/(auto|scroll|hidden)/.test(cs.overflowX + cs.overflowY)) {
        const r = node.getBoundingClientRect();
        clip = { left: Math.max(clip.left, r.left), top: Math.max(clip.top, r.top), right: Math.min(clip.right, r.right), bottom: Math.min(clip.bottom, r.bottom) };
      }
    }
    // A fingertip is round: the centre, four points on a 44px circle and four on its diagonals. 1.5px is kept free for the browser's rounding of points.
    const r = min / 2 - 1.5;
    const d = r * Math.SQRT1_2;
    // The rule for icon buttons side by side (SIDE_BY_SIDE in theme.mjs; the owner's decision, 2026-12-27): 32px wide is enough beside another one that
    // touches it. Plan usage (bars and a number) and Links (icon and count) of the header are icon buttons in all but their class. So are, as neighbours,
    // the text buttons of the row under a chat's last answer ("Reading help", "Whole translation"), between which Copy and Retry stand.
    const icon = node => Boolean(node) && node.matches('.MuiIconButton-root, #h5-usage, #h5-header-links, .h5-chat-foot > .MuiButton-root');
    const touches = step => {
      let node = control[step];
      while (node && !node.getBoundingClientRect().width) node = node[step];
      const other = icon(node) && node.getBoundingClientRect();
      return Boolean(other) && Math.min(Math.abs(other.left - box.right), Math.abs(box.left - other.right)) < 0.5;
    };
    const beside = icon(control) && box.width >= 31.5 && box.height >= min - 0.5 && (touches('previousElementSibling') || touches('nextElementSibling'));
    const across = beside ? Math.min(1, (32 / 2 - 1.5) / r) : 1;
    const misses = [];
    for (const [dx, dy] of [[0, 0], [-r, 0], [r, 0], [0, -r], [0, r], [-d, -d], [d, -d], [-d, d], [d, d]]) {
      {
        const x = cx + dx * across;
        const y = cy + dy;
        if (x < clip.left || x > clip.right || y < clip.top || y > clip.bottom) continue;
        const hit = document.elementFromPoint(x, y);
        if (!owns(hit)) misses.push(`(${Math.round(dx)},${Math.round(dy)})->${hit ? (hit.id || hit.getAttribute('aria-label') || hit.className.toString().split(' ')[0] || hit.tagName) : 'nothing'}`);
      }
    }
    const name = control.getAttribute('aria-label') || control.querySelector('[aria-label]')?.getAttribute('aria-label') || control.id || control.textContent.trim().slice(0, 40) || control.className.toString().split(' ')[0];
    out.push({ name, w: Math.round(box.width * 10) / 10, h: Math.round(box.height * 10) / 10, misses, clipped: clip.left > box.left + 0.5 || clip.right < box.right - 0.5 });
  }
  return out;
}

module.exports = { measure };
