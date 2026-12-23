// Text read from the page by the browser scripts. Not a test itself: the name stays outside the `test-*-browser.cjs` pattern of npm test.
// In the Chinese UI the person's own words carry an invisible mark (U+2063, I18n.keep) in text and in attributes; a test compares what is seen.
const unmarked = value => String(value ?? '').replace(/\u2063/g, '');

module.exports = { unmarked };
