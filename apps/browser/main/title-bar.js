'use strict';
// The title bar of the browser's main windows ("Title bar" in docs/design/browser-app-shell.md). On macOS there is none: the traffic lights
// sit at the left end of the tab strip, which the UI page draws. Other platforms keep their normal frame.

const STRIP_HEIGHT = 40; // ui/App.jsx
const BUTTON_HEIGHT = 14; // one traffic light

// What openWindow adds to the options of its BrowserWindow.
function titleBarOptions(platform) {
  if (platform !== 'darwin') return {};
  return { titleBarStyle: 'hidden', trafficLightPosition: { x: 13, y: (STRIP_HEIGHT - BUTTON_HEIGHT) / 2 } };
}

// Whether the window buttons lie over the tab strip, so the strip has to leave room for them. In full screen macOS hides them.
const windowButtonsInStrip = (platform, fullScreen) => platform === 'darwin' && !fullScreen;

module.exports = { titleBarOptions, windowButtonsInStrip };
