// The Engine proxy chunk (lazy-screens.jsx): the app page of the proxy of this engine (EngineProxyApp.jsx). Never in the first screen.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { EngineProxyPage } from './EngineProxyApp.jsx';
