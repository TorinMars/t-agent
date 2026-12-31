// Readable names of the recorded controls (UsageData.jsx "Most used" and "Not used in 30 days"; "Names of the controls" in docs/design/usage-data.md).
// A key is what usage-recorder.mjs `identityOf` records: an id, a data-track, `action:<value>`, `key:<value>`, a class name of the page, or
// `<container>/<role>`. The names are English and translated by the page. test/h5-usage-names.test.js fails when a control of the sources has none.
import { cleanId } from './usage-recorder.mjs';

// The control's own label where it has one.
const LABELS = {
  'action:close': 'Close file', 'action:commands': 'Saved commands', 'action:copy': 'Copy path', 'action:cycle': 'Recent sessions', 'action:design': 'Docs', 'action:dismiss': 'Dismiss',
  'action:image': 'Upload image or file', 'action:insert': 'Insert path into terminal', 'action:later': 'Later', 'action:more': 'More', 'action:others': 'Close others',
  'action:saved': 'Close saved', 'h5-access-alerts': 'Alert me about new devices', 'h5-access-confirm': 'It was me', 'h5-access-events-all': 'Show all events', 'h5-access-events-more': 'Load more', 'h5-access-mode-cancel': 'Cancel', 'h5-access-mode-switch': 'Switch', 'h5-access-more': 'Device actions', 'h5-access-signout': 'Sign out', 'h5-access-tcli-show': 'Show refused calls',
  'h5-access-rename-cancel': 'Cancel', 'h5-access-rename-save': 'Save', 'h5-access-switch': 'Change access mode', 'h5-add-row': 'Add to a list', 'h5-add-menu-edit': 'Edit before sending',
  'h5-add-task': 'New task',
  'action:hand-out': 'Hand out', 'action:remind': 'Remind me', 'action:say-more': 'Say more', 'action:send-back': 'Send back', 'action:mark-as-done': 'Mark as done', 'action:retry': 'Retry',
  'h5-desk-check': 'Mark as done', 'h5-desk-open': 'Open', 'h5-desk-done-toggle': 'Done today', 'h5-desk-earlier-toggle': 'Earlier', 'h5-desk-to-choice': 'Assign to', 'h5-desk-when-choice': 'When', 'h5-desk-on-choice': 'Add on',
  'h5-desk-capture-send': 'Save', 'h5-desk-card-main': 'Request action', 'h5-desk-card-open': 'All options', 'h5-desk-back': 'Back', 'h5-desk-handout-choice': 'Hand to\u2026', 'h5-desk-remind-choice': 'Remind me', 'h5-desk-plan': 'Show plan',
  'h5-desk-action': 'Request action', 'h5-desk-tick': 'Tick a step', 'h5-desk-problem': 'Problem', 'h5-desk-output': 'Output', 'h5-desk-more': 'More', 'h5-desk-edit': 'Edit details', 'h5-desk-open-session': 'Open session',
  'h5-desk-copy-resume': 'Copy resume command', 'h5-desk-delete': 'Delete', 'h5-desk-parts-toggle': 'Sub-tasks', 'h5-desk-part-row': 'Sub-task', 'h5-desk-open-session-line': 'Open session', 'h5-desk-turns': 'Turns', 'h5-desk-show-all': 'Show all',
  'h5-desk-mic': 'Voice input', 'h5-desk-mode': 'Send back', 'h5-desk-send': 'Send', 'h5-all-apps-close': 'Close All apps', 'h5-all-apps-more': 'Actions', 'h5-all-apps-open': 'Open an app', 'h5-all-apps-stale-off': 'Turn off',
  'h5-android-app-download': 'Download the app', 'h5-android-app-release': 'Release page', 'h5-android-app-settings': 'App settings', 'h5-android-test-call': 'Test call',
  'h5-app-gate-open-main': 'Open on the main engine', 'h5-app-gate-settings': 'App settings', 'h5-app-menu-item': 'Menu item', 'h5-app-on': 'On', 'h5-app-pin': 'Pin to rail',
  'h5-app-sheet-close': 'Close', 'h5-app-stale-off': 'Turn off', 'h5-apps-manage-all': 'All apps', 'h5-apps-recent-open': 'Open a recent app',
  'h5-archived-delete': 'Delete', 'h5-archived-restore': 'Restore', 'h5-archived-toggle': 'Archived', 'h5-attention': 'Attention', 'h5-attention-action': 'Request action',
  'h5-attention-add': 'Add task', 'h5-attention-check': 'Mark as done', 'h5-attention-child': 'Sub-task', 'h5-attention-close': 'Back', 'h5-attention-closed-toggle': 'Closed tasks',
  'h5-attention-delete-cancel': 'Cancel', 'h5-attention-delete-confirm': 'Delete', 'h5-attention-details': 'Details', 'h5-attention-discard-confirm': 'Discard',
  'h5-attention-discard-keep': 'Keep editing', 'h5-attention-edit-cancel': 'Cancel', 'h5-attention-edit-close': 'Close', 'h5-attention-edit-delete': 'Delete',
  'h5-attention-edit-frequent-ack': 'I understand', 'h5-attention-edit-link': 'Open the link', 'h5-attention-edit-map': 'View in mind map', 'h5-attention-edit-more-toggle': 'More',
  'h5-attention-edit-reload-button': 'Reload', 'h5-attention-edit-save': 'Save', 'h5-attention-edit-schedule-action': 'Schedule action', 'h5-attention-fab': 'Add a task',
  'h5-attention-fold': 'Fold or unfold', 'h5-attention-grant-reissue': 'Issue a new one', 'h5-attention-grant-revoke': 'Revoke', 'h5-attention-jump': 'Open terminal',
  'h5-attention-later-button': 'Later', 'h5-attention-later-choice': 'Pick a later time', 'h5-attention-reject-cancel': 'Cancel', 'h5-attention-reject-confirm': 'Save',
  'h5-attention-retry': 'Try again', 'h5-attention-row-link': 'Open the link', 'h5-attention-row-map': 'View in mind map', 'h5-attention-run-copy': 'Copy log',
  'h5-attention-run-download': 'Download', 'h5-attention-run-log': 'Log', 'h5-attention-runs-failed': 'Failed only', 'h5-attention-runs-more': 'Loading…',
  'h5-attention-runs-refresh': 'Refresh runs', 'h5-attention-runs-retry': 'Try again', 'h5-attention-search': 'Search', 'h5-attention-sound': 'Play a short sound',
  'h5-attention-subtask-add': 'Add sub-task', 'h5-attention-summary-refresh': 'Refresh', 'h5-attention-summary-save': 'Save', 'h5-attention-token-cancel': 'Cancel', 'h5-attention-token-copy': 'Copy',
  'h5-attention-token-create': 'Create a token', 'h5-attention-token-save': 'Create token', 'h5-attention-updates-read-all': 'Mark all read', 'h5-attention-updates-older': 'Show older', 'h5-attention-updates-retry': 'Try again', 'h5-update-open': 'Open update', 'h5-update-link': 'Open link', 'h5-notify-updates': 'Updates from agents', 'h5-attention-token-revoke': 'Revoke', 'h5-attention-when': 'Later', 'h5-attention-when-choice': 'None',
  'h5-attention-widget-enabled': 'Show the desktop window', 'h5-authenticator-replace': 'Replace authenticator', 'h5-backend-add-key': 'Add key',
  'h5-bailian-region': 'Region', 'h5-row-line': 'Open or close a setting', 'h5-how-button': 'How it works', 'h5-region-button': 'Region', 'h5-backend-glm-plan-clear': 'Clear Coding Plan key', 'h5-backend-switch-cancel': 'Cancel', 'h5-bnav-needs': 'Needs you', 'h5-browser-app-code-button': 'Use a typed code instead',
  'h5-browser-app-pair-button': 'Pair T-Browser', 'h5-browser-app-profile-copy': 'Copied', 'h5-browser-remote-switch': 'Let my other computers use this browser', 'h5-browser-remote-row': 'Let my other computers use this browser', 'h5-browser-pair': 'Pair a browser', 'h5-browser-phone-open': 'Browser on this phone',
  'h5-browser-pair-close': 'Done', 'h5-browser-pair-copy': 'Copy the code', 'h5-browser-pair-new': 'New code', 'h5-browser-remove': 'Remove', 'h5-browser-remove-accept': 'Remove',
  'h5-browser-remove-cancel': 'Cancel', 'h5-phone-remove': 'Remove', 'h5-phone-remove-accept': 'Remove', 'h5-phone-remove-cancel': 'Cancel', 'h5-browser-rename': 'Rename', 'h5-browser-rename-cancel': 'Cancel', 'h5-browser-rename-save': 'Save',
  'h5-ask-button': 'Answer a browser request', 'h5-ask-got-it': 'Got it', 'h5-browser-request-button': 'Answer a browser request', 'h5-browser-skill': 'Browser skill', 'h5-browser-skill-row': 'Browser skill', 'h5-browser-workflows-new': 'New from a recording',
  'h5-cal-add': 'New event', 'h5-cal-allday-event': 'All-day event', 'h5-cal-block': 'Event', 'h5-cal-cell': 'Day', 'h5-cal-coming-row': 'Lunar', 'h5-cal-day-open': 'Open the day',
  'h5-cal-event-done': 'Mark as done', 'h5-cal-event-open': 'All day', 'h5-cal-head': 'Day heading', 'h5-cal-new-cancel': 'Cancel', 'h5-cal-new-close': 'Close', 'h5-cal-new-save': 'Save',
  'h5-cal-next': 'Next', 'h5-cal-prev': 'Previous', 'h5-cal-strip-day': 'Day', 'h5-cal-today': 'Today', 'h5-cal-undated': 'No date', 'h5-cal-undated-close': 'Close',
  'h5-cal-undated-row': 'Task without a date', 'h5-cal-yday': 'nothing', 'h5-cal-ymonth': 'Month', 'h5-cal-ymonth-title': 'Month title', 'h5-catalog-elsewhere': 'Show in the other list',
  'h5-chat-allow': 'Allow once', 'h5-chat-always': 'Always allow', 'h5-chat-always-project': 'For this project', 'h5-chat-always-session': 'For this session',
  'h5-chat-approve': 'Approve', 'h5-chat-approve-edits': 'Approve and accept edits', 'h5-chat-back': 'Back', 'h5-chat-bubble': 'Your message', 'h5-chat-changed': 'Changed file',
  'h5-chat-changes-head': 'View changes', 'h5-chat-shell-stop': 'Stop a command', 'h5-chat-shell-copy': 'Copy command output', 'h5-chat-shell-all': 'Show all output',
  'h5-chat-mcp-look': 'MCP need a look', 'h5-chat-mcp-row': 'MCP server', 'h5-chat-mcp-switch': 'Server on or off', 'h5-chat-mcp-reconnect': 'Reconnect', 'h5-chat-mcp-signin': 'Sign in', 'h5-chat-mcp-finish': 'Finish sign-in', 'h5-chat-mcp-cancel': 'Cancel', 'h5-chat-mcp-open': 'Open the sign-in page', 'h5-chat-mcp-address': 'The address to paste',
  'h5-chat-rule-remove': 'Remove rule', 'h5-chat-rule-deny': 'Deny', 'h5-chat-rule-allow': 'Allow', 'h5-chat-rule-input': 'New rule', 'h5-chat-automemory': 'Auto memory', 'h5-chat-config-switch': 'Claude Code settings', 'h5-chat-config-style': 'Output style', 'h5-chat-style-option': 'Output style',
  'h5-chat-config-defaults': 'Model and mode of new sessions', 'h5-chat-login-open': 'Open claude.com', 'h5-chat-login-link': 'Open the sign-in page', 'h5-chat-login-code': 'Paste the code', 'h5-chat-login-go': 'Sign in', 'h5-chat-open-terminal': 'Open in terminal view',
  'h5-chat-screen-close': 'Close', 'h5-chat-screen-retry': 'Retry', 'h5-chat-screen-row': 'Row', 'h5-chat-continue': 'Continue', 'h5-chat-copy': 'Copy code', 'h5-chat-copy-answer': 'Copy answer', 'h5-chat-copy-message': 'Copy message',
  'h5-chat-decision-option': 'Answer option', 'h5-chat-decision-other': 'Other…', 'h5-chat-decision-drop': 'Not needed', 'h5-chat-decision-jump': 'Jump to the question',
  'h5-chat-decisions-close': 'Close', 'h5-chat-strip-open': 'Show the open questions', 'h5-chat-strip-list': 'Show the open questions',
  'h5-chat-bg-group': 'Grouped background results', 'h5-chat-deny': 'Deny', 'h5-chat-deny-message': 'Add message', 'h5-chat-detail-toggle': 'Details', 'h5-chat-empty': 'Empty chat', 'h5-chat-file': 'File in an answer', 'h5-chat-fold': 'Fold or unfold steps',
  'h5-chat-folder': 'Working directory', 'h5-chat-frame': 'Picture in an answer', 'h5-chat-history-failed': 'Earlier messages', 'h5-chat-latest': 'Jump to latest', 'h5-chat-limit': 'Plan usage', 'h5-chat-mode': 'Permission mode', 'h5-chat-next-dismiss': 'Dismiss suggestion', 'h5-chat-next-edit': 'Edit suggestion', 'h5-chat-next-send': 'Send suggestion', 'h5-chat-next-text': 'Send suggestion', 'h5-chat-new': 'New messages', 'h5-chat-refresh': 'Retry', 'h5-chat-results': 'New background results', 'h5-chat-sent-picture': 'Picture in a message',
  'h5-chat-mode-menu': 'Permission mode', 'h5-chat-model': 'Model and effort', 'h5-chat-model-done': 'Done', 'h5-chat-more': 'Show more', 'h5-chat-option': 'Answer option', 'h5-chat-panel': 'Activity panel',
  'h5-chat-panel-close': 'Close activity panel', 'h5-chat-panel-name': 'Open a task', 'h5-chat-path': 'Open file', 'h5-chat-pop-copy': 'Copy from the menu', 'h5-chat-pop-rewind': 'Rewind from the menu', 'h5-chat-pop-fork': 'Fork from the menu',
  'h5-chat-edit-message': 'Edit a sent message', 'h5-chat-edit-queued': 'Edit a waiting message', 'h5-chat-rewind-to': 'Rewind to here', 'h5-chat-fork-from': 'Fork from here', 'h5-chat-rewind-go': 'Rewind', 'h5-chat-fork-instead': 'Fork instead', 'h5-chat-pick': 'Choose a message to rewind to', 'h5-chat-undo-rewind': 'Undo rewind', 'h5-chat-forked-from': 'Open the source chat',
  'h5-chat-export-copy': 'Copy export', 'h5-chat-export-go': 'Download export', 'h5-chat-export-thinking': 'Include thinking', 'h5-chat-find-hit': 'Open a search result',
  'h5-phrase-chip': 'Quick phrase', 'h5-phrases-edit': 'Edit quick phrases', 'h5-phrase-send': 'Send now', 'h5-phrase-edit': 'Edit', 'h5-phrase-delete': 'Delete', 'h5-phrase-cancel': 'Cancel', 'h5-phrase-save': 'Save', 'h5-phrase-up': 'Move up', 'h5-phrase-change': 'Edit', 'h5-phrase-remove': 'Delete', 'h5-phrase-add': 'Add phrase', 'h5-phrase-done': 'Done',
  'h5-chat-retry': 'Retry', 'h5-chat-selector': 'Model and effort', 'h5-chat-send-now': 'Send now', 'h5-chat-settings': 'Model and effort', 'h5-chat-stop-all': 'Stop all tasks', 'h5-chat-stop-all-dialog': 'Stop all tasks', 'h5-chat-translate': 'Whole translation', 'h5-chat-translate-retry': 'Retry translation', 'h5-chat-translate-settings': 'Open translation settings', 'h5-chat-translate-dismiss': 'Dismiss translation notice', 'h5-chat-pop-translate': 'Whole translation',
  'h5-chat-help': 'Reading help', 'h5-chat-check-mine': 'Check my English', 'h5-chat-pop-check': 'Check my English', 'h5-chat-say-english': 'Say it in English', 'h5-chat-pop-say': 'Say it in English', 'h5-chat-check-explain': 'Explain', 'h5-chat-check-ask': 'Ask about my sentence', 'h5-chat-word-ask': 'Ask about a sentence', 'h5-chat-ask-chip': 'Quick question', 'h5-chat-ask-send': 'Send', 'h5-chat-ask-retry': 'Retry', 'h5-chat-ask-settings': 'Open translation settings', 'h5-chat-discuss-close': 'Close the discussion', 'h5-more-learn-mode': 'English learning mode', 'h5-english-mode': 'English learning mode', 'h5-english-mode-app': 'English learning mode', 'h5-english-mode-row': 'English learning mode', 'h5-chat-pop-help': 'Reading help', 'h5-chat-help-retry': 'Retry marking words', 'h5-chat-help-settings': 'Open translation settings',
  'h5-chat-help-dismiss': 'Dismiss translation notice', 'h5-chat-help-learn': 'Open Learn', 'h5-chat-word-sentence': 'Sentence in Chinese', 'h5-chat-tap-go': 'Translate the selection', 'h5-chat-tap-close': 'Close', 'h5-chat-tap-retry': 'Retry', 'h5-chat-tap-settings': 'Open translation settings', 'h5-chat-tap-copy': 'Copy translation',
  'h5-chat-submenu': 'Model and effort', 'h5-chat-submit': 'Submit', 'h5-chat-switched': 'Switched to the terminal', 'h5-chat-take-back': 'Take back', 'h5-chat-task-stop': 'Stop a task',
  'h5-chat-thinking': 'Thought', 'h5-chat-to-panel': 'Open in panel', 'h5-chat-todos-head': 'To-do list', 'h5-chat-tool-line': 'Open or close a step', 'h5-chat-effort': 'Effort', 'h5-chat-favourites-cancel': 'Cancel', 'h5-chat-favourites-edit': 'Edit favourites', 'h5-chat-favourites-save': 'Save', 'h5-chat-web': 'Show web picture',
  'h5-catalog-install': 'Install', 'h5-catalog-on': 'Turn on', 'h5-catalog-open': 'Open', 'h5-chat-command': 'Command', 'h5-chat-mention': 'Mention a file (@)',
  'h5-chat-panel-button': 'Activity panel', 'h5-chat-plus': 'Upload image or file', 'h5-chat-stop': 'Stop', 'h5-chat-suggest': 'Suggestion', 'h5-chat-tasks': 'Background tasks', 'h5-choice-earlier': 'Earlier sessions',
  'h5-claude-code-auto': 'Automatic setting', 'h5-claude-code-install': 'Install', 'h5-claude-code-managed': 'Managed setting',
  'h5-attention-widget-clip-history': 'Clipboard history with Shift+Command+V', 'h5-clip-add': 'Add from this device', 'h5-clip-clear': 'Clear all', 'h5-clip-clear-unpinned': 'Clear unpinned', 'h5-clip-pin': 'Pin', 'h5-clip-copy': 'Copy', 'h5-clip-delete': 'Delete', 'h5-clip-more': 'Show more', 'h5-clipboard-cancel': 'Dismiss',
  'h5-clipboard-copy': 'Copy', 'h5-clipboard-copy-translation': 'Copy translation', 'h5-clipboard-translate': 'Translating…', 'h5-close-tasks': 'Close', 'h5-collapse-all': 'Collapse all',
  'h5-command-all': 'All apps', 'h5-command-back': 'Close search', 'h5-command-clear': 'Clear', 'h5-command-more': 'Actions', 'h5-command-row': 'Search result', 'h5-command-tile': 'App tile',
  'h5-header-links': 'Links', 'h5-header-links-item': 'Links', 'h5-tasklink-item': 'Open link', 'h5-tasklink-more': 'More', 'h5-tasklink-edit': 'Edit links…',
  'h5-tasklinks-row': 'Open link', 'h5-tasklinks-add': 'Add links…', 'h5-tasklinks-edit': 'Edit links…', 'h5-tasklinks-sheet-row': 'Open link', 'h5-tasklinks-sheet-add': 'Add links…',
  'h5-tasklinks-sheet-edit': 'Edit links…', 'h5-tasklink-menu-open': 'Open', 'h5-tasklink-menu-copy': 'Copy link', 'h5-tasklink-menu-edit': 'Edit…', 'h5-tasklink-menu-remove': 'Remove',
  'h5-tasklink-grip': 'Reorder', 'h5-tasklink-remove': 'Remove', 'h5-tasklinks-cancel': 'Cancel', 'h5-tasklinks-save': 'Save', 'h5-tasklinks-paste': 'Add links…',
  'h5-commands': 'Saved commands', 'h5-confirm-accept': 'Confirm', 'h5-confirm-cancel': 'Cancel', 'h5-confirm-extra': 'Extra choice', 'h5-copy-all': 'Copy all', 'h5-copy-close': 'Close',
  'h5-copy-next': 'Next match', 'h5-copy-widen': 'Widen terminal', 'h5-cycle': 'Recent sessions', 'h5-design': 'Docs', 'h5-design-back': 'Back to files', 'h5-design-close': 'Close',
  'h5-design-edit': 'Edit', 'h5-design-files': 'Files', 'h5-design-more': 'More', 'h5-design-more-item': 'Menu item', 'h5-design-outline': 'Outline', 'h5-design-outline-close': 'Close outline',
  'h5-device-plugin': 'Plugin', 'h5-draft-use': 'Use the draft', 'h5-engine-exec-all': 'Show all', 'h5-token-revoke': 'Revoke', 'h5-editor-autosave': 'Save automatically', 'h5-editor-back': 'Back',
  'h5-editor-change': 'Changed file', 'h5-editor-changes-reload': 'Reload', 'h5-editor-close': 'Close', 'h5-editor-compare-close': 'Close', 'h5-editor-compare-overwrite': 'Overwrite',
  'h5-editor-compare-reload': 'Reload from disk', 'h5-editor-conflict-cancel': 'Cancel', 'h5-editor-conflict-compare': 'Compare', 'h5-editor-conflict-overwrite': 'Overwrite',
  'h5-editor-conflict-reload': 'Reload from disk', 'h5-editor-definition': 'Definition', 'h5-editor-diff-close': 'Close', 'h5-editor-diff-open': 'Open file', 'h5-editor-disk-compare': 'Compare',
  'h5-editor-disk-keep': 'Keep the text', 'h5-editor-disk-reload': 'Reload', 'h5-editor-drawer-button': 'Files', 'h5-editor-file-name': 'Editor', 'h5-editor-files-close': 'Close file',
  'h5-editor-folder': 'Top folder', 'h5-editor-hidden': 'Hidden files', 'h5-editor-more': 'More', 'h5-editor-move-confirm': 'Move', 'h5-editor-new-file': 'New file',
  'h5-editor-new-folder': 'New folder', 'h5-editor-position': 'Go to line', 'h5-editor-quick-button': 'Go to file', 'h5-editor-row': 'File actions', 'h5-editor-row-more': 'File actions',
  'h5-editor-save': 'Save', 'h5-editor-search-head': 'Search result file', 'h5-editor-search-match': 'Search match', 'h5-editor-search-replace-all': 'Replace all',
  'h5-editor-search-replace-file': 'Replace in this file', 'h5-editor-search-replace-toggle': 'Show replace', 'h5-editor-side-toggle': 'Show or hide the side bar',
  'h5-editor-tab-close': 'Close file', 'h5-editor-tree-collapse': 'Collapse all', 'h5-editor-tree-reload': 'Reload', 'h5-editor-wrap': 'Word wrap: on', 'h5-editor-wrap-setting': 'Word wrap',
  'h5-empty-new': 'New session', 'h5-engine-connect-cancel': 'Cancel', 'h5-engine-connect-open': 'Connect remote service', 'h5-engine-connect-save': 'Connect',
  'h5-engine-connect-test': 'Test connection', 'h5-engine-edit-cancel': 'Cancel', 'h5-engine-edit-save': 'Save', 'h5-engine-edit-test': 'Test connection',
  'h5-engine-exec-enabled': 'Let the main engine run commands here', 'h5-engine-exec-stop': 'Stop', 'h5-engine-more': 'Engine actions', 'h5-engine-proxy': 'Engine proxy',
  'h5-engine-proxy-row': 'Engine proxy', 'h5-engine-proxy-subscriptions-manage': 'Manage subscriptions', 'h5-engine-rename-cancel': 'Cancel', 'h5-engine-rename-reset': 'Reset to default',
  'h5-engine-rename-save': 'Save', 'h5-engine-sign-in': 'Sign in', 'h5-engine-update-apply': 'Update now', 'h5-engine-update-check': 'Try again', 'h5-engine-update-close': 'Close',
  'h5-agent-changes-all': 'Show all changes', 'h5-env-check': 'Checking…', 'h5-expand-all': 'Expand all', 'h5-fan-buttons-close': 'Close', 'h5-fan-buttons-restore': 'Restore defaults', 'h5-file-image-open': 'View image', 'h5-float-hide': 'Hide keys and tools', 'h5-float-more': 'More keys',
  'h5-file-open-tab': 'Open in new tab', 'h5-files-close': 'Close', 'h5-files-design': 'Design document', 'h5-files-more': 'File actions', 'h5-files-reload': 'Reload', 'h5-files-row': 'File',
  'h5-guide-install': 'Update the hooks', 'h5-guide-page-only': 'This page only', 'h5-guide-pair': 'Another machine…', 'h5-guide-show': 'Show setup guide', 'h5-guide-step-head': 'Done',
  'h5-guide-telegram': 'Set up Telegram', 'h5-guide-toggle': 'Show setup guide', 'h5-guide-test': 'Test', 'h5-guide-test-page': 'Test this page', 'h5-header-editor': 'Open editor', 'h5-header-more': 'More',
  'h5-header-new-session': 'New session', 'h5-header-update': 'Update', 'h5-image': 'Upload image or file', 'h5-info-company': 'Company computer',
  'h5-header-more-new': 'New session', 'h5-header-more-search': 'Search', 'h5-info-rename': 'Rename', 'h5-info-shown': 'Show in task list', 'h5-info-update': 'Check for updates', 'h5-input-block': 'Input line over the prompt',
  'h5-iphone-app-settings': 'App settings', 'h5-key-haptics-switch': 'Vibrate on key taps', 'h5-key-missing-settings': 'Open settings', 'h5-keys-more': 'More keys', 'h5-lang': 'Language',
  'h5-learn-add-starter': 'Add the starter list', 'h5-learn-again': 'Next round', 'h5-learn-all-reports': 'All reports', 'h5-learn-analysis-auto': 'Analyze my mistakes every week',
  'h5-learn-analyze': 'Analyze', 'h5-learn-analyze-settings': 'Open Settings', 'h5-learn-ask-chip': 'Suggested question', 'h5-learn-ask-close': 'Close', 'h5-learn-ask-open': 'Ask',
  'h5-learn-ask-retry': 'Try again', 'h5-learn-ask-send': 'Send', 'h5-learn-audio-sentences': 'Play sentences automatically', 'h5-learn-audio-stop': 'Stop when I start typing',
  'h5-learn-audio-words': 'Play words automatically', 'h5-learn-back': 'Back', 'h5-learn-chat-card': 'Chat', 'h5-learn-chat-chip': 'Suggestion', 'h5-learn-chat-delete': 'Delete',
  'h5-learn-chat-delete-confirm': 'Delete', 'h5-learn-chat-full-new': 'New chat', 'h5-learn-chat-history': 'Earlier chats', 'h5-learn-chat-journal': 'Not a journal entry',
  'h5-learn-chat-more': 'More', 'h5-learn-chat-new': 'New chat', 'h5-learn-chat-rename': 'Rename', 'h5-learn-chat-rename-save': 'Save', 'h5-learn-chat-retry': 'Try again',
  'h5-learn-chat-row': 'New chat', 'h5-learn-chat-send': 'Send', 'h5-learn-check': 'Check', 'h5-learn-coach-back': 'Back', 'h5-learn-coach-cancel': 'Cancel', 'h5-learn-coach-chip': 'Suggestion',
  'h5-learn-coach-earlier': 'Earlier chats', 'h5-learn-coach-economy': 'Save tokens', 'h5-learn-coach-listen': 'Listen', 'h5-learn-coach-listen-open': 'Listen',
  'h5-learn-coach-memory': 'Remember things about me', 'h5-learn-coach-more': 'More', 'h5-learn-coach-note-delete': 'Delete note', 'h5-learn-coach-note-undo': 'Undo',
  'h5-learn-coach-read-answers': 'Let the coach read my learning answers', 'h5-learn-coach-read-text': 'Let the coach read my journal and chats', 'h5-learn-coach-remembered-undo': 'Undo',
  'h5-learn-coach-reset': 'Reset the summary', 'h5-learn-coach-reset-summary': 'Reset', 'h5-learn-coach-retry': 'Try again', 'h5-learn-coach-review': 'Daily review', 'h5-learn-coach-run': 'Run',
  'h5-learn-coach-screen': 'Open a Learn screen', 'h5-learn-coach-send': 'Send', 'h5-learn-coach-series-continue': 'Continue', 'h5-learn-coach-series-end': 'End it',
  'h5-learn-coach-settings-open': 'Learn settings', 'h5-learn-coach-start': 'Start', 'h5-learn-coach-starter': 'Suggested start', 'h5-learn-coach-stop': 'Stop',
  'h5-learn-coach-suggestion': 'Suggestion', 'h5-learn-coach-undo': 'Undo', 'h5-learn-coach-usage': 'Coach usage', 'h5-learn-collect': 'Collect study material',
  'h5-learn-dont-know': 'I don\'t know', 'h5-learn-edit': 'Edit meaning', 'h5-learn-enabled': 'English learning', 'h5-learn-example-sentence': 'example sentence',
  'h5-learn-finish': 'Back to Learn', 'h5-learn-first': 'Show first letter', 'h5-learn-free': 'Practise anyway', 'h5-learn-from-translation': 'your translation', 'h5-learn-hint': 'Hint',
  'h5-learn-hint-chip': 'Help filter', 'h5-learn-how': 'How learning works', 'h5-learn-how-empty': 'How learning works', 'h5-learn-ime-ok': 'OK', 'h5-learn-last-report': 'Last report',
  'h5-learn-level-check': 'Checking…', 'h5-learn-listen-back': 'Back', 'h5-learn-listen-close': 'Close Listen', 'h5-learn-listen-continue': 'Continue listening',
  'h5-learn-listen-gist-toggle': 'Hide gist', 'h5-learn-listen-line': 'Line', 'h5-learn-listen-make': 'Make a track', 'h5-learn-listen-next': 'Next track', 'h5-learn-listen-play': 'Pause',
  'h5-learn-listen-play-all': 'Play all', 'h5-learn-listen-prev': 'Previous track', 'h5-learn-listen-repeat': 'Line', 'h5-learn-listen-replay': 'Replay this line',
  'h5-learn-listen-sheet-close': 'Close', 'h5-learn-listen-sheet-play': 'Pause', 'h5-learn-listen-speed-normal': 'Normal', 'h5-learn-listen-speed-slow': 'Slow', 'h5-learn-listen-track': 'Track',
  'h5-learn-listen-translator': 'Open Settings', 'h5-learn-listen-voice-settings': 'Open voice settings', 'h5-learn-listen-word': 'Word', 'h5-learn-listen-word-add': 'In your review',
  'h5-learn-listen-word-hear': 'Hear it', 'h5-learn-material': 'From your translations', 'h5-learn-mic': 'Voice input', 'h5-learn-mistakes-more': 'Show more', 'h5-learn-mode-chip': 'Mode filter',
  'h5-learn-more': 'Show more', 'h5-learn-more-words': '5 more new words', 'h5-learn-new-report-view': 'View', 'h5-learn-next': 'Next step', 'h5-learn-open-translator': 'Open Settings',
  'h5-learn-pick-words': 'Pick words from my translations', 'h5-learn-picked-view': 'View', 'h5-learn-practise-mistakes': 'Practise them', 'h5-learn-progress': 'Progress',
  'h5-learn-progress-table': 'Charts', 'h5-learn-report-practise': 'Practise', 'h5-learn-retry-main': 'Retry', 'h5-learn-save-zh': 'Save', 'h5-learn-series-stop-confirm': 'Stop here',
  'h5-learn-series-stop-keep': 'Keep practising', 'h5-learn-session-free': 'Practise anyway', 'h5-learn-settings': 'Learn settings', 'h5-learn-settings-open': 'Open',
  'h5-learn-show-parts': 'Show parts', 'h5-learn-skip': 'Skip', 'h5-learn-slipping': 'Keeps slipping', 'h5-learn-slow': 'Play slowly', 'h5-learn-source-filter': 'From your translations',
  'h5-learn-start': 'Start review', 'h5-learn-starter': 'Starter list: Programmer English', 'h5-learn-stop': 'Stop', 'h5-learn-study-autoread': 'Read the word aloud when it appears',
  'h5-learn-study-sentence': 'Spell inside a sentence', 'h5-learn-study-with-handle': 'Study with the handle', 'h5-learn-suspend': 'Restore', 'h5-learn-tag-chip': 'Tag filter',
  'h5-learn-tap-play': 'Tap to play', 'h5-learn-translator-settings': 'Open Settings', 'h5-learn-voice-key-remove': 'Remove', 'h5-learn-voice-key-save': 'Saving…',
  'h5-learn-voice-try': 'Playing…', 'h5-line-mic': 'Voice input', 'h5-line-tools': 'Tools', 'h5-line-upload': 'Upload image or file',
  'h5-more-chat-terminal': 'Switch to terminal', 'h5-more-chat-docs': 'Docs', 'h5-more-chat-model': 'Model and effort', 'h5-more-chat-mode': 'Permission mode', 'h5-more-chat-translate': 'Translate and send', 'h5-row-prompt': 'Use the input line', 'h5-link-code-close': 'Done', 'h5-link-code-new': 'New code',
  'h5-link-copy': 'Copied', 'h5-link-generate': 'Generate a linking code', 'h5-link-join': 'Join another service', 'h5-link-join-cancel': 'Cancel', 'h5-link-join-done': 'Done',
  'h5-link-join-send': 'Link services', 'h5-link-more': 'More', 'h5-link-next-show': 'Show the next code', 'h5-link-next-show-input': 'Show the next code', 'h5-link-unlink': 'Remove',
  'h5-link-unlink-accept': 'Remove', 'h5-link-unlink-cancel': 'Cancel', 'h5-linked-answers': 'Accept answers to requests from linked devices', 'h5-list-more': 'Details', 'h5-listen-dock-close': 'Close player',
  'h5-listen-dock-open': 'Open Listen', 'h5-listen-dock-play': 'Pause', 'h5-logout': 'Log out', 'h5-mac-app-reopen': 'Reopen the Mac app', 'action:Reopen': 'Reopen', 'action:Later': 'Later', 'h5-mail-account-edit': 'Edit', 'h5-mail-account-remove': 'Remove', 'h5-mail-add': 'Add a mailbox',
  'h5-mail-add-save': 'Checking the login…', 'h5-mail-archive': 'Archive', 'h5-mail-close': 'Close', 'h5-mail-edit-save': 'Checking the login…', 'h5-mail-enabled': 'Mail',
  'h5-mail-images': 'Show images', 'h5-mail-mark-all': 'Mark all as read', 'h5-mail-more': 'Loading…', 'h5-mail-open': 'Open inbox', 'h5-mail-reader-back': 'Back', 'h5-mail-refresh': 'Refresh', 'h5-mail-row': '(unknown sender)',
  'h5-news-add': 'Open News settings', 'h5-news-all': 'All', 'h5-news-comments': 'Comments', 'h5-news-empty-action': 'Empty list button', 'h5-news-retry': 'Retry', 'h5-news-settings-back': 'Back', 'h5-news-feed-add': 'Add a source', 'h5-news-mark-all': 'Mark all read', 'h5-news-more': 'Load more', 'h5-news-original': 'Open original', 'h5-news-reader-back': 'Back', 'h5-news-refresh': 'Refresh', 'h5-news-row': 'Open an article', 'h5-news-settings': 'News settings', 'h5-news-source-all': 'All', 'h5-news-source-chip': 'Source filter', 'h5-news-unread': 'Unread only', 'h5-news-feed-remove': 'Remove', 'h5-news-feed-switch': 'Show a feed', 'h5-news-close': 'Close',
  'h5-mail-search-clear': 'Clear search', 'h5-mail-toggle-read': 'Mark as read', 'h5-main-engine-option': 'This device', 'h5-market-confirm-cancel': 'Cancel',
  'h5-market-confirm-install': 'Update', 'h5-market-git-next': 'Check', 'h5-market-git-open': 'Install from Git URL…', 'h5-market-kind-filter': 'Kind filter',
  'h5-market-link-open': 'Link local folder…', 'h5-market-link-save': 'Link', 'h5-market-prepare-again': 'Prepare again', 'h5-market-remove-confirm': 'Unlink', 'h5-market-source-add': 'Add',
  'h5-market-source-remove': 'Remove source', 'h5-market-sources-close': 'Done', 'h5-market-sources-open': 'Sources', 'h5-market-updates': 'Check for updates', 'h5-memories-clear': 'Clear',
  'h5-memories-clear-cancel': 'Cancel', 'h5-memories-clear-confirm': 'Clear', 'h5-memories-digest-again': 'Writing…', 'h5-memories-digest-enabled': 'Write a weekly digest',
  'h5-memories-digest-now': 'Writing…', 'h5-memories-digest-open': 'Open the task', 'h5-memories-export': 'Export JSON', 'h5-memories-export-csv': 'Export CSV', 'h5-memories-more': 'Loading…',
  'h5-memories-open': 'Open Memories', 'h5-memory-delete': 'Delete note', 'h5-memory-edit-button': 'Edit note', 'h5-memory-edit-cancel': 'Cancel', 'h5-memory-edit-save': 'Save',
  'h5-input-open': 'Keyboard settings', 'h5-memory-open': 'Open a note', 'h5-menu-action': 'Menu action', 'h5-mesh-remove': 'Remove', 'h5-mesh-routes-save': 'Save', 'h5-mesh-switch': 'Private network',
  'h5-mesh-switch-row': 'Private network', 'h5-mesh-wake': 'Wake', 'h5-more': 'More tools', 'h5-more-commands': 'Saved commands', 'h5-more-docs': 'Docs', 'h5-move-stop': 'Stop move',
  'h5-move-target-option': 'Company computer', 'h5-name-ask-save': 'Name', 'h5-name-ask-skip': 'Skip', 'h5-nav-item': 'Needs you', 'h5-nav-settings': 'Settings',
  'h5-needs-action': 'Request action', 'h5-needs-new-task': 'New task', 'h5-needs-open': 'Open', 'h5-needs-working': 'T-Attention', 'h5-new-task-cancel': 'Cancel', 'h5-new-task-create': 'Create',
  'h5-notebook-action': 'Notebook action', 'h5-notebook-run-all': 'Run all', 'h5-notebook-stop': 'Stop', 'h5-notice-action-button': 'Notice action', 'h5-notice-clear': 'Clear all', 'h5-notice-close': 'Close', 'h5-notice-less': 'Show less',
  'h5-notice-message': 'Open the notice', 'h5-notice-more': 'Show more', 'h5-notify-public-url-save': 'Save', 'h5-notify-agent-messages': 'Let agent sessions send messages (tcli notify)', 'h5-notify-quiet': 'Quiet hours', 'h5-notify-missing-link': 'Set up a notifier', 'h5-on': 'Search result', 'h5-open-link-copy': 'Copy', 'h5-open-link-dismiss': 'Dismiss',
  'h5-open-link-open': 'Open', 'h5-open-tasks': 'Tasks', 'h5-oss-agent-enabled': 'Let agent sessions manage OSS files (tcli)', 'h5-engine-enabled': 'Use for image and file upload', 'h5-engine-backup': 'Back up to the cloud bucket every day', 'h5-engine-backup-now': 'Back up now', 'h5-pairing-close': 'Done', 'h5-pairing-copy': 'Copied',
  'h5-pairing-new': 'New code', 'h5-passkey-add': 'Add a passkey', 'h5-passkey-more': 'Passkey actions', 'h5-passkey-remove': 'Remove', 'h5-passkey-remove-cancel': 'Cancel',
  'h5-passkey-remove-confirm': 'Remove', 'h5-passkey-rename': 'Rename', 'h5-passkey-rename-cancel': 'Cancel', 'h5-passkey-rename-save': 'Save', 'h5-passkeys-retry': 'Retry',
  'h5-paste-cancel': 'Cancel', 'h5-paste-send': 'Send', 'h5-peer-fs-enabled': 'Sessions can read files on linked devices', 'h5-phone-apps-open-main': 'Open on the main engine',
  'h5-plugin': 'Plugin', 'h5-plugin-config-clear': 'Remove the saved value', 'h5-plugin-config-rules': 'When to tell me', 'h5-plugin-config-save': 'Save', 'h5-plugin-config-test': 'Test',
  'h5-plugin-copy': 'Copied', 'h5-plugin-install': 'Install', 'h5-plugin-page-back': 'Back', 'h5-plugin-pair': 'Another machine…', 'h5-plugin-remove-confirm': 'Remove',
  'h5-plugin-remove-open': 'Unlink', 'h5-plugin-retry': 'Retry', 'h5-plugin-uninstall': 'Uninstall', 'h5-plugin-update': 'Update', 'h5-plugins-refresh': 'Refresh',
  'h5-plugins-tab-available': 'Available', 'h5-plugins-tab-installed': 'Installed', 'h5-proto-auto': 'Automatic layout', 'h5-proto-back': 'Back',
  'h5-proto-between': 'Space between', 'h5-proto-board-hit': 'Screen', 'h5-proto-canvas': 'Canvas', 'h5-proto-chip': 'Screen', 'h5-proto-clip': 'Clip content',
  'h5-proto-code-back': 'Show the code', 'h5-proto-code-css': 'CSS', 'h5-proto-code-html': 'HTML', 'h5-proto-code-preview': 'Preview',
  'h5-proto-code-reload': 'Reload the preview and run its scripts', 'h5-proto-comment': 'Leave comment mode', 'h5-proto-comments-open': 'Comments', 'h5-proto-compare-back': 'Back',
  'h5-proto-compare-cancel': 'Cancel', 'h5-proto-compare-chip': 'Version', 'h5-proto-compare-go': 'Compare', 'h5-proto-compare-open': 'Compare…', 'h5-proto-compare-side': 'Side by side',
  'h5-proto-compare-slider': 'Slider', 'h5-proto-component': 'Component', 'h5-proto-compose-cancel': 'Cancel', 'h5-proto-compose-save': 'Save', 'h5-proto-conflict-apply': 'Apply my changes',
  'h5-proto-conflict-discard': 'Discard my changes', 'h5-proto-conflict-keep': 'Keep editing', 'h5-proto-copy': 'Copy link', 'h5-proto-delete': 'Delete', 'h5-proto-device': 'Device',
  'h5-proto-edit': 'Edit', 'h5-proto-edit-leave': 'Stop editing', 'h5-proto-edit-sheet-close': 'Close', 'h5-proto-el-delete': 'Delete', 'h5-proto-el-down': 'Move down',
  'h5-proto-el-duplicate': 'Duplicate', 'h5-proto-el-parent': 'Select the parent', 'h5-proto-el-up': 'Move up', 'h5-proto-flow-back': 'Previous screen', 'h5-proto-free': 'Free position',
  'h5-proto-layer-chevron': 'Collapse', 'h5-proto-layers': 'Layers panel', 'h5-proto-library-close': 'Close', 'h5-proto-library-open': 'Add', 'h5-proto-madein': 'Made in',
  'h5-proto-mode-code': 'Code', 'h5-proto-mode-design': 'Design', 'h5-proto-mode-visual': 'Visual', 'h5-proto-more': 'More', 'h5-proto-old-back': 'Back to latest',
  'h5-proto-old-comments': 'Old comments', 'h5-proto-overview': 'Back to the screen', 'h5-proto-pick': 'Pick a screen', 'h5-proto-picker-cancel': 'Cancel', 'h5-proto-picker-send': 'Send',
  'h5-proto-pin': 'New comment', 'h5-proto-place-cancel': 'Cancel', 'h5-proto-redo': 'Redo', 'h5-proto-rename-save': 'Save', 'h5-proto-reopen': 'Reopen', 'h5-proto-reply-open': 'Reply',
  'h5-proto-resolve': 'Resolve', 'h5-proto-revise': 'Ask the agent to revise', 'h5-proto-rotate': 'Rotate', 'h5-proto-save': 'Save', 'h5-proto-screen-add': 'New screen',
  'h5-proto-screen-more': 'Screen actions', 'h5-proto-sheet-close': 'Close', 'h5-proto-stroke-clear': 'Remove', 'h5-proto-style-open': 'Style', 'h5-proto-tab-components': 'Components',
  'h5-proto-tab-layers': 'Layers', 'h5-proto-tab-open': 'Open comments', 'h5-proto-tab-resolved': 'Resolved comments', 'h5-proto-text-inline': 'Type on the screen', 'h5-proto-undo': 'Undo',
  'h5-proto-version-button': 'Version history', 'h5-proto-version-compare': 'Compare with latest', 'h5-proto-version-latest': 'Latest', 'h5-proto-version-more': 'Version actions',
  'h5-proto-version-restore': 'Restore this version', 'h5-proto-versions': 'Versions', 'h5-proto-versions-close': 'Close', 'h5-proto-wrap': 'Wrap', 'h5-proto-zoom-chip': 'Zoom to fit',
  'h5-proto-zoom-fit': 'Fit to screen', 'h5-proto-zoom-in': 'Zoom in', 'h5-proto-zoom-level': 'Zoom level', 'h5-proto-zoom-out': 'Zoom out', 'h5-public-address-save': 'Save',
  'h5-quick-sound': 'Reminder sound', 'h5-quick-voice': 'Voice input', 'h5-recent-clear': 'Clear list', 'h5-recent-main': 'Open a session', 'h5-recent-more': 'Terminal actions',
  'h5-recent-tile': 'Open a session',
  'h5-recent-remove': 'Remove from Recent', 'h5-reconnect-now': 'Reconnect now', 'h5-refresh': 'Refresh the page', 'h5-restart': 'Restart T-Agent', 'h5-restart-cancel': 'Close',
  'h5-restart-close': 'Close', 'h5-restart-confirm': 'Restart', 'h5-restart-continue': 'Continue interrupted sessions after a restart', 'h5-restart-continue-all': 'Continue all',
  'h5-restart-engine': 'Restart an engine', 'h5-restart-menu': 'Interrupted by the restart', 'h5-restart-open': 'Open', 'h5-restart-refresh': 'Refresh now', 'h5-retain-copy': 'Copy',
  'h5-search': 'Search', 'h5-search-back': 'Back', 'h5-search-clear': 'Clear', 'h5-settings-tab': 'Device tab', 'h5-settings-tab-retry': 'Try again', 'h5-settings-back': 'Back',
  'h5-settings-index-entry': 'On this page', 'h5-settings-row': 'Settings row', 'h5-settings-search-clear': 'Clear search', 'h5-settings-sync-now': 'Sync now', 'h5-shared-rules-edit': 'Edit shared rules',
  'h5-shared-rules-editor-cancel': 'Cancel', 'h5-shared-rules-editor-save': 'Save', 'h5-shared-rules-load-latest': 'Load the latest', 'h5-shared-rules-overwrite': 'Overwrite',
  'h5-shown-device': 'Shown device', 'h5-sidebar-toggle': 'Fold the task list', 'h5-sign-in-accept': 'Accept sign-in from linked devices', 'h5-site-delete': 'Delete',
  'h5-start-command-recent': 'Recent', 'h5-start-command-toggle': 'Command', 'h5-study-another': 'Another round', 'h5-study-backspace': 'Backspace', 'h5-study-close': 'Close',
  'h5-study-close-empty': 'Close', 'h5-study-done': 'Done', 'h5-study-error-close': 'Close', 'h5-study-first': 'First try', 'h5-study-grade': 'Grade the word', 'h5-study-hint': 'Hint',
  'h5-study-idk': 'I don\'t know', 'h5-study-more': '5 more new words', 'h5-study-next-word': 'Next word', 'h5-study-retry': 'Try again', 'h5-study-speak': 'Tap to play',
  'h5-study-tag': 'New word', 'h5-study-tile': 'Letter tile', 'h5-subscription-add': 'Add subscription', 'h5-vpn-rule-delete': 'Delete', 'h5-subscription-cancel': 'Cancel', 'h5-subscription-delete': 'Delete',
  'h5-subscription-edit': 'Edit', 'h5-subscription-refresh': 'Update now', 'h5-subscription-save': 'Add', 'h5-subscriptions-close': 'Close', 'h5-switcher-clear': 'Clear list',
  'h5-task-add': 'New session', 'h5-task-dialog-cancel': 'Close', 'h5-task-dialog-ok': 'Move', 'h5-task-item': 'Open a task', 'h5-task-list-more': 'List options', 'h5-task-more': 'Task actions',
  'h5-task-rename-close': 'Close terminals and rename', 'h5-task-rename-folder-show': 'Rename the folder too', 'h5-task-search-clear': 'Clear search', 'h5-term-menu-cancel': 'Cancel',
  'h5-term-width': 'Wide terminal', 'h5-term-width-back': 'Back', 'h5-terminal-main': 'Open a session', 'h5-terminal-more': 'Terminal actions', 'h5-tg-api-link': 'Open the Telegram API page',
  'h5-tg-login-here': 'Log in on this device instead', 'h5-tg-logout': 'Log out of Telegram', 'h5-tg-logout-here': 'Log out here', 'h5-tg-password-send': 'Log in', 'h5-tg-qr-cancel': 'Cancel',
  'h5-tg-qr-start': 'Log in with a QR code', 'h5-tg-relay-test': 'Send test message', 'h5-tg-save': 'Save', 'h5-tg-start': 'Send code', 'h5-tg-test': 'Send test message',
  'h5-tg-test-call': 'Test call', 'h5-tg-use-here': 'Use this device as the sender', 'h5-tg-use-phone': 'Use phone number instead', 'h5-tg-use-qr': 'Use a QR code instead',
  'h5-tg-verify': 'Log in', 'h5-title-switch': 'Recent sessions', 'h5-token-copy': 'Copy', 'h5-token-create': 'Generate pairing code', 'h5-tr-clear': 'Delete all settings',
  'h5-tr-review': 'Review before sending', 'h5-tr-review-row': 'Review before sending', 'h5-tr-save': 'Save', 'h5-tr-typed-send': 'When you press Send', 'h5-tr-voice-release': 'When you release the mic', 'h5-line-translate': 'Translate and send', 'h5-translate-button': 'Translate and send', 'h5-translate-send': 'Send',
  'h5-update': 'Update', 'h5-update-all': 'Update all', 'h5-update-background': 'Update in the background', 'h5-update-background-setting': 'Update in the background', 'h5-update-close': 'Close', 'h5-update-dismiss': 'Close', 'h5-update-force-retry': 'Choose force update…',
  'h5-update-linked-now': 'Update now', 'h5-update-linked-retry': 'Try again', 'h5-update-now': 'Force update now', 'h5-update-retry': 'Try again', 'h5-updated-close': 'Close', 'h5-upload-cancel': 'Cancel', 'h5-usage': 'Plan usage',
  'h5-usage-chip': 'Usage chip', 'h5-usage-clear': 'Clear', 'h5-usage-clear-cancel': 'Cancel', 'h5-usage-clear-confirm': 'Clear', 'h5-usage-day': 'Day', 'h5-usage-days-chart': 'Chart',
  'h5-usage-days-table': 'Table', 'h5-usage-device': 'Device', 'h5-usage-device-choice': 'Device', 'h5-usage-enabled': 'Record button use', 'h5-usage-export': 'Export JSON',
  'h5-usage-recording-open': 'Usage recording', 'h5-usage-refresh': 'Refreshing…', 'h5-usage-session': 'Session', 'h5-usage-task': 'Task', 'h5-usage-time-clear': 'Clear',
  'h5-usage-time-clear-cancel': 'Cancel', 'h5-usage-time-clear-confirm': 'Clear', 'h5-usage-time-enabled': 'Record time', 'h5-usage-time-export': 'Export JSON',
  'h5-usage-time-export-csv': 'Export CSV', 'h5-usage-time-open': 'Open Usage time', 'h5-version-skew-close': 'Close', 'h5-version-skew-update': 'Update', 'h5-version-update': 'Check for updates',
  'h5-vi-clear': 'Delete all settings', 'h5-vi-enabled': 'Enable voice input', 'h5-vi-keep': 'Keep the microphone ready', 'h5-vi-stay': 'Stay ready after speaking', 'h5-vi-save': 'Save', 'h5-vi-test': 'Testing…', 'h5-view-ask-cancel': 'Cancel', 'h5-view-ask-switch': 'Switch',
  'h5-view-bar-close': 'Dismiss', 'h5-view-bar-switch': 'Switch view', 'h5-view-toggle': 'Switch view', 'h5-viewer-actual': 'Actual size', 'h5-viewer-close': 'Close',
  'h5-viewer-download': 'Download original', 'h5-viewer-next': 'Previous picture', 'h5-viewer-prev': 'Previous picture', 'h5-viewer-zoom-in': 'Zoom in', 'h5-viewer-zoom-level': 'Fit to screen',
  'h5-viewer-zoom-out': 'Zoom out', 'h5-voice': 'Voice input', 'h5-voice-bubble': 'Voice input', 'h5-vscode-button': 'VS Code', 'h5-vscode-done': 'Done', 'h5-vscode-recheck': 'Check again',
  'h5-vscode-retry': 'Try again', 'h5-vscode-run': 'Run', 'h5-workdir-save': 'Save', 'h5-workflow-cancel': 'Cancel', 'h5-workflow-close': 'Close', 'h5-workflow-copy': 'Copy run prompt',
  'h5-workflow-delete': 'Delete', 'h5-workflow-dialog-run': 'Run', 'h5-workflow-new-back': 'Back', 'h5-workflow-new-cancel': 'Cancel', 'h5-workflow-new-create': 'Creating…',
  'h5-workflow-new-close': 'Close', 'h5-workflow-new-next': 'Reading…', 'h5-workflow-run': 'Run', 'h5-workflow-run-again': 'Check again', 'h5-workflow-run-cancel': 'Cancel', 'h5-workflow-run-go': 'Run',
  'h5-workflow-save': 'Saving…',
  'h5-assignee': 'Assignee', 'h5-assignee-add': 'Add an assignee', 'h5-assignee-more': 'More', 'h5-assignee-tag': 'Tag', 'h5-assignee-to': 'File under', 'h5-assignee-send': 'Send', 'h5-assignee-save': 'Save',
  'h5-steward': 'Steward', 'h5-steward-talk': 'Voice conversation', 'h5-steward-talk-end': 'End conversation', 'h5-steward-talk-now': 'Speak now', 'h5-steward-read-stop': 'Stop', 'h5-steward-read': 'Read the answer aloud after I speak', 'h5-steward-voice-listen': 'Try the voice',
  'h5-who-head': 'Who is working', 'h5-who-line': 'Who is working', 'h5-who-rest': 'Idle and stopped',
  'h5-steward-more': 'More', 'h5-steward-start': 'Start the steward', 'h5-steward-again': 'Start it again', 'h5-steward-retry': 'Try again', 'h5-steward-back': 'Back to the conversation',
  'h5-steward-setup-brief': 'Daily brief', 'h5-steward-setup-tidy': 'Rewrite asks and reports into the fixed format', 'h5-steward-brief-on': 'Daily brief', 'h5-steward-tidy': 'Rewrite asks and reports into the fixed format',
  'h5-steward-stop': 'Stop waking it', 'h5-steward-input': 'Message the steward', 'h5-steward-interrupt': 'Stop', 'h5-desk-steward-chip': 'To the steward', 'h5-desk-ask-steward': 'Ask the steward instead', 'action:settings': 'Settings',
  'h5-attention-send-now': 'Send now', 'action:edit': 'Edit', 'action:open': 'Open', 'action:up': 'Move up', 'action:down': 'Move down', 'action:remove': 'Remove',
  'h5-backend-switch-go': 'Switch', 'h5-workflow-open': 'Open', 'action:attention': 'Attention', 'action:confirm': 'Confirm',
  'action:paste': 'Paste', 'action:all': 'All', 'action:reload': 'Reload', 'action:deleted': 'Deleted', 'action:clear': 'Clear',
  'action:draft': 'Draft keyboard', 'action:keyboard': 'Terminal keyboard', 'action:fill': 'Fill', 'action:send': 'Send', 'action:check': 'Check', 'action:grade': 'Grade the word', 'action:width': 'Wide terminal', 'action:maximize': 'Maximize column',
};

// Names written for reading; they win over LABELS and are shown without the part of the page before them.
export const NAMES = {
  'h5-cal-views': 'Calendar views', 'h5-attention-view': 'T-Attention view', 'h5-usage-unused-more': 'Show all unused controls',
  'h5-line-translate': 'Translate and send', 'h5-translate-button': 'Translate and send', 'h5-translate-send': 'Send', 'h5-cycle': 'Recent sessions',
  'h5-commands': 'Saved commands', 'h5-more-commands': 'Saved commands', 'h5-more': 'More tools', 'h5-voice': 'Voice input', 'h5-image': 'Upload image or file',
  'h5-design': 'Docs', 'h5-more-docs': 'Docs', 'h5-attention': 'Attention',
  'action:keyboard': 'Terminal keyboard', 'action:draft': 'Draft keyboard', 'action:more': 'More', 'action:width': 'Wide terminal', 'action:maximize': 'Maximize column',
  'h5-paste-text': 'Paste text', 'h5-add-menu-command': 'Saved command', 'h5-add-menu-key': 'Key combination', 'h5-add-row': 'Add to a list', 'h5-add-menu-edit': 'Edit before sending',
  'h5-term-width': 'Wide terminal', 'h5-header-new-session': 'New session', 'h5-header-more': 'More (header)', 'h5-refresh': 'Refresh the page', 'h5-header-update': 'Update', 'h5-update': 'Update',
  'h5-sidebar-toggle': 'Fold the task list', 'h5-open-tasks': 'Tasks',
  'h5-nav-sessions': 'Sessions', 'h5-nav-columns': 'Columns', 'h5-nav-attention': 'Attention', 'h5-nav-maps': 'Mind maps', 'h5-nav-settings': 'Settings',
  'h5-bnav-sessions': 'Sessions', 'h5-bnav-attention': 'Attention', 'h5-bnav-maps': 'Mind maps', 'h5-bnav-settings': 'Settings',
  'h5-task-item': 'Open a task', 'h5-terminal-main': 'Open a session', 'h5-task-more': 'Task actions', 'h5-terminal-more': 'Session actions', 'h5-task-add': 'New session',
  'h5-add-task': 'New task', 'h5-task-list-more': 'List options', 'h5-expand-all': 'Expand all', 'h5-collapse-all': 'Collapse all', 'h5-task-tag': 'Device tag',
  'h5-close-tasks': 'Close the task list', 'h5-menu-action': 'Menu action', 'h5-term-menu-cancel': 'Cancel',
  'h5-attention-open': 'Open session', 'h5-attention-check': 'Mark done', 'h5-attention-details': 'Details', 'h5-attention-fold': 'Fold', 'h5-attention-action': 'T-Attention action',
  'h5-attention-close': 'Close T-Attention', 'h5-attention-add': 'Add task', 'h5-attention-jump': 'Go to the session',
  'h5-new-task-create': 'Create task', 'h5-new-task-cancel': 'Cancel', 'h5-close-settings': 'Close Settings',
};
// Every English word the names are made of, for the test of their Chinese.
export const words = () => [...Object.values(LABELS), ...Object.values(NAMES), ...AREAS.map(([, area]) => area), ...PER_OBJECT.flatMap(([, name]) => name.split(': ')), ...FAMILIES.flatMap(([, name]) => name.split(': ')),
  ...Object.values(SUFFIXES), ...Object.values(ROLES), ...Object.values(DATA_PREFIXES)];

// The part of the page a control belongs to, by the start of its key: it is said before the control's own label ("Editor: Save").
const AREAS = [
  [/^h5-(tasklink|header-links)/, 'Links'],
  [/^h5-(access|authenticator|passkey)/, 'Sign-in'], [/^h5-(backend|claude-code|claude-chat-limit)/, 'Agents'], [/^h5-(all-apps|app-|apps-|phone-apps)/, 'Apps'], [/^h5-android/, 'Android app'], [/^h5-iphone/, 'iPhone app'],
  [/^h5-(attention|assignee|desk|guide|browser-request|needs|steward)/, 'T-Attention'], [/^h5-cal/, 'Calendar'], [/^h5-(browser|site-)/, 'Browser'], [/^h5-workflow|^h5-browser-workflows/, 'Workflows'], [/^h5-chat/, 'Chat'], [/^h5-clip/, 'Clipboard'],
  [/^h5-command/, 'Search'], [/^h5-(design|file-|files-)/, 'Docs'], [/^h5-viewer/, 'Picture viewer'], [/^h5-editor/, 'Editor'], [/^h5-(engine-proxy|subscription)/, 'Engine proxy'],
  [/^h5-(engine|info-|devices-|shown-device|link-|peer-fs|linked-|sign-in)/, 'Devices'], [/^h5-learn/, 'Learn'], [/^h5-listen/, 'Listen'], [/^h5-study/, 'Study'], [/^h5-mail/, 'Mail'], [/^h5-news/, 'News'],
  [/^h5-(market|plugin|catalog|device-plugin)/, 'Plugins'], [/^h5-mesh/, 'Private network'], [/^h5-mind|^mm-/, 'Mind maps'], [/^h5-(tg-|notify)/, 'Notifications'], [/^h5-pairing/, 'Pairing'], [/^h5-proto/, 'Prototypes'],
  [/^h5-(restart)/, 'Restart'], [/^h5-shared-rules/, 'Shared rules'], [/^h5-(task|terminal|recent|switcher|archived|new-task|term-menu)/, 'Tasks'], [/^h5-(tr-)/, 'Translator'], [/^h5-vi-/, 'Voice input'],
  [/^h5-(memor)/, 'Memories'], [/^h5-usage/, 'Usage'], [/^h5-(update|version)/, 'Update'], [/^h5-(upload|clipboard|open-link|add-menu)/, 'Terminal'], [/^h5-notice/, 'Notice'], [/^h5-vscode/, 'VS Code'],
];
// Keys that hold the id of one object: one name for all of them, and one row (the recorder cuts the id too, `NAMED_TAIL`).
export const PER_OBJECT = [
  ['h5-proto-row-', 'Prototypes: Open a prototype'], ['h5-proto-reply-send-', 'Prototypes: Send a reply'], ['h5-proto-layer-', 'Prototypes: Layer'], ['h5-clip-device-', 'Clipboard: Device filter'],
  ['h5-wanted-skill-', 'Browser: Wanted skill'], ['h5-settings-result-', 'Settings: Search result'], ['h5-agent-skill-install-', 'Agents: Install a skill'], ['h5-agent-skill-', 'Agents: Skill'],
  ['h5-plugin-login-', 'Plugins: Sign in'], ['h5-notify-mode-', 'Notifications: Mode'], ['h5-plugin-enabled-', 'Plugins: Switch a plugin'],
];
// Ids built from a fixed set (a tab, a range, a kind).
const FAMILIES = [
  [/^h5-settings-tab-/, 'Settings: Tab'], [/^h5-(tab|plugins-tab)-/, 'Tab'], [/^h5-attention-move-/, 'T-Attention: Move'], [/^h5-attention-widget-/, 'T-Attention: Desktop window'],
  [/^h5-editor-quick-/, 'Editor: Go to file'], [/^h5-guide-close-/, 'T-Attention: Close the guide'], [/^h5-learn-grade-/, 'Learn: Grade'], [/^h5-learn-listen-range-/, 'Listen: Range'],
  [/^h5-memories-kind-/, 'Memories: Kind filter'], [/^h5-new-backend-/, 'Agents: New backend'], [/^h5-proto-arrange-/, 'Prototypes: Arrange'], [/^h5-proto-device-/, 'Prototypes: Device'],
  [/^h5-proto-style-/, 'Prototypes: Clear a style'], [/^h5-proto-zoom-/, 'Prototypes: Zoom'], [/^h5-usage-layout-/, 'Usage: Layout'], [/^h5-usage-range-/, 'Usage: Range'],
];
// An id of a shared control: `<its base>-<what it does>`.
const SUFFIXES = { cancel: 'Cancel', confirm: 'Confirm', copy: 'Copy', save: 'Save', clear: 'Clear', close: 'Close', enabled: 'Switch', settings: 'Settings', test: 'Test', new: 'New code', open: 'Open', pair: 'Pair', input: 'Field' };
const KEY_LABELS = { Escape: 'Esc', ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', ArrowUp: 'Up arrow', ArrowDown: 'Down arrow', PageUp: 'Page up', PageDown: 'Page down', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' };
const ROLES = { button: 'Button', tab: 'Tab', option: 'Option', menuitem: 'Menu item', menuitemradio: 'Menu item', menuitemcheckbox: 'Menu item', checkbox: 'Checkbox', radio: 'Option', switch: 'Switch', link: 'Link' };
const DATA_PREFIXES = { view: 'View', filter: 'Filter', group: 'Group', cols: 'Columns' };

// `h5-proto-row-pr-abc` -> `h5-proto-row-*`: the key a row of the lists is counted under (events recorded before the recorder cut the id).
export function groupKey(key) {
  const found = PER_OBJECT.find(([prefix]) => String(key).startsWith(prefix) && key.length > prefix.length);
  return found ? `${found[0]}*` : cleanId(key) || key;
}
// An unknown key in a readable form: `h5-some-new-thing` -> "Some new thing".
export function tidy(key) {
  const words = String(key).replace(/^(h5|mm)-/, '').replace(/[*#]/g, '').replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(key);
}
const areaOf = key => { const found = AREAS.find(([pattern]) => pattern.test(key)); return found ? found[1] : null; };

// The English parts of a key's name ([part of the page or null, what it is]), or null for a key without a name. `apps` maps an app id to its
// title (the rail's and the bottom bar's items are `h5-nav-<id>` and `h5-bnav-<id>`).
export function partsOf(raw, apps = {}) {
  const key = groupKey(raw);
  if (Object.hasOwn(NAMES, key)) return [null, NAMES[key]];
  const object = PER_OBJECT.find(([prefix]) => key === `${prefix}*`);
  if (object) return object[1].split(': ');
  const nav = /^h5-b?nav-([a-z-]+)$/.exec(key);
  if (nav && apps[nav[1]]) return [null, apps[nav[1]]];
  if (Object.hasOwn(LABELS, key)) { const area = areaOf(key); return [area && area !== LABELS[key] ? area : null, LABELS[key]]; }
  const family = FAMILIES.find(([pattern]) => pattern.test(key));
  if (family) { const parts = family[1].split(': '); return parts.length > 1 ? parts : [null, parts[0]]; }
  const [prefix, rest] = key.split(':');
  if (rest && (prefix === 'key' || prefix === 'mod')) return [null, `${KEY_LABELS[rest] || rest} key`];
  if (rest && prefix === 'shortcut') return [null, rest === 'ctrl-c' ? 'Ctrl+C' : rest];
  if (rest && DATA_PREFIXES[prefix]) return [DATA_PREFIXES[prefix], tidy(rest)];
  return null;
}

// The name shown for a key, translated by `t`.
export function controlName(raw, t, apps = {}) {
  const join = (area, what) => (area ? `${t(area)}: ${t(what)}` : t(what));
  const parts = partsOf(raw, apps);
  if (parts) return join(parts[0], parts[1]);
  const key = groupKey(raw);
  const [container, role] = key.split('/');
  if (role && ROLES[role]) {
    const inside = partsOf(container, apps);
    return `${inside ? join(inside[0], inside[1]) : join(areaOf(container), tidy(container))}: ${t(ROLES[role])}`;
  }
  const suffix = /^(.*)-([a-z]+)$/.exec(key);
  if (suffix && SUFFIXES[suffix[2]]) return `${tidy(suffix[1])}: ${t(SUFFIXES[suffix[2]])}`;
  if (ROLES[key]) return t(ROLES[key]);
  return tidy(key);
}
