// Writes src/main/res/drawable/browser_ic_*.xml from the page's icons (scripts/h5-shell/Icons.jsx, the Ant Design library), so the browser draws the same
// ones. Run it from the repository root after an icon changes: node apps/android/browser/icons.js
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..', '..');
const source = fs.readFileSync(path.join(root, 'scripts/h5-shell/Icons.jsx'), 'utf8');
const out = path.join(__dirname, 'src/main/res/drawable');

// name of the drawable -> [icon name in Icons.jsx, extra: 'vertical' turns it by 90 degrees, 'mirror' flips it]
const ICONS = {
  ic_back: ['chevronLeft'], ic_forward: ['chevronLeft', 'mirror'], ic_lock: ['lock'], ic_search: ['search'], ic_reload: ['reload'], ic_close: ['close'],
  ic_more: ['taskMore', 'vertical'], ic_star: ['star'], ic_star_filled: ['starFilled'], ic_history: ['clockCircle'], ic_add: ['add'], ic_download: ['download'],
  ic_settings: ['setting'], ic_desktop: ['desktop'], ic_folder: ['folder'], ic_edit: ['edit'], ic_delete: ['delete'], ic_globe: ['globe'], ic_shield: ['shield'],
  ic_up: ['chevronUp'], ic_down: ['chevronDown'],
};
// Self-drawn icons are lines on a 24 grid; the library's are filled shapes on a 1024 grid.
const mask = 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z M12 9.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z';

// Android's path reader needs every number apart, also the two flags of an arc ("0 10120 0" in the library's paths).
function spaced(d) {
  const tokens = [];
  const number = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/y;
  let command = '';
  let index = 0;
  for (let at = 0; at < d.length;) {
    const char = d[at];
    if (/[a-zA-Z]/.test(char)) { command = char; index = 0; tokens.push(char); at++; continue; }
    if (/[\s,]/.test(char)) { at++; continue; }
    if (/a/i.test(command) && (index % 7 === 3 || index % 7 === 4)) { tokens.push(char); index++; at++; continue; }
    number.lastIndex = at;
    const match = number.exec(d);
    if (!match) throw new Error(`cannot read ${d.slice(at, at + 20)}`);
    tokens.push(match[0]); index++; at = number.lastIndex;
  }
  return tokens.join(' ');
}

const vector = (name, size, paths) => fs.writeFileSync(path.join(out, `browser_${name}.xml`), `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by apps/android/browser/icons.js -->
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="${size}" android:viewportHeight="${size}">
${paths}
</vector>
`);

const fill = d => `    <path android:fillColor="#FFFFFFFF" android:pathData="${spaced(d)}" />`;
const line = d => `    <path android:strokeColor="#FFFFFFFF" android:strokeWidth="1.5" android:strokeLineCap="round" android:strokeLineJoin="round" android:pathData="${spaced(d)}" />`;

for (const [drawable, [name, turn]] of Object.entries(ICONS)) {
  const match = new RegExp(`(?:^\\s*|DRAWN\\.)${name}(?::| =) '([^']+)'`, 'm').exec(source);
  if (!match) throw new Error(`no icon ${name}`);
  const drawn = source.indexOf(match[0]) > source.indexOf('export const DRAWN');
  const size = drawn ? 24 : 1024;
  let body = drawn ? (name === 'starFilled' ? fill(match[1]) : line(match[1])) : fill(match[1]);
  if (turn) body = `    <group android:pivotX="${size / 2}" android:pivotY="${size / 2}" ${turn === 'mirror' ? 'android:scaleX="-1"' : 'android:rotation="90"'}>\n${body}\n    </group>`;
  vector(drawable, size, body);
}
vector('ic_private', 24, line(mask));
