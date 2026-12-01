// A small TextMate grammar interpreter for the tests of plugins/vscode/t-agent-vscode (test/vscode-proto-grammar.test.js).
// It is NOT vscode-textmate: it runs the rules with JavaScript regular expressions, so it only works for grammars written in the part of the
// Oniguruma syntax that JavaScript shares (no \h, no possessive quantifiers, no \G, no inline flags). That is on purpose a rule of the proto grammar,
// and this test is what keeps it true. Supported: match, begin / end, name, captures / beginCaptures / endCaptures (also with `patterns` of their
// own), nested patterns, includes of `#repository` names and `$self`. Not supported: applyEndPatternLast, contentName, injections, backreferences in end.
// The end pattern wins a tie with the patterns of its rule, like in vscode-textmate. Line by line, with a rule stack kept between lines.
'use strict';

const flags = 'gd';

function compile(source) { return new RegExp(source, flags); }

function createTokenizer(grammar) {
  const cache = new Map();
  const regex = source => {
    if (!cache.has(source)) cache.set(source, compile(source));
    return cache.get(source);
  };
  const resolve = (list, out = []) => {
    for (const rule of list || []) {
      if (rule.include) {
        const target = rule.include === '$self' ? { patterns: grammar.patterns } : grammar.repository[rule.include.replace(/^#/, '')];
        if (!target) throw new Error(`unknown include ${rule.include}`);
        if (target.match || target.begin) out.push(target);
        else resolve(target.patterns, out);
      } else out.push(rule);
    }
    return out;
  };

  // The earliest match of the rules (and of the end pattern of the top frame) at or after `pos` in `line`.
  function search(rules, end, line, pos) {
    let best = null;
    if (end) {
      const re = regex(end);
      re.lastIndex = pos;
      const m = re.exec(line);
      if (m) best = { m, rule: null };
    }
    for (const rule of rules) {
      const re = regex(rule.match || rule.begin);
      re.lastIndex = pos;
      const m = re.exec(line);
      if (m && (!best || m.index < best.m.index)) best = { m, rule };
    }
    return best;
  }

  function emit(tokens, text, scopes) { if (text) tokens.push({ text, scopes: scopes.slice() }); }

  // Splits [from, to) of a matched rule into the text between captures and the captures themselves.
  function paint(tokens, line, m, captures, scopes, ruleName) {
    const inner = ruleName ? [...scopes, ruleName] : scopes;
    const from = m.index;
    const to = m.index + m[0].length;
    const groups = captures ? Object.keys(captures).map(Number).filter(n => m.indices[n] && m.indices[n][1] > m.indices[n][0]).sort((a, b) => m.indices[a][0] - m.indices[b][0] || a - b) : [];
    let at = from;
    for (const n of groups) {
      const [s, e] = m.indices[n];
      if (s < at) continue; // nested capture inside an earlier one: the earlier one is tokenized with its patterns
      emit(tokens, line.slice(at, s), inner);
      const cap = captures[n];
      const capScopes = cap.name ? [...inner, cap.name] : inner;
      if (cap.patterns) {
        const sub = tokenizeSlice(line.slice(s, e), resolve(cap.patterns), capScopes);
        tokens.push(...sub);
      } else emit(tokens, line.slice(s, e), capScopes);
      at = e;
    }
    emit(tokens, line.slice(at, to), inner);
  }

  // A slice of a line with a fixed list of rules and no state (the `patterns` of a capture).
  function tokenizeSlice(text, rules, scopes) {
    const tokens = [];
    let pos = 0;
    while (pos < text.length) {
      const found = search(rules, null, text, pos);
      if (!found || !found.rule.match) { emit(tokens, text.slice(pos), scopes); break; }
      emit(tokens, text.slice(pos, found.m.index), scopes);
      paint(tokens, text, found.m, found.rule.captures, scopes, found.rule.name);
      pos = found.m.index + Math.max(found.m[0].length, 1);
      if (found.m[0].length === 0) emit(tokens, text.slice(found.m.index, pos), scopes);
    }
    return tokens;
  }

  // Tokenizes a whole text; returns [[{ text, scopes }]] per line.
  function tokenize(text) {
    const root = { scope: [grammar.scopeName], rules: resolve(grammar.patterns), end: null, rule: null };
    let stack = [root];
    const lines = [];
    for (const line of text.split('\n')) {
      const tokens = [];
      let pos = 0;
      let guard = 0;
      while (pos <= line.length) {
        if (pos === line.length && !(stack[stack.length - 1].end)) break;
        if (++guard > 5000) throw new Error(`tokenizer is looping on: ${line}`);
        const top = stack[stack.length - 1];
        const found = search(top.rules, top.end, line, pos);
        if (!found) { emit(tokens, line.slice(pos), top.scope); pos = line.length + 1; break; }
        emit(tokens, line.slice(pos, found.m.index), top.scope);
        const { m, rule } = found;
        if (!rule) { // the end of the top rule
          paint(tokens, line, m, top.rule.endCaptures || top.rule.captures, top.scope, null);
          stack.pop();
          pos = m.index + m[0].length;
          if (m[0].length === 0 && pos >= line.length) break; // a zero-width end at the end of the line
        } else if (rule.begin) {
          const parent = stack[stack.length - 1];
          const scope = rule.name ? [...parent.scope, rule.name] : parent.scope;
          paint(tokens, line, m, rule.beginCaptures || rule.captures, parent.scope, rule.name);
          stack.push({ scope, rules: resolve(rule.patterns), end: rule.end, rule });
          pos = m.index + m[0].length;
        } else {
          paint(tokens, line, m, rule.captures, top.scope, rule.name);
          pos = m.index + m[0].length;
          if (m[0].length === 0) pos += 1;
        }
      }
      lines.push(tokens);
    }
    return lines;
  }

  return { tokenize };
}

// Every regular expression string of a grammar (match, begin, end), with where it is.
function grammarRegexes(grammar) {
  const out = [];
  const walk = (node, where) => {
    if (Array.isArray(node)) { node.forEach((item, index) => walk(item, `${where}[${index}]`)); return; }
    if (!node || typeof node !== 'object') return;
    for (const key of ['match', 'begin', 'end']) if (typeof node[key] === 'string') out.push({ where: `${where}.${key}`, source: node[key] });
    for (const [key, value] of Object.entries(node)) if (['patterns', 'captures', 'beginCaptures', 'endCaptures', 'repository'].includes(key) || /^\d+$/.test(key)) walk(value, `${where}.${key}`);
    if (node.repository) for (const [key, value] of Object.entries(node.repository)) walk(value, `${where}.repository.${key}`);
  };
  walk(grammar, '$');
  const seen = new Set();
  return out.filter(item => (seen.has(item.where) ? false : seen.add(item.where)));
}

module.exports = { createTokenizer, grammarRegexes, compile };
