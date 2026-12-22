import { AppSheet } from './AppSheet.jsx';
import { PANEL_CHART_WIDTH } from './TopLayer.jsx';
import { UsageMemories } from './UsageMemories.jsx';
import { isApp } from './store.mjs';

// The Memories app ("Built in step 9" in docs/design/apps-built-steps-6-11.md): the Memories view of UsageMemories.jsx (the search and kinds, the newest digest, the timeline, the weekly
// digest switch, Export and Clear) full size over the page.
export function MemoriesPage({ state, ui }) {
  const open = isApp(state, 'memories');
  return (
    <AppSheet id="memories" width={PANEL_CHART_WIDTH} open={open} wide={Boolean(state.wide)} ui={ui} onClose={() => ui.actions.closeMemories()}>
      <UsageMemories ui={ui} opened={open} shown />
    </AppSheet>
  );
}
