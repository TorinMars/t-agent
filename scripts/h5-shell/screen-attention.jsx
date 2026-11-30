// The T-Attention panel chunk (lazy-screens.jsx).
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { AttentionPanel } from './Attention.jsx';
export { AttentionLater } from './AttentionLater.jsx';
