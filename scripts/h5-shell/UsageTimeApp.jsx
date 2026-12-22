import { AppSheet } from './AppSheet.jsx';
import { PANEL_CHART_WIDTH } from './TopLayer.jsx';
import { UsageTime } from './UsageTime.jsx';
import { isApp } from './store.mjs';

// The Usage time app ("Built in step 9" in docs/design/apps-built-steps-6-11.md): the Time view of UsageTime.jsx (ranges, device, tiles, each day, tasks) full size over the page. The
// "Record time" switch, the clearing and the export are in Settings › Advanced › Usage recording, and recording goes on when the app is off.
export function UsageTimePage({ state, ui }) {
  const open = isApp(state, 'usage-time');
  return (
    <AppSheet id="usage-time" width={PANEL_CHART_WIDTH} open={open} wide={Boolean(state.wide)} ui={ui} onClose={() => ui.actions.closeUsageTime()}>
      <UsageTime ui={ui} opened={open} shown only="view" />
    </AppSheet>
  );
}
