// The kind of a page of the Settings home that has no Shared / device tab row ("The Settings home" in docs/design/apps-and-navigation.md, settings-groups.mjs `kind`):
// 'shared' for a page of the settings every linked device shares (and for the pages of apps, T-Attention and the plugins, which open from the home), 'device' for a page of this
// device's or this browser's own. Inside such a page `useSettingsTab` and `useDeviceTarget` (DeviceTarget.jsx) answer as for that kind whatever tab the person chose in
// another page: the parts are drawn (a shared part locks while the main engine cannot be reached), and a per-device part reads and writes this device. A page with the tab row
// provides nothing (null): it follows the chosen tab.
import { createContext } from 'react';

export const PageScope = createContext(null);
// The id of the page opened from Settings that a part is drawn in (PanelPage.jsx), or null in a group: an unsaved card is asked about when its page goes (unsaved-cards.mjs).
export const PageId = createContext(null);
