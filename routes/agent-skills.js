// The agent skills installer (services/agent-skills.js), for the browser's settings: the normal login and same-origin writes, like every setting.
// Mounted in server.js at /api/agent-skills. See "Agent skills" in docs/design/attention-cli-and-listener.md.
//   GET  /                        -> { skills: [{ name, description, claude: { installed, path, current, conflict }, cli }], user }
//   POST /:name/install           -> { ok, name, results: { claude: { action, path, conflict? } }, status }   (status = the GET answer)
//   GET  /wanted                  -> { configured, skills: { <name>: true|false }, last: { <name>: { at, action, code?, message?, conflict? } }, applied_at }
//   PUT  /wanted { skills: { <name>: true|false } } -> the same answer, after the choice is stored and applied to this machine ("Skills on every device"
//                                    in docs/design/agent-skills-everywhere.md; the choice is shared by the settings sync, group agent-skills-wanted)
//   GET / also carries `wanted` (the GET /wanted answer) and, per skill, `wanted` (true | false | null) and `last`, for the status of this device.
// An unknown skill name is 404 AGENT_SKILL_UNKNOWN (install) or 400 AGENT_SKILLS_WANTED_INVALID (PUT /wanted).
const express = require('express');
const { AgentSkillError } = require('../services/agent-skills');

const defaultService = () => require('../services/agent-skills').getAgentSkills();
const defaultWanted = () => require('../services/agent-skills-wanted').getAgentSkillsWanted();

function sendError(res, error) {
  if (error && error.code === 'AGENT_SKILLS_WANTED_INVALID') return res.status(400).json({ error: error.code, message: error.message });
  if (error instanceof AgentSkillError) return res.status(error.statusCode).json({ error: error.code, message: error.message });
  console.error('[agent-skills]', error && error.message);
  return res.status(500).json({ error: 'AGENT_SKILL_FAILED', message: (error && error.message) || 'The skill could not be written' });
}
const handle = handler => async (req, res) => {
  try { res.json(await handler(req)); } catch (error) { sendError(res, error); }
};

// The list with the shared choice and what the latest apply did, per skill.
function withWanted(list, getWanted) {
  let view;
  try { view = getWanted().view(); } catch (error) { console.warn('[agent-skills] the shared choice could not be read:', error && error.message); return list; }
  return { ...list, wanted: view, skills: list.skills.map(skill => ({ ...skill, wanted: typeof view.skills[skill.name] === 'boolean' ? view.skills[skill.name] : null, last: view.last[skill.name] || null })) };
}

function createAgentSkillsRouter({ getService = defaultService, getWanted = defaultWanted, requireAuth = require('../middleware/auth'), clientOrigin = require('../middleware/client-origin') } = {}) {
  const router = express.Router();
  router.use(clientOrigin, requireAuth);
  router.get('/wanted', handle(() => getWanted().view()));
  router.put('/wanted', handle(req => getWanted().save(req.body && req.body.skills)));
  router.get('/', handle(() => withWanted(getService().list(), getWanted)));
  router.post('/:name/install', handle(req => getService().install(req.params.name)));
  return router;
}

module.exports = { createAgentSkillsRouter };
