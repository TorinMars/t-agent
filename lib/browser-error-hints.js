// The next step for each error code `tcli browser` can meet ("Errors with a next step" in docs/design/browser-extension.md): the CLI prints it as
// a `hint:` line under the error, and `--json` adds it to the error as `hint`. One table, so a new code gets its hint here; test/browser-error-hints.test.js
// collects the codes the extension, the bridge, the recordings, the relay and tcli can answer and fails when one has none. Node built-ins only.
const HINTS = Object.freeze({
  // The connection to the browser (services/browser-bridge.js)
  BROWSER_NOT_CONNECTED: 'Ask the person to open Chrome with the T-Agent extension (or pair it in Settings > Apps and plugins > Browser extension); check with: tcli browser status',
  BROWSER_TIMEOUT: 'Try once more; for a slow page give it longer with --timeout MS (for example --timeout 60000)',
  BROWSER_NOT_FOUND: 'List the paired browsers with: tcli browser status, and pass one of their ids to --browser',
  METHOD_NOT_ALLOWED: 'This T-Agent does not know the command: tcli and T-Agent should come from the same install; update T-Agent',
  UNKNOWN_METHOD: 'The extension is older than T-Agent: ask the person to reload it in chrome://extensions, then check with: tcli browser status',
  EXTENSION_ERROR: 'Try once more; if it repeats, ask the person to reload the extension in chrome://extensions',
  PAIR_CODE_INVALID: 'Make a new pairing code in Settings > Apps and plugins > Browser extension and enter it within 5 minutes',
  INVALID_NAME: 'Use a name of 1 to 60 characters on one line',
  TOO_MANY_BROWSERS: 'Remove a paired browser in Settings > Apps and plugins > Browser extension first',
  // Answers of the extension (extensions/chrome/)
  TAB_NOT_ALLOWED: 'Use a tab T-Agent opened (tcli browser tabs, or tcli browser open <url>), or ask the person to hand this tab over with the extension button',
  TAB_NOT_SCRIPTABLE: 'Only http and https pages can be driven (not chrome://, file or Web Store pages): open an http(s) address',
  TAB_NOT_FOUND: 'The tab is gone: list the usable tabs with: tcli browser tabs, or open a new one with: tcli browser open <url>',
  TAB_RELEASED: 'Open a new tab with tcli browser open <url>, or ask the person to hand the tab over with the extension button.',
  TAB_AMBIGUOUS: 'Several T-Agent tabs are open and no tab was named: list them with tcli browser tabs and pass one with --tab T (or the tab argument of close and go)',
  TAB_NOT_CLOSED: 'The page stayed open (it may ask to confirm leaving): look with tcli browser dialog status and answer with tcli browser dialog accept, or ask the person to close it in Chrome',
  REF_NOT_FOUND: 'The page changed since the last snapshot: take a new one (tcli browser snapshot) and use its refs',
  ELEMENT_NOT_FOUND: 'Nothing matches the target: look with tcli browser snapshot (or query <selector>), or wait for it with: tcli browser wait --selector S',
  ELEMENT_NOT_INTERACTABLE: 'The element is hidden, disabled, covered or not editable: scroll to it (tcli browser scroll <target>) or close the dialog in front of it, then take a new snapshot and try again',
  REQUEST_NOT_FOUND: 'List the captured requests with: tcli browser net list, and use one of their req_id values',
  DEBUGGER_BUSY: 'DevTools (or another debugger) is open on this tab: ask the person to close DevTools there, then try again',
  NO_DIALOG: 'No JavaScript dialog is open on this tab: check with tcli browser dialog status; if the page does not respond, ask the person to look at the tab in Chrome',
  NOT_CAPTURING: 'Nothing is capturing on this tab: start it first (tcli browser net start, or record start); for a recording id see: tcli browser record list',
  BAD_PARAMS: 'Check the options of the command: tcli browser help',
  EVAL_FAILED: 'The page script threw or the request failed: check the expression or the URL, and the page console (tcli browser console)',
  TIMEOUT: 'The page did not get there in time: retry with a longer --timeout MS, or look at the page with tcli browser shot or snapshot',
  INTERNAL: 'Try once more; if it repeats, ask the person to reload the extension in chrome://extensions',
  // Handover to a session, sites, Stop and downloads (extension 1.1.0)
  TAB_HANDED_TO_OTHER: 'Use a tab of your own (tcli browser open <url>), or ask the person to hand this page to your session in the T-Agent side panel',
  SITE_NOT_ALLOWED: 'Do not retry in a loop. Tell the person and wait; they decide in the T-Agent side panel.',
  STOPPED_BY_USER: 'Do not retry. Ask what to do next; browser commands work again when the person resumes.',
  // Risky actions that wait for the person (extension 1.2.0)
  ACTION_DENIED: 'Say what you wanted to do and why; do not look for another way to the same result.',
  ACTION_TIMEOUT: 'Say what you wanted to do and why; do not look for another way to the same result.',
  // Answers of T-Agent Browser, the app (main/bridge-commands.js of t-browser, item 2.2)
  NOT_SUPPORTED_BY_APP: 'T-Agent Browser does not do this yet: use another command, or send it to the Chrome extension (list the browsers with tcli browser status, pass one with --browser)',
  WAITING_FOR_USER: 'Wait for the command that is waiting; send nothing more to this tab until it has answered',
  TARGET_CHANGED: 'Take a new snapshot; if the action is still needed send it again (the person is asked again)',
  EXPECT_MISMATCH: 'Nothing was clicked: the message says what is at that point; take a new snapshot or a shot, then click a ref or fix --expect-text',
  // Never a tcli error: the side panel's own message when the server cannot answer the extension's requests.
  UNSUPPORTED: 'This T-Agent is older than the browser extension for this; the person can update T-Agent.',
  DOWNLOAD_NOT_FOUND: "List this session's downloads with: tcli browser download list",
  DOWNLOAD_NOT_READY: 'Wait for it with: tcli browser download wait, then get it again',
  // Recordings (services/browser-recordings.js, lib/browser-recording-query.js)
  BAD_RECORDING_ID: 'Recording ids look like rec_...: list them with: tcli browser record list',
  RECORDING_NOT_FOUND: 'List the recordings with: tcli browser record list (they are kept for 14 days)',
  BAD_ITEMS: 'The extension sent a broken batch: ask the person to reload the extension in chrome://extensions',
  FRAME_NOT_FOUND: 'The picture is gone (removed, or past the limit): export again, or record again with --frames',
  BAD_FILTER: 'Check the filter values in: tcli browser help record',
  // The browser of a linked computer (services/browser-remote-client.js, routes/browser-remote.js)
  REMOTE_UNREACHABLE: 'Do not switch browsers on your own. Tell the person; they check that the other computer and its link are online (tcli browser status)',
  REMOTE_NOT_ALLOWED: 'Tell the person: only they can turn it on, on that computer’s own page. Do not try another way',
  REMOTE_OLDER: 'Tell the person to update T-Agent (and T-Agent Browser) on that computer',
  REMOTE_LOST: 'The action may have happened: look at the page (tcli browser snapshot) before you send it again',
  REMOTE_UNSUPPORTED: 'Use a browser of this computer for this (pass its id from tcli browser status with --browser), or do it without this command',
  REMOTE_UNKNOWN_COMPUTER: 'Tell the person to unlink the two computers and link them again',
  PERSON_ONLY: 'Only the person changes this, on the computer’s own settings page: tell them',
  LINKED_ONLY: 'Tell the person to check the link between the two computers',
  // The relay (routes/browser-ext.js) and tcli itself (scripts/tcli.js)
  TCLI_AUTH_REQUIRED: 'Run tcli inside a T-Agent terminal, where TA_HOOK_URL and TA_HOOK_TOKEN are set',
  TCLI_AUTH_INVALID: 'The terminal token is not valid (its terminal was deleted or restarted?): run the command in a current T-Agent terminal, or make a long program a scheduled task',
  TCLI_GRANT_INVALID: 'This scheduled task authorization is not known here: the scheduled task may have been deleted; check it in T-Attention',
  TCLI_GRANT_REVOKED: 'The authorization of this scheduled task was revoked: open the task in T-Attention and use Issue a new one in Permissions',
  TCLI_GRANT_SCOPE: 'This scheduled task is not allowed to use this: allow it in the Permissions of the task in T-Attention',
  UNKNOWN_ROUTE: 'This T-Agent is older than tcli: update T-Agent',
  WAIT_NOT_FOUND: 'The waiting command is gone (answered long ago, or T-Agent restarted): take a new snapshot to see what happened before sending it again',
  TOO_LARGE: 'Send less: a smaller --file for eval, or a smaller -d body for fetch',
  BAD_JSON: 'tcli sent a request T-Agent could not read: update T-Agent',
  INTERNAL_ERROR: 'T-Agent failed: try once more; if it repeats, tell the person',
  NETWORK: 'T-Agent cannot be reached: tell the person it may not be running (never start it yourself)',
  // The T-Agent Browser app pairing (routes/browser-ext.js, services/browser-bridge.js)
  PAIRING_FILE_UNAVAILABLE: 'This T-Agent has no data folder for the pairing file: tell the person; the app cannot be paired with this T-Agent until it has one',
  UNAUTHORIZED: 'T-Agent does not know this T-Agent Browser any more: tell the person to pair it again (Window menu, T-Agent Connection)',
  LOCAL_ONLY: 'This works only on the computer where T-Agent runs: do it there, or ask the person to',
  // Workflows (lib/browser-workflow-run.js, services/browser-workflows.js)
  WORKFLOW_NOT_FOUND: 'List the workflows with: tcli browser workflow list',
  BAD_WORKFLOW_ID: 'List the workflows with: tcli browser workflow list',
  INVALID_WORKFLOW: 'Fix the fields the message names and save again; the format is: tcli browser workflow schema',
  WORKFLOW_TOO_LARGE: 'Record a shorter task, or split it into two workflows',
  WORKFLOW_HAS_SECRET: 'Replace the value with an input ({{name}}) or a manual step, then save again. Do not try to get around it.',
  WORKFLOW_LIMIT: 'Remove one the person no longer needs (ask first): tcli browser workflow rm <id> --yes',
  WORKFLOW_RECORDING_EMPTY: 'Check what it holds with: tcli browser record items <id> --kind click,input,key,nav; try --source all',
  WORKFLOW_VAR_MISSING: 'Give them with --var name=value; see the inputs with: tcli browser workflow show <id>',
  WORKFLOW_TARGET_NOT_FOUND: 'The page changed since it was recorded and nothing was guessed. Read the page below; do the steps left only if you are sure what they mean, and tell the person what changed.',
  WORKFLOW_TARGET_AMBIGUOUS: 'Nothing was clicked. Look at the page below and choose only if the right one is certain; else ask the person.',
  WORKFLOW_TARGET_UNSURE: 'Nothing was clicked. Read the page below; if you are sure which element it is, act on it yourself and say so.',
  WORKFLOW_PAGE_CHANGED: 'The site did not go where the recording went (a sign-in or an error page?). Look at the page; do not repeat the step.',
  WORKFLOW_WAIT_TIMEOUT: 'Look at the page with tcli browser snapshot; the action before it may not have worked.',
  WORKFLOW_NEEDS_PERSON: 'Ask the person to do this step in the page, then continue with --from <next step>. Never type a secret for them.',
  WORKFLOW_RUN_NOT_FOUND: 'Start the run again with: tcli browser workflow run <id>',
});

const hintFor = code => (typeof code === 'string' && Object.prototype.hasOwnProperty.call(HINTS, code) ? HINTS[code] : null);

module.exports = { HINTS, hintFor };
