// The Listen chunk: the recent-words radio of the Learn page (LearnListen.jsx with learn-listen.mjs and learn-listen-api.mjs), loaded by Learn.jsx
// when the Listen card is first tapped. Never in the first screen nor in the Learn chunk itself.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { ListenPlayer } from './LearnListen.jsx';
