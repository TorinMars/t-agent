// The mouse ball's chunk (lazy-screens.jsx `MouseBallScreen`): the mouse handle over the terminal, which scrolls, and the ball that comes out of it
// (MouseBall.jsx), and the floating window "Keys and tools" that the handle's fan shows (FloatKeys.jsx; also over a chat, where the handle is not drawn).
// The first screen does not carry it; the chunk is loaded when the first terminal is shown, in both input modes.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';

export { MouseBall } from './MouseBall.jsx';
export { FloatKeys } from './FloatKeys.jsx';
