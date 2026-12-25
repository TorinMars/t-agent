import { useState, useSyncExternalStore } from 'react';
import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Group, Hint } from './Form.jsx';
import { NoteRow, SettingsPart } from './SettingRows.jsx';
import { InTab, OwnPageNote, useDeviceTarget } from './DeviceTarget.jsx';
import { mainState, subscribe as subscribeMain } from './main-engine-store.mjs';
import { OPEN_MAIN, appsNote, phoneAppsMain, phoneAppsShown, selfMainNote } from './phone-apps.mjs';
import { MacAppSection } from './MacApp.jsx';
import { IphoneAppSection } from './IphoneApp.jsx';
import { AndroidAppSection } from './AndroidApp.jsx';

// The Phone and Mac apps group (the group "Apps" before the Settings home with an Apps section of its own; "The Apps group" in docs/design/linked-device-settings.md; the rule in "Phone apps" of "Main engine" in
// docs/design/settings-sync.md): the Mac app (MacApp.jsx, on a macOS server), then the phone apps. The phone apps work only with the main engine, so
// their parts (iPhone app, Android app with its skip rules and VPN cards) are drawn only while this engine serves them (it is the main one, none is
// marked, or the server is older) and the tab is this device's. Otherwise one line says where they are set up: "The phone apps work only with <name>,
// the main engine. Set them up in Settings there." with "Open <name>" when the page knows that engine's address. The phone parts wait for the page's
// view of the main engine (main-engine-store.mjs, read when Settings opens), so a non-main engine never shows them for a moment.
export function AppsGroup({ request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="phone-mac-apps" title="Phone and Mac apps" request={request} onOpen={() => setOpened(count => count + 1)}>
      <InTab part="mac-app"><MacAppSection opened={opened} /></InTab>
      <PhoneApps opened={opened} />
    </Group>
  );
}

function PhoneApps({ opened }) {
  const { remote } = useDeviceTarget();
  const known = useSyncExternalStore(subscribeMain, mainState);
  if (!known.loaded) return null;
  const shown = phoneAppsShown({ view: known.view, remote });
  if (shown === 'parts') {
    return (
      <>
        <InTab part="iphone-app"><IphoneAppSection opened={opened} /></InTab>
        <InTab part="android-app"><AndroidAppSection opened={opened} /></InTab>
      </>
    );
  }
  if (shown === 'own-page') return <SettingsPart sec="phone-apps" title="Phone apps"><NoteRow><OwnPageNote id="h5-phone-apps-own-page" /></NoteRow></SettingsPart>;
  const main = shown === 'main' ? phoneAppsMain(known.view) : known.view.main;
  return (
    <SettingsPart sec="phone-apps" title="Phone apps">
      <NoteRow>
        <Hint id="h5-phone-apps-main">{t(shown === 'main' ? appsNote(main.name) : selfMainNote(main.name))}</Hint>
        {shown === 'main' && main.url ? (
          <Button id="h5-phone-apps-open-main" component="a" href={main.url} target="_blank" rel="noopener noreferrer" sx={{ alignSelf: 'flex-start', ml: -1 }}>{t(OPEN_MAIN(main.name))}</Button>
        ) : null}
      </NoteRow>
    </SettingsPart>
  );
}
