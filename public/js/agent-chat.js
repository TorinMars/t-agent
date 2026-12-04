// Chat-style view of a Claude Code conversation (instead of a terminal), used by the page (public/js/h5.js).
// This file is small and loaded with every page; the view itself (React + assistant-ui, source in scripts/agent-chat/) is the bundle
// agent-chat-ui.js (an ES module that takes React and highlight.js from chunks it shares with the page shell), fetched with its style sheet (css/agent-chat.css) when the first chat is mounted. The marks this file draws (icon, chatIcon) are
// styled by the page's own style sheet (css/h5.css), because they also show in lists, before any chat is opened.
//
//   const chat = AgentChat.mount(element, { api, base, conversation, onClose });  (also: onTitle, onOpenChat, notify, draft)
//   chat.setForeground(true | false): the page shows the chat on a screen the person uses (the T-Attention notifiers send nothing for its session)
//   api:  { get(url), post(url, body), patch(url, body), del(url) }, each returning the parsed JSON (the host adds its own auth headers)
//   base: `<tasks base>/<task id>/agent`
// The view loads a snapshot of the conversation, then follows the server-sent events after the snapshot's sequence number. Everything the
// agent or the person wrote is rendered by React as text (markdown goes through react-markdown, which does not pass raw HTML).
const AgentChat = (() => {
  const AGENTS = {
    claude: {
      label: 'Claude',
      denyReason: true, // a denial carries the person's reason to the agent (Claude's canUseTool `message`); an agent whose denial cannot carry one has no reason field on its card
      modes: [['ask', 'Ask before changes'], ['edits', 'Accept edits'], ['plan', 'Plan only'], ['full', 'Full access (no prompts)']],
    },
  };
  // The mark of each agent: Claude's sparkle is a text glyph.
  // OpenCode: self-drawn on the 24 grid after its logo (an outlined block with a filled lower part; stroke 1.5, round joins, the current colour), see
  // "UI icons" in docs/design/page-ui-icons.md. Any other agent gets the plain terminal's `>_`, never another agent's mark.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgOf = (...children) => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'agent-logo');
    svg.setAttribute('aria-hidden', 'true');
    svg.append(...children);
    return svg;
  };
  const shape = (name, attributes) => {
    const node = document.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  function icon(agent) {
    if (agent === 'claude') return document.createTextNode('\u2733');
    if (agent === 'opencode') {
      return svgOf(
        shape('rect', { x: '5', y: '4', width: '14', height: '16', rx: '2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }),
        shape('rect', { x: '8', y: '12', width: '8', height: '5', fill: 'currentColor' }),
      );
    }
    return document.createTextNode('>_');
  }

  // The mark of a chat in a list of terminals and chats: the agent's mark with a small speech bubble, so it differs from a terminal that runs
  // the same agent (which shows the plain mark).
  const BUBBLE = 'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z';
  function chatIcon(agent) {
    const mark = document.createElement('span');
    mark.className = 'agent-chat-mark';
    mark.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'agent-chat-bubble');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', BUBBLE);
    svg.append(path);
    mark.append(icon(agent), svg);
    return mark;
  }

  // The choices for "open a chat": the conversations of the task, then sessions of the agent CLI in the task directory that have no conversation yet.
  async function choices(api, base, agent) {
    const [conversations, sessions] = await Promise.all([
      api.get(`${base}/conversations`).catch(() => []),
      api.get(`${base}/sessions?agent=${encodeURIComponent(agent)}`).catch(() => []),
    ]);
    const mine = (Array.isArray(conversations) ? conversations : []).filter(row => row.agent === agent).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''))); // the latest first (updated_at is 'YYYY-MM-DD HH:MM:SS')
    const taken = new Set(mine.map(row => row.session_id).filter(Boolean));
    return [
      ...mine.map(row => ({ title: row.title, running: row.running, conversation: row })),
      ...(Array.isArray(sessions) ? sessions : []).filter(row => !taken.has(row.id)).map(row => ({ title: row.title, session_id: row.id })),
    ];
  }

  // A choice from `choices()` (or a new chat) as a conversation row, creating it on the server when needed.
  // `title`: the name the person typed for the new chat (empty: a resumed session keeps its own name, a new chat is named by its first message).
  async function open(api, base, agent, choice, title = '') {
    if (choice && choice.conversation) return choice.conversation;
    const name = String(title || '').trim();
    const resumed = choice && choice.session_id ? { session_id: choice.session_id, title: choice.title } : {};
    return api.post(`${base}/conversations`, { agent, ...resumed, ...(name ? { title: name } : {}) });
  }

  // The bundle and its style sheet are asked for by the hash of their own content, which the page carries (window.TAAsset, put there by
  // lib/static-assets.js), so they are cached for a year like the page's other scripts. Without it (a page that was not served that way, as in most
  // browser tests) the plain address is used, which is revalidated each time.
  const assetUrl = path => (typeof window.TAAsset === 'function' ? window.TAAsset(path) : path);
  const BUNDLE_PATH = '/js/agent-chat-ui.js';
  const STYLE_PATH = '/css/agent-chat.css';
  const FAILED = 'The chat view could not be loaded';
  function loadNode(node, place) {
    return new Promise((resolve, reject) => {
      node.onload = resolve;
      node.onerror = () => { node.remove(); reject(new Error(FAILED)); }; // removed, so the next try adds a new one
      place(node);
    });
  }
  function loadScript() {
    if (typeof AgentChatUI !== 'undefined') return Promise.resolve();
    const script = document.createElement('script');
    script.type = 'module'; // it imports its shared chunks (/js/chunks/) itself; `load` comes after it ran and set AgentChatUI
    script.src = assetUrl(BUNDLE_PATH);
    return loadNode(script, node => document.head.append(node));
  }
  // The chat's style sheet is not in the page: it is loaded here, and the chat is drawn only after it has arrived (no unstyled chat). It goes right
  // after the page's own style sheet, where its tag used to be, so rules of the same weight keep their order. A page that links it itself is left alone.
  function loadStyle() {
    if (document.querySelector(`link[rel~="stylesheet"][href*="${STYLE_PATH}"]`)) return Promise.resolve();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = assetUrl(STYLE_PATH);
    return loadNode(link, node => {
      const page = document.querySelector('link[rel~="stylesheet"][href*="/css/h5.css"]');
      if (page) page.after(node); else document.head.append(node);
    });
  }
  let bundle = null;
  function loadBundle() {
    if (!bundle) {
      const loading = Promise.all([loadScript(), loadStyle()]).then(() => AgentChatUI);
      loading.catch(() => { if (bundle === loading) bundle = null; }); // a failed load is tried again by the next chat
      bundle = loading;
    }
    return bundle;
  }

  // Returns at once; the view appears when the bundle has loaded. focus() and destroy() work before that too.
  function mount(container, options) {
    let view = null;
    let disposed = false;
    let wantFocus = false;
    let foreground = null;
    const notify = options.notify || (() => {});
    loadBundle().then(ui => {
      if (disposed) return;
      view = ui.mount(container, { ...options, agent: AGENTS[options.conversation.agent] || AGENTS.claude });
      if (wantFocus) view.focus();
      if (foreground !== null && view.setForeground) view.setForeground(foreground);
    }).catch(error => { if (!disposed) notify(error.message); });
    return {
      focus() { wantFocus = true; if (view) view.focus(); },
      setView(id) { if (view) view.setView(id); }, // shows the main agent ('') or the sub-agent started by the Task call `id`
      setForeground(value) { foreground = value === true; if (view && view.setForeground) view.setForeground(foreground); },
      destroy() { disposed = true; if (view) view.destroy(); view = null; },
    };
  }

  return { mount, choices, open, icon, chatIcon, AGENTS };
})();
