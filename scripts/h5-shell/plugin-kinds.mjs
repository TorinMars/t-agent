// The quiet kind word and the icon of a plugin, in a row of "Apps and plugins" and in the search bar. A leaf module: the list's model and the search index both read it.
export const KIND_WORD = Object.freeze({ app: 'App', listener: 'Listener', notifier: 'Notifier', vscode: 'VS Code extension' });

// The icon of a plugin (Icons.jsx): a built-in one by its name, else by its kind.
const PLUGIN_ICON = { claude: 'terminalKeyboard', email: 'mail', telegram: 'send', android: 'attention', widget: 'desktop', 't-agent-vscode': 'code' };
const KIND_ICON = { listener: 'terminalKeyboard', notifier: 'send', vscode: 'code' };
export const pluginIcon = entry => PLUGIN_ICON[entry.name] || KIND_ICON[entry.kind] || 'link';
