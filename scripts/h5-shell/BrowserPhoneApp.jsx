import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Actions, Hint, Section } from './Form.jsx';
import { inAndroidApp } from './android-apps.mjs';

// T-Agent Browser of the Android app, on the Browser app's page (`app:browser`, "The phone browser joins the app" in docs/design/app-merge.md). It is turned on,
// opened and made the default browser on the phone, on its own native screen. Nothing here is stored on the server.
export function BrowserPhoneSettings({ ui }) {
  return (
    <Section id="browser-phone" title="T-Agent Browser on Android">
      <Hint>{t('The Android app has its own web browser, off until you turn it on in the app. It does not read the sign-in of the T-Agent page, but a serious flaw in the browser engine could reach the app’s data.')}</Hint>
      {inAndroidApp() ? (
        <Actions>
          <Button id="h5-browser-phone-open" variant="contained" onClick={() => ui.actions.openNativeApp('browser')}>{t('Browser on this phone')}</Button>
        </Actions>
      ) : null}
    </Section>
  );
}
