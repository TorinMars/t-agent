// The icons of the Prototypes page (screen-prototypes.jsx). Importing this module adds them to the PATHS and DRAWN of Icons.jsx, so `<Icon name>` draws them like
// any other; they are kept out of Icons.jsx because only this chunk draws them (the first screen's size is capped, test/page-bundles.test.js).
// Library icons ('Ant Design Official Icon Library', iconfont.cn collection 9402, outlined, 1024 grid): `comment` is the speech bubble with three dots of the Learn page
// (message, iconfont.cn icon 4765866, the path of `learnAsk`): Comment mode and the comment panel; `overview` is the Prototypes destination's grid (appstore): the
// overview of all screens. Self-drawn (24 grid, stroke 1.5, no fill, like the other drawn icons; "UI icons" in docs/design/page-ui-icons.md): the device marks and
// Rotate, whose paths of the library (mobile, tablet, rotate-right) could not be fetched while this was built; swap them in when they are added to Icons.jsx.
import { DRAWN, PATHS } from './Icons.jsx';

PATHS.comment = 'M512 512m-48 0a48 48 0 1 0 96 0 48 48 0 1 0-96 0ZM712 512m-48 0a48 48 0 1 0 96 0 48 48 0 1 0-96 0ZM312 512m-48 0a48 48 0 1 0 96 0 48 48 0 1 0-96 0ZM925.2 338.4c-22.6-53.7-55-101.9-96.3-143.3-41.3-41.3-89.5-73.8-143.3-96.3C630.6 75.7 572.2 64 512 64h-2c-60.6 0.3-119.3 12.3-174.5 35.9-53.3 22.8-101.1 55.2-142 96.5-40.9 41.3-73 89.3-95.2 142.8-23 55.4-34.6 114.3-34.3 174.9 0.3 69.4 16.9 138.3 48 199.9v152c0 25.4 20.6 46 46 46h152.1c61.6 31.1 130.5 47.7 199.9 48h2.1c59.9 0 118-11.6 172.7-34.3 53.5-22.3 101.6-54.3 142.8-95.2 41.3-40.9 73.8-88.7 96.5-142 23.6-55.2 35.6-113.9 35.9-174.5 0.3-60.9-11.5-120-34.8-175.6z m-151.1 438C704 845.8 611 884 512 884h-1.7c-60.3-0.3-120.2-15.3-173.1-43.5l-8.4-4.5H188V695.2l-4.5-8.4C155.3 633.9 140.3 574 140 513.7c-0.4-99.7 37.7-193.3 107.6-263.8 69.8-70.5 163.1-109.5 262.8-109.9h1.7c50 0 98.5 9.7 144.2 28.9 44.6 18.7 84.6 45.6 119 80 34.3 34.3 61.3 74.4 80 119 19.4 46.2 29.1 95.2 28.9 145.8-0.6 99.6-39.7 192.9-110.1 262.7z';
PATHS.overview = PATHS.prototypes;
Object.assign(DRAWN, {
  // A phone: a rounded body with a home bar. A tablet: the same, wider. (The desktop is the monitor `desktop` of Icons.jsx.)
  devicePhone: 'M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3z M10.5 18h3',
  deviceTablet: 'M6.5 3h11A1.5 1.5 0 0 1 19 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3z M10.5 18h3',
  // Rotate: an arrow going round a circle.
  // Select the parent: a box in a box, the outer one marked by the arrow that goes up and left to it.
  selectParent: 'M4 9V4h5 M4 4l6 6 M10 10h9.5v9.5H10z',
  rotate: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4v4.5H15',
  // The layers panel (PrototypeLayers.jsx). The button that shows it: two stacked sheets. Show and hide: an eye, and an eye with a slash; an open padlock
  // (the closed one is `lock`). The kinds of a row, at 16px: a box, a T, a button, a field with its cursor, a diamond for anything else (a picture is `image`).
  layers: 'M12 3.5l9 4.75-9 4.75-9-4.75z M3.5 12.5L12 17l8.5-4.5 M3.5 16.5L12 21l8.5-4.5',
  eye: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z M14.75 12a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0z',
  eyeOff: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z M4 4l16 16',
  unlock: 'M6.5 10.5h11a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1z M8.5 10.5V8a3.5 3.5 0 0 1 6.8-1.2 M12 14v2.5',
  kindContainer: 'M5 4.5h14a.5.5 0 0 1 .5.5v14a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V5a.5.5 0 0 1 .5-.5z',
  kindText: 'M5 7V5h14v2 M12 5v14 M9 19h6',
  kindAction: 'M7 7.5h10a4.5 4.5 0 0 1 0 9H7a4.5 4.5 0 0 1 0-9z M9 12h6',
  kindField: 'M3.5 7h17v10h-17z M7.5 10v4',
  kindOther: 'M12 4l8 8-8 8-8-8z',
});
