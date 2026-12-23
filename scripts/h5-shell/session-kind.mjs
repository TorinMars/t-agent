// The kind a session row is drawn as: `claude-chat` for a Claude session in the chat view (`ui: 'chat'`), else its agent (null for a plain terminal).
export const kindOfSession = row => (row && row.ui === 'chat' ? 'claude-chat' : (row && row.agent) || null);
// The words of a session's kind: a Claude session is one kind with two views ("One kind, two views" in docs/design/claude-chat-page.md).
const NAMES = { claude: 'Claude · Terminal', 'claude-chat': 'Claude · Chat', notebook: 'Shell notebook' };
export const kindName = row => NAMES[kindOfSession(row)] || null;
