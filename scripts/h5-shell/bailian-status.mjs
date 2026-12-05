// The status of the Bailian voice, handed from the place that saved a key to every place that shows it: the Learn page (Learn.jsx: its settings and its player) and
// the card Bailian of Settings → Alibaba Cloud (BailianSettings.jsx). `next` is the answer of GET /api/learn/speech/status or of a key save (learn-voice.mjs
// `voiceState` reads it). Pure functions, no React.
const listeners = new Set();
export const onVoiceStatus = listener => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const emitVoiceStatus = next => { for (const listener of listeners) listener(next); };
