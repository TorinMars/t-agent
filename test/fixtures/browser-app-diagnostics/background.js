// The fixture of test/browser-app-diagnostics-electron.test.js: made-up values only.
console.log('ta-diag plain log for plain@example.com');
console.info('ta-diag info line');
console.warn('ta-diag warning for bob@example.com at https://bank.example.com/accounts/list?session=abc123#frag');
console.error('ta-diag error line');
setTimeout(() => { throw new Error('ta-diag boom'); }, 500);
// An interface this browser does not have: the worker fails on it.
setTimeout(() => { chrome.sidePanel.open({ windowId: 1 }); }, 700);
// A call the browser refuses.
setTimeout(() => { chrome.tabs.create({ url: 'file:///Users/somebody/private/notes.txt' }).catch(error => console.warn(`ta-diag refused: ${error.message}`)); }, 900);
