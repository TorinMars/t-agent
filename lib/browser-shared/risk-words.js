// The word lists of the risk classifier ("Risky actions: the classifier" in docs/design/browser-permissions.md).
// Chinese words are written as \u escapes: no Chinese character may appear in this file (test/i18n.test.js).
// `words`: English words, matched as whole words (a space matches any run of whitespace).
// `phrases`: regular expressions in English, matched between word boundaries.
// `links`: the words that also count at the start of a plain link's label (`link: true` of wordKind).
// `cjk`: Chinese words, matched as substrings (escaped on purpose, see above).
export const WORDS = Object.freeze({
  pay: Object.freeze({
    words: ['pay', 'buy', 'purchase', 'checkout', 'check out', 'donate', 'subscribe', 'transfer', 'withdraw', 'confirm', 'top up', 'add funds', 'send money', 'order now', 'submit order'],
    phrases: ['place (?:your |the )?order', 'complete (?:your |the )?(?:order|purchase)'],
    links: ['pay', 'buy', 'purchase', 'checkout', 'donate', 'subscribe'],
    cjk: ['\u652f\u4ed8', '\u4ed8\u6b3e', '\u8d2d\u4e70', '\u4e0b\u5355', '\u7ed3\u7b97', '\u8f6c\u8d26', '\u786e\u8ba4', '\u8ba2\u9605', '\u5145\u503c', '\u63d0\u73b0'],
  }),
  delete: Object.freeze({
    words: ['delete', 'remove', 'discard', 'erase', 'destroy', 'revoke', 'unsubscribe', 'deactivate', 'clear all'],
    phrases: ['cancel (?:my |the |this )?(?:order|subscription|plan|booking)', 'empty (?:the )?(?:trash|bin)', 'close (?:my |the )?account'],
    links: ['delete', 'remove', 'discard', 'unsubscribe'],
    cjk: ['\u5220\u9664', '\u79fb\u9664', '\u4e22\u5f03', '\u6e05\u7a7a', '\u6ce8\u9500', '\u64a4\u9500', '\u9000\u8ba2', '\u53d6\u6d88\u8ba2\u5355'],
  }),
  send: Object.freeze({
    words: ['send', 'submit', 'post', 'publish', 'reply', 'share', 'invite', 'forward'],
    phrases: [],
    links: ['send', 'publish', 'reply'],
    cjk: ['\u53d1\u9001', '\u63d0\u4ea4', '\u53d1\u5e03', '\u53d1\u8868', '\u56de\u590d', '\u8f6c\u53d1', '\u5206\u4eab', '\u9080\u8bf7'],
  }),
  download: Object.freeze({
    words: ['download', 'save as'],
    phrases: [],
    links: ['download'],
    cjk: ['\u4e0b\u8f7d', '\u53e6\u5b58\u4e3a'],
  }),
});
export const SEARCH_WORDS = Object.freeze({ words: ['search', 'find', 'filter', 'query', 'lookup'], cjk: ['\u641c\u7d22', '\u67e5\u627e', '\u7b5b\u9009'] });
export const DOWNLOAD_EXTENSIONS = Object.freeze(['pdf', 'zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'csv', 'tsv', 'xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx', 'dmg', 'pkg', 'exe', 'msi', 'apk', 'iso', 'bin']);
