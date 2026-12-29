import Button from '@mui/material/Button';
import { t } from './common.jsx';
import { Actions, Hint, Section } from './Form.jsx';
import { inAndroidApp } from './android-apps.mjs';

// The page of the Keyboard app (`app:input`, docs/design/input.md). T-Input is turned on, chosen and set up on the phone, on its own native screen; the Mac input method is
// built and installed by the person. Nothing here is stored on the server.
export function KeyboardAppSettings({ ui }) {
  return (
    <Section id="input">
      <Hint>{t('T-Input types Chinese pinyin and English. On an Android phone it comes with the T-Agent app: turn it on and download its dictionary in the app.')}</Hint>
      <Hint>{t('On a Mac, build it in the T-Agent folder with npm run build:mac-input and install it as apps/input-macos/README.md says.')}</Hint>
      {inAndroidApp() ? (
        <Actions>
          <Button id="h5-input-open" variant="contained" onClick={() => ui.actions.openNativeApp('input')}>{t('Keyboard on this phone')}</Button>
        </Actions>
      ) : null}
    </Section>
  );
}
