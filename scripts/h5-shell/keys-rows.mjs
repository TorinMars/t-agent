// What the rows of "Keys and storage" say ("Settings rows" in docs/design/settings-rows.md). Pure functions (test/h5-keys-rows.test.js); the words are
// English and translated by the page.
import { cardState, emptyDraft } from './agent-backend.mjs';

const state = (text, tone = 'default') => ({ text, tone });

// A storage service: the dim line (`text` as it is, else `label` to translate) and the state (null: nothing). `complete`: region, bucket, key and
// secret are saved; `used`: the service is the one uploads go to.
export const storageSummary = (saved, complete) => (complete ? { text: `${saved.region} · ${saved.bucket}` } : { label: 'Not set up' });
export const storageState = (complete, used) => (used ? state('Used for uploads', 'success') : complete ? state('Not used') : null);

const SAVED = {
  deepseek: { own: 'Own key saved', translator: 'Key from translation' },
  glm: { own: 'Key saved', plan: 'Coding Plan key saved' },
};
// A model provider (`saved`: its entry of GET /api/agent-backends/settings, null before it is read).
export function backendState(id, saved) {
  if (!saved) return null;
  const { line } = cardState(saved, emptyDraft(saved));
  return SAVED[id][line] ? state(SAVED[id][line], 'success') : state('No key');
}
// What is set up, never a description: GLM its region and host, DeepSeek the Claude models the person set; null when there is nothing to say.
export function backendSummary(id, saved) {
  if (!saved) return null;
  if (id === 'glm') {
    const region = (saved.regions || []).find(item => item.id === saved.region);
    return region ? { label: region.label, text: region.host } : null;
  }
  const { claudeModel, claudeSmall } = emptyDraft(saved);
  const models = [claudeModel, claudeSmall].filter(Boolean);
  return models.length ? { text: models.join(' · ') } : null;
}

// Bailian (`voice`: voiceState of learn-voice.mjs). Nothing is said while the answer is not known; `region` is the name of the chosen one.
const UNKNOWN = ['unsupported', 'home_older', 'offline', 'failed'];
export function voiceRowState(voice) {
  if (voice.hasKey) return state('Key saved', 'success');
  return voice.ready === null || UNKNOWN.includes(voice.reason) ? null : state('No key');
}
export const voiceSummary = (voice, region) => (voice.hasKey && region ? { region, workspace: voice.workspace } : null);
