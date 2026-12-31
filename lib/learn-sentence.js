// Which text is an English sentence and which is Chinese to say in English ("English learning mode" in docs/design/claude-chat-page.md). Pure and
// shared: the server (services/learn-writing.js) decides with it, and the page bundle imports it, so both draw the same line.

const LINK = /\b(?:https?:\/\/|www\.)\S+/gi;
const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]+/;
const IDEOGRAPH = /[\u3400-\u9fff\uf900-\ufaff]/;
const WORD_TOKEN = /^[A-Za-z]+(?:['\u2019-][A-Za-z]+)*$/;
const COMMAND = /^\s*(?:git|npm|npx|yarn|pnpm|cd|ls|rm|cp|mv|grep|curl|docker|kubectl|pip3?|cargo|brew|ssh|chmod|sudo|tcli|pm2|gh|mkdir)\s+\S/;
const PROSE = /\b(?:the|a|an|is|are|this|that|it|to|please|not|my|me|you|i|can|why|how|when)\b/i;
const CODE_LINE = /^\s*(?:(?:const|let|var|function|import|export|return)\b.*[=(;{]|[$>#]\s)|[;{}]\s*$|=>/;

// Text that is code, a command or a link rather than an English sentence: braces, two or more semicolons, an arrow or a shell operator, a fence, a
// slash command, a prompt sign at the start, or more than one character in seven that is a symbol outside ordinary sentence punctuation.
function codeLike(text) {
  if (/[{}]/.test(text) || (text.match(/;/g) || []).length >= 2) return true;
  if (/=>|&&|\|\||```|<\/|::|\$\(/.test(text)) return true;
  if (/^\s*(?:[/$#>]|\w+\s*=\s)/.test(text)) return true;
  const symbols = (text.replace(LINK, '').match(/[^A-Za-z0-9\s.,!?'"\u2019()\-:]/g) || []).length;
  return symbols * 7 > text.length;
}

// The words of a text without its code: fenced and inline code and links left out.
const prose = text => String(text).replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/`[^`\n]*`/g, ' ').replace(LINK, ' ');

function hasEnglishSentence(text) {
  const lines = prose(text).split('\n').filter(line => !CODE_LINE.test(line) && !(COMMAND.test(line) && !PROSE.test(line)) && !(codeLike(line) && !PROSE.test(line)));
  // At least three English words in one stretch: Chinese with a few English names in it is not an English sentence.
  return lines.join(' ').split(CJK).some(part => part.split(/\s+/)
    .map(token => token.replace(/^[("'\u201c\u2018[]+|[)"'\u201d\u2019\].,!?:;]+$/g, '')).filter(token => WORD_TOKEN.test(token)).length >= 3);
}

// A message written in Chinese: it has Chinese characters outside code and no English sentence. It is said in English instead of checked.
const needsTranslation = text => IDEOGRAPH.test(prose(text)) && !hasEnglishSentence(text);

module.exports = { codeLike, hasEnglishSentence, needsTranslation };
