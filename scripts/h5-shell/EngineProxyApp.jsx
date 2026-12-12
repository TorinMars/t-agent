import { AppSheet } from './AppSheet.jsx';
import { EngineProxySection } from './EngineProxy.jsx';
import { isApp } from './store.mjs';

// The Engine proxy app ("Engine proxy" in docs/design/apps-and-navigation.md): the switch of the proxy of this engine in the frame of the apps without a view of their own (AppSheet.jsx).
export function EngineProxyPage({ state, ui }) {
  const open = isApp(state, 'engine-proxy');
  return (
    <AppSheet id="engine-proxy" open={open} wide={Boolean(state.wide)} ui={ui} onClose={() => ui.actions.closeEngineProxy()}>
      <EngineProxySection ui={ui} active={open} />
    </AppSheet>
  );
}
