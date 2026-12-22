// A tolerant Java parser for "Go to Definition": declarations, and (when `bodies` is true) the statements and expressions inside them, with the
// source range of every name. It does not check the language; broken code gives a partial tree. It never throws and every loop moves forward.
//
// parse(text, { bodies }) -> { package, imports, types, lineStarts }
//   TypeDecl { kind, name, ns, ne, s, e, annotations, modifiers, typeParams, extends, implements, members, parent, anonymous, local }
//   Member   { kind: 'method'|'ctor'|'field'|'enumconst'|'component'|'type'|'init', name, ns, ne, type, params, typeParams, annotations, modifiers, body }
//   TypeRef  { parts: [{ name, s, e, args }], dims, annotations }   (`var` is a TypeRef with one part named var)
//   Expression { k: 'name'|'field'|'call'|'new'|'this'|'super'|'ref'|'lambda'|'cast'|'instanceof'|'literal'|'index'|'bin'|'cond'|'assign'|'switch'|'classlit'|'array'|'type' }
//   Statement  { k: 'local'|'block'|'expr'|'if'|'loop'|'for'|'foreach'|'try'|'switch'|'localtype'|'multi' }
'use strict';
const { tokenize, ID, NUMBER, STRING, CHAR, EOF } = require('./lexer');

const MODIFIERS = new Set(['public', 'protected', 'private', 'static', 'abstract', 'final', 'native', 'synchronized', 'transient', 'volatile', 'strictfp', 'default', 'sealed', 'non']);
const PRIMITIVES = new Set(['int', 'long', 'short', 'byte', 'char', 'boolean', 'float', 'double', 'void']);
const RESERVED = new Set(['abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null']);
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=']);
const BINARY = new Set(['||', '&&', '|', '^', '&', '==', '!=', '<', '>', '<=', '<<', '+', '-', '*', '/', '%']);
const MAX_DEPTH = 300;

function lineStartsOf(text) {
  const out = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

function parse(text, { bodies = true } = {}) {
  const tokens = tokenize(text);
  let pos = 0;
  let depth = 0;
  const unit = { package: '', imports: [], types: [], lineStarts: lineStartsOf(text) };

  const peek = (n = 0) => tokens[Math.min(pos + n, tokens.length - 1)];
  const is = (v, n = 0) => { const t = peek(n); return t.v === v && t.k !== STRING && t.k !== CHAR; };
  const atEnd = () => peek().k === EOF;
  const next = () => { const t = peek(); if (pos < tokens.length - 1) pos += 1; return t; };
  const eat = v => { if (is(v)) return next(); return null; };
  const isName = (n = 0) => { const t = peek(n); return t.k === ID && !RESERVED.has(t.v); };
  const lastEnd = () => (pos > 0 ? tokens[pos - 1].e : 0);

  // From an opening bracket to just after its partner.
  function skipBalanced() {
    let level = 0;
    do {
      const t = next();
      if (t.k === STRING || t.k === CHAR) continue;
      if (t.v === '(' || t.v === '{' || t.v === '[') level += 1;
      else if (t.v === ')' || t.v === '}' || t.v === ']') level -= 1;
    } while (level > 0 && !atEnd());
  }

  // ---------- names and types ----------
  function qualifiedName() {
    const parts = [];
    while (isName()) {
      const t = next();
      parts.push({ name: t.v, s: t.s, e: t.e, args: null });
      if (is('.') && peek(1).k === ID) next(); else break;
    }
    return parts;
  }

  function annotation(into) {
    next(); // @
    const parts = qualifiedName();
    const args = [];
    if (is('(')) {
      next();
      while (!atEnd() && !is(')')) {
        const before = pos;
        if (isName() && is('=', 1)) { next(); next(); }
        args.push(elementValue());
        eat(',');
        if (pos === before) next();
        if (is(';') || is('}')) break;
      }
      eat(')');
    }
    if (parts.length) into.push({ ref: { parts, dims: 0 }, name: parts[parts.length - 1].name, ns: parts[parts.length - 1].s, ne: parts[parts.length - 1].e, args });
  }

  function elementValue() {
    if (is('{')) {
      next();
      const items = [];
      while (!atEnd() && !is('}')) {
        const before = pos;
        items.push(elementValue());
        eat(',');
        if (pos === before) next();
        if (is(';') || is(')')) break;
      }
      eat('}');
      return { k: 'array', items };
    }
    if (is('@')) { const list = []; annotation(list); return { k: 'array', items: [] }; }
    return expression();
  }

  function modifiers() {
    const out = { annotations: [], modifiers: new Set() };
    for (;;) {
      if (is('@') && !is('interface', 1)) annotation(out.annotations);
      else if (peek().k === ID && MODIFIERS.has(peek().v)) {
        // `sealed`, `non-sealed` and `default` are words too; only take them before something a declaration can start with.
        if ((is('sealed') || is('non')) && !(peek(1).k === ID || is('-', 1) || is('@', 1))) break;
        if (is('default') && (is(':', 1) || is('->', 1))) break;
        if (is('non') && is('-', 1)) { next(); next(); next(); continue; }
        out.modifiers.add(next().v);
      } else break;
    }
    return out;
  }

  // <A, B extends C>
  function typeArguments() {
    const args = [];
    next(); // <
    while (!atEnd() && !is('>')) {
      const before = pos;
      while (is('@')) annotation([]);
      if (eat('?')) {
        const bound = (eat('extends') || eat('super')) ? type() : null;
        args.push(bound || { parts: [], dims: 0 });
      } else {
        const t = type();
        if (t) args.push(t);
      }
      while (eat('&')) type();
      if (!eat(',') && !is('>')) break;
      if (pos === before) break;
    }
    eat('>');
    return args;
  }

  // A type, or null (nothing consumed) when none starts here.
  function type() {
    const start = pos;
    const annotations = [];
    while (is('@') && !is('interface', 1)) annotation(annotations);
    const t = peek();
    if (t.k !== ID || (RESERVED.has(t.v) && !PRIMITIVES.has(t.v))) { pos = start; return null; }
    if (depth > MAX_DEPTH) return null;
    depth += 1;
    const ref = { parts: [], dims: 0, annotations };
    for (;;) {
      const name = next();
      const part = { name: name.v, s: name.s, e: name.e, args: null };
      ref.parts.push(part);
      if (is('<')) part.args = typeArguments();
      if (is('.') && (peek(1).k === ID && !RESERVED.has(peek(1).v) || is('@', 1))) {
        next();
        while (is('@')) annotation(annotations);
        continue;
      }
      break;
    }
    while (is('[') && is(']', 1) || (is('@') && !is('interface', 1))) {
      if (is('@')) { annotation(annotations); continue; }
      next(); next();
      ref.dims += 1;
    }
    depth -= 1;
    return ref;
  }

  function typeList() {
    const out = [];
    for (;;) {
      const t = type();
      if (!t) break;
      out.push(t);
      if (!eat(',')) break;
    }
    return out;
  }

  function typeParameters() {
    const out = [];
    if (!is('<')) return out;
    next();
    while (!atEnd() && !is('>')) {
      const before = pos;
      while (is('@')) annotation([]);
      if (isName()) {
        const name = next();
        const entry = { name: name.v, ns: name.s, ne: name.e, bound: null, bounds: [] };
        if (eat('extends')) {
          do { const b = type(); if (b) entry.bounds.push(b); } while (eat('&'));
          entry.bound = entry.bounds[0] || null;
        }
        out.push(entry);
      }
      eat(',');
      if (pos === before || is('{') || is(';') || is('(')) break;
    }
    eat('>');
    return out;
  }

  // ---------- declarations ----------
  const typeKeyword = () => {
    if (is('class') || is('interface') || is('enum')) return peek().v;
    if (is('@') && is('interface', 1)) return 'annotation';
    if (is('record') && isName(1) && (is('(', 2) || is('<', 2))) return 'record';
    return null;
  };

  function typeDeclaration(mods, parent, s) {
    const kind = typeKeyword();
    if (kind === 'annotation') next();
    next();
    if (!isName()) return null;
    const name = next();
    const decl = {
      kind, name: name.v, ns: name.s, ne: name.e, s, e: name.e, annotations: mods.annotations, modifiers: mods.modifiers,
      typeParams: typeParameters(), extends: [], implements: [], members: [], parent,
    };
    if (is('(') && kind === 'record') {
      next();
      for (const p of parameters()) decl.members.push({ kind: 'component', name: p.name, ns: p.ns, ne: p.ne, type: p.type, varargs: p.varargs, annotations: p.annotations, modifiers: new Set() });
    }
    for (;;) {
      if (eat('extends')) decl.extends = typeList();
      else if (eat('implements')) decl.implements = typeList();
      else if (eat('permits')) typeList();
      else break;
    }
    while (!atEnd() && !is('{') && !is('}') && !is(';')) next();
    if (is('{')) classBody(decl);
    decl.e = lastEnd();
    return decl;
  }

  function classBody(decl) {
    if (depth > MAX_DEPTH) { skipBalanced(); return; }
    depth += 1;
    next(); // {
    if (decl.kind === 'enum') enumConstants(decl);
    while (!atEnd() && !is('}')) {
      const before = pos;
      member(decl);
      if (pos === before) next();
    }
    eat('}');
    depth -= 1;
  }

  function enumConstants(decl) {
    while (!atEnd() && !is(';') && !is('}')) {
      const before = pos;
      const mods = modifiers();
      // A member after constants without the `;` (while typing) is left to member().
      if (!isName() || !(is('(', 1) || is(',', 1) || is('{', 1) || is(';', 1) || is('}', 1))) { pos = before; break; }
      const name = next();
      const constant = { kind: 'enumconst', name: name.v, ns: name.s, ne: name.e, type: null, args: [], annotations: mods.annotations, modifiers: new Set(['static']), decl: null };
      if (is('(')) constant.args = argumentList();
      if (is('{')) {
        constant.decl = anonymousType({ parts: [{ name: decl.name, s: name.s, e: name.s, args: null }], dims: 0 }, decl, name.s);
        classBody(constant.decl);
        constant.decl.e = lastEnd();
      }
      decl.members.push(constant);
      if (!eat(',')) break;
    }
    eat(';');
  }

  const anonymousType = (base, parent, s) => ({ kind: 'anonymous', name: '', ns: s, ne: s, s, e: s, annotations: [], modifiers: new Set(), typeParams: [], extends: [base], implements: [], members: [], parent });

  function parameters() {
    const out = [];
    while (!atEnd() && !is(')') && !is('{') && !is(';')) {
      const before = pos;
      const mods = modifiers();
      const t = type();
      while (is('@')) annotation(mods.annotations);
      const varargs = !!eat('...');
      if (t && isName()) {
        const name = next();
        while (is('[') && is(']', 1)) { next(); next(); t.dims += 1; }
        out.push({ name: name.v, ns: name.s, ne: name.e, type: t, varargs, annotations: mods.annotations });
      } else if (t && eat('this')) { /* receiver parameter */ }
      eat(',');
      if (pos === before) next();
    }
    eat(')');
    return out;
  }

  function methodBody(member) {
    if (!is('{')) { while (!atEnd() && !is(';') && !is('}') && !is('{')) { if (is('(')) skipBalanced(); else next(); } }
    if (is('{')) {
      if (bodies) member.body = block();
      else skipBalanced();
    } else eat(';');
  }

  function member(owner) {
    const s = peek().s;
    if (eat(';')) return;
    const mods = modifiers();
    if (is('{')) {
      const init = { kind: 'init', name: '', modifiers: mods.modifiers, annotations: [], body: null };
      methodBody(init);
      owner.members.push(init);
      return;
    }
    if (typeKeyword()) {
      const decl = typeDeclaration(mods, owner, s);
      if (decl) owner.members.push({ kind: 'type', name: decl.name, ns: decl.ns, ne: decl.ne, decl, modifiers: mods.modifiers, annotations: mods.annotations });
      return;
    }
    const typeParams = typeParameters();
    // A constructor: the type's own name followed by `(`, or by `{` for the compact form of a record.
    if (isName() && peek().v === owner.name && (is('(', 1) || (owner.kind === 'record' && is('{', 1)))) {
      const name = next();
      const ctor = { kind: 'ctor', name: name.v, ns: name.s, ne: name.e, type: null, params: [], typeParams, annotations: mods.annotations, modifiers: mods.modifiers, body: null };
      if (eat('(')) ctor.params = parameters();
      else {
        ctor.compact = true;
        ctor.params = owner.members.filter(m => m.kind === 'component').map(m => ({ name: m.name, ns: m.ns, ne: m.ne, type: m.type, varargs: m.varargs, annotations: [] }));
      }
      if (eat('throws')) typeList();
      methodBody(ctor);
      owner.members.push(ctor);
      return;
    }
    const t = type();
    if (!t) return;
    while (is('@')) annotation(mods.annotations);
    if (!isName()) return; // half typed: drop it
    let name = next();
    if (is('(')) {
      next();
      const method = { kind: 'method', name: name.v, ns: name.s, ne: name.e, type: t, params: parameters(), typeParams, annotations: mods.annotations, modifiers: mods.modifiers, body: null };
      while (is('[') && is(']', 1)) { next(); next(); t.dims += 1; }
      if (eat('throws')) method.throws = typeList();
      if (eat('default')) elementValue();
      // A declaration without a `;` yet must not swallow the next member.
      if (is('{') || is(';')) methodBody(method);
      owner.members.push(method);
      return;
    }
    for (;;) {
      const field = { kind: 'field', name: name.v, ns: name.s, ne: name.e, type: { ...t, dims: t.dims }, annotations: mods.annotations, modifiers: mods.modifiers, init: null };
      while (is('[') && is(']', 1)) { next(); next(); field.type.dims += 1; }
      if (eat('=')) field.init = variableInitializer();
      owner.members.push(field);
      if (is(',') && isName(1)) { next(); name = next(); continue; }
      break;
    }
    eat(';');
  }

  const variableInitializer = () => (is('{') ? elementValue() : expression());

  // ---------- statements ----------
  function block() {
    const node = { k: 'block', s: peek().s, e: 0, body: [] };
    if (depth > MAX_DEPTH) { skipBalanced(); node.e = lastEnd(); return node; }
    depth += 1;
    next(); // {
    while (!atEnd() && !is('}')) {
      // A member declaration with an access modifier cannot be inside a block: a `}` is missing while typing.
      if (is('public') || is('private') || is('protected')) break;
      const before = pos;
      const st = statement();
      if (st) node.body.push(st);
      if (pos === before) next();
    }
    eat('}');
    node.e = lastEnd();
    depth -= 1;
    return node;
  }

  // `Type name` followed by = ; , : [ : a local variable declaration. Returns null (nothing consumed) otherwise.
  function localDeclaration() {
    const start = pos;
    const mods = modifiers();
    const t = type();
    if (t && isName() && (is('=', 1) || is(';', 1) || is(',', 1) || is(':', 1) || is('[', 1) || is(')', 1) || mods.modifiers.has('final') || peek(1).k === EOF || is('}', 1))) {
      const node = { k: 'local', type: t, vars: [], annotations: mods.annotations };
      for (;;) {
        const name = next();
        const v = { name: name.v, ns: name.s, ne: name.e, dims: 0, init: null };
        while (is('[') && is(']', 1)) { next(); next(); v.dims += 1; }
        if (eat('=')) v.init = variableInitializer();
        node.vars.push(v);
        if (is(',') && isName(1)) { next(); continue; }
        break;
      }
      return node;
    }
    pos = start;
    return null;
  }

  function parenthesized() {
    if (!eat('(')) return null;
    const e = expression();
    while (!atEnd() && !is(')') && !is('{') && !is(';')) next();
    eat(')');
    return e;
  }

  const end = () => { eat(';'); };

  function statement() {
    if (depth > MAX_DEPTH) { next(); return null; }
    depth += 1;
    const node = statementInner();
    depth -= 1;
    return node;
  }

  function statementInner() {
    const t = peek();
    if (is('{')) return block();
    if (eat(';')) return null;
    if (is('if')) {
      next();
      const node = { k: 'if', cond: parenthesized(), then: statement(), else: null };
      if (eat('else')) node.else = statement();
      return node;
    }
    if (is('while')) { next(); return { k: 'loop', cond: parenthesized(), body: statement() }; }
    if (is('do')) {
      next();
      const node = { k: 'loop', body: statement(), cond: null };
      if (eat('while')) node.cond = parenthesized();
      end();
      return node;
    }
    if (is('for')) return forStatement();
    if (is('try')) return tryStatement();
    if (is('switch')) { const e = switchExpression(); eat(';'); return { k: 'expr', expr: e }; }
    if (is('synchronized') && is('(', 1)) { next(); return { k: 'multi', exprs: [parenthesized()], body: is('{') ? block() : null }; }
    if (is('return') || is('throw') || is('assert') || (is('yield') && !is('=', 1) && !is('.', 1) && !is('(', 1))) {
      next();
      const node = { k: 'multi', exprs: [], body: null };
      if (!is(';') && !is('}')) node.exprs.push(expression());
      if (eat(':')) node.exprs.push(expression());
      end();
      return node;
    }
    if (is('break') || is('continue')) { next(); if (isName()) next(); end(); return null; }
    if (is('else') || is('case') || is('catch') || is('finally')) { next(); return null; }
    if (is('default') && (is(':', 1) || is('->', 1))) { next(); return null; }
    // Local type declarations.
    const start = pos;
    const mods = modifiers();
    if (typeKeyword()) {
      const decl = typeDeclaration(mods, null, t.s);
      return decl ? { k: 'localtype', decl } : null;
    }
    pos = start;
    if (isName() && is(':', 1)) { next(); next(); return statement(); } // a label
    const local = localDeclaration();
    if (local) { end(); return local; }
    const expr = expression();
    end();
    return { k: 'expr', expr };
  }

  function forStatement() {
    next();
    const node = { k: 'for', s: 0, init: [], cond: null, update: [], body: null };
    if (!eat('(')) { node.body = statement(); return node; }
    const local = localDeclaration();
    if (local && eat(':')) {
      const each = { k: 'foreach', type: local.type, variable: local.vars[0], expr: expression(), body: null };
      eat(')');
      each.body = statement();
      return each;
    }
    if (local) node.init.push(local);
    else {
      while (!atEnd() && !is(';') && !is(')')) {
        const before = pos;
        node.init.push({ k: 'expr', expr: expression() });
        eat(',');
        if (pos === before) break;
      }
    }
    eat(';');
    if (!is(';') && !is(')')) node.cond = expression();
    eat(';');
    while (!atEnd() && !is(')') && !is('{') && !is(';')) {
      const before = pos;
      node.update.push(expression());
      eat(',');
      if (pos === before) next();
    }
    eat(')');
    node.body = statement();
    return node;
  }

  function tryStatement() {
    next();
    const node = { k: 'try', resources: [], block: null, catches: [], finally: null };
    if (eat('(')) {
      while (!atEnd() && !is(')') && !is('{')) {
        const before = pos;
        const local = localDeclaration();
        node.resources.push(local || { k: 'expr', expr: expression() });
        eat(';');
        if (pos === before) next();
      }
      eat(')');
    }
    if (is('{')) node.block = block();
    while (eat('catch')) {
      const one = { types: [], name: null, body: null };
      if (eat('(')) {
        modifiers();
        do { const t = type(); if (t) one.types.push(t); } while (eat('|'));
        if (isName()) { const n = next(); one.name = { name: n.v, ns: n.s, ne: n.e }; }
        eat(')');
      }
      if (is('{')) one.body = block();
      node.catches.push(one);
    }
    if (eat('finally') && is('{')) node.finally = block();
    return node;
  }

  // A pattern: `Type name`, `Type(pattern, ...)`; else null and nothing consumed.
  function pattern() {
    const start = pos;
    const mods = modifiers();
    const t = type();
    if (t && is('(')) {
      next();
      const node = { k: 'pattern', type: t, binding: null, nested: [] };
      while (!atEnd() && !is(')')) {
        const inner = pattern();
        if (!inner) break;
        node.nested.push(inner);
        if (!eat(',')) break;
      }
      if (eat(')') && node.nested.length) return node;
    } else if (t && isName() && !is('when')) {
      const n = next();
      return { k: 'pattern', type: t, binding: { name: n.v, ns: n.s, ne: n.e }, nested: [], annotations: mods.annotations };
    }
    pos = start;
    return null;
  }

  function switchExpression() {
    const s = next().s; // switch
    const node = { k: 'switch', s, selector: parenthesized(), cases: [] };
    if (!is('{')) return node;
    if (depth > MAX_DEPTH) { skipBalanced(); return node; }
    depth += 1;
    next();
    let current = null;
    while (!atEnd() && !is('}')) {
      const before = pos;
      if (is('case') || (is('default') && (is(':', 1) || is('->', 1)))) {
        current = { labels: [], guard: null, body: [] };
        node.cases.push(current);
        if (next().v === 'case') {
          while (!atEnd() && !is(':') && !is('->') && !is('{') && !is(';') && !is('}')) {
            const at = pos;
            const p = pattern();
            if (p) current.labels.push(p);
            else if (isName() && (is('->', 1) || is(',', 1) || is(':', 1))) { const n = next(); current.labels.push({ k: 'name', name: n.v, s: n.s, e: n.e }); } else current.labels.push(ternary());
            if (eat('when')) current.guard = ternary();
            eat(',');
            if (pos === at) next();
          }
        }
        if (eat('->')) {
          const st = statement();
          if (st) current.body.push(st);
          current = null;
        } else eat(':');
      } else {
        if (!current) { current = { labels: [], guard: null, body: [] }; node.cases.push(current); }
        const st = statement();
        if (st) current.body.push(st);
      }
      if (pos === before) next();
    }
    eat('}');
    depth -= 1;
    return node;
  }

  // ---------- expressions ----------
  function expression() {
    if (depth > MAX_DEPTH) { next(); return null; }
    depth += 1;
    const lambda = lambdaExpression();
    let node = lambda || ternary();
    if (!lambda && ASSIGN.has(peek().v) && peek().k !== STRING) {
      next();
      node = { k: 'assign', target: node, value: is('{') ? elementValue() : expression() };
    }
    depth -= 1;
    return node;
  }

  function closingParen() {
    let level = 0;
    for (let i = pos; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (t.k === STRING || t.k === CHAR) continue;
      if (t.v === '(') level += 1;
      else if (t.v === ')') { level -= 1; if (!level) return i; } else if (t.v === ';' || t.v === '{') return -1;
    }
    return -1;
  }

  function lambdaExpression() {
    let params = null;
    if (isName() && is('->', 1)) {
      const n = next();
      params = [{ name: n.v, ns: n.s, ne: n.e, type: null }];
    } else if (is('(')) {
      const close = closingParen();
      if (close < 0 || tokens[close + 1].v !== '->') return null;
      next();
      params = [];
      if (isName() && (is(',', 1) || is(')', 1))) {
        while (isName()) { const n = next(); params.push({ name: n.v, ns: n.s, ne: n.e, type: null }); if (!eat(',')) break; }
        eat(')');
      } else params = parameters().map(p => (p.type.parts[0] && p.type.parts[0].name === 'var' ? { ...p, type: null } : p));
    } else return null;
    if (!eat('->')) return null;
    return { k: 'lambda', params, body: is('{') ? block() : expression() };
  }

  function ternary() {
    let node = binary();
    if (is('?')) {
      next();
      const then = expression();
      eat(':');
      node = { k: 'cond', cond: node, then, else: lambdaExpression() || ternary() };
    }
    return node;
  }

  // Precedence does not matter for navigation: one flat list of operands.
  function binary() {
    let node = unary();
    let list = null;
    for (;;) {
      if (is('instanceof')) {
        next();
        eat('final');
        const p = pattern();
        const t = p ? null : type();
        const test = { k: 'instanceof', expr: list || node, pattern: p, type: t };
        node = test;
        list = null;
        continue;
      }
      if (peek().k === STRING || peek().k === CHAR || !BINARY.has(peek().v)) break;
      let op = next().v;
      // `>>`, `>>>` and `>=` arrive as separate tokens.
      while (op.startsWith('>') && (is('>') || is('=')) && peek().s === lastEnd()) op += next().v;
      const right = unary();
      if (!list) list = { k: 'bin', ops: [], items: [node] };
      list.ops.push(op);
      list.items.push(right);
    }
    return list || node;
  }

  const startsOperand = t => t.k === ID ? !RESERVED.has(t.v) || ['this', 'super', 'new', 'true', 'false', 'null', 'switch'].includes(t.v) || PRIMITIVES.has(t.v)
    : t.k === STRING || t.k === CHAR || t.k === NUMBER || t.v === '(' || t.v === '!' || t.v === '~';

  function cast() {
    if (!is('(')) return null;
    const start = pos;
    next();
    const t = type();
    if (t) {
      const bounds = [];
      while (eat('&')) { const b = type(); if (b) bounds.push(b); }
      if (is(')')) {
        const after = peek(1);
        const primitive = t.parts.length === 1 && PRIMITIVES.has(t.parts[0].name);
        if (startsOperand(after) || (primitive && !t.dims && (after.v === '-' || after.v === '+' || after.v === '++' || after.v === '--'))) {
          next();
          return { k: 'cast', type: t, bounds, expr: lambdaExpression() || unary() };
        }
      }
    }
    pos = start;
    return null;
  }

  function unary() {
    if (depth > MAX_DEPTH) { next(); return null; }
    while (is('!') || is('~') || is('+') || is('-') || is('++') || is('--')) next();
    depth += 1;
    const c = cast();
    const node = c || postfix();
    depth -= 1;
    while (is('++') || is('--')) next();

    return node;
  }

  function argumentList() {
    const out = [];
    next(); // (
    while (!atEnd() && !is(')')) {
      const before = pos;
      if (is(';') || is('}')) break;
      const e = expression();
      out.push(e);
      if (!eat(',') && !is(')')) break;
      if (pos === before) break;
    }
    eat(')');
    return out;
  }

  function numberType(v) {
    if (/^0[xXbB]/.test(v)) return /[lL]$/.test(v) ? 'long' : 'int';
    if (/[lL]$/.test(v)) return 'long';
    if (/[fF]$/.test(v)) return 'float';
    return /[.eEdD]/.test(v) ? 'double' : 'int';
  }

  function creator(outer) {
    const s = next().s; // new
    const annotations = [];
    while (is('@')) annotation(annotations);
    const t = type();
    if (!t) return { k: 'new', type: null, args: [], body: null, outer, s };
    if (is('[') || t.dims) {
      const dims = [];
      let count = t.dims;
      while (is('[')) {
        next();
        if (!is(']')) dims.push(expression());
        eat(']');
        count += 1;
      }
      const init = is('{') ? elementValue() : null;
      return { k: 'array', items: init ? [...dims, init] : dims, type: { ...t, dims: count } };
    }
    const node = { k: 'new', type: t, args: [], body: null, outer, s };
    if (is('(')) node.args = argumentList();
    if (is('{')) {
      node.body = anonymousType(t, null, s);
      if (bodies) classBody(node.body); else skipBalanced();
      node.body.e = lastEnd();
    }
    return node;
  }

  function primary() {
    const t = peek();
    if (t.k === STRING) { next(); return { k: 'literal', type: 'String' }; }
    if (t.k === CHAR) { next(); return { k: 'literal', type: 'char' }; }
    if (t.k === NUMBER) { next(); return { k: 'literal', type: numberType(t.v) }; }
    if (t.v === 'true' || t.v === 'false') { next(); return { k: 'literal', type: 'boolean' }; }
    if (t.v === 'null') { next(); return { k: 'literal', type: 'null' }; }
    if (t.v === 'new') return creator(null);
    if (t.v === 'switch') return switchExpression();
    if (t.v === 'this' || t.v === 'super') {
      next();
      if (is('(')) return { k: 'call', target: null, name: t.v, ns: t.s, ne: t.e, args: argumentList() };
      return { k: t.v, s: t.s, e: t.e, qualifier: null };
    }
    if (t.v === '(') {
      next();
      const e = expression();
      while (!atEnd() && !is(')') && !is(';') && !is('{') && !is('}')) next();
      eat(')');
      return { k: 'paren', expr: e };
    }
    if (t.k === ID && PRIMITIVES.has(t.v)) {
      const ref = type();
      if (is('.') && is('class', 1)) { next(); next(); return { k: 'classlit', type: ref }; }
      return { k: 'type', type: ref };
    }
    if (t.k === ID && !RESERVED.has(t.v)) {
      // `Outer<String>::new`, `int[]::new`, `Name[].class`: a type in an expression.
      if (is('<', 1) || (is('[', 1) && is(']', 2))) {
        const start = pos;
        const ref = type();
        if (ref && (is('::') || (is('.') && is('class', 1)))) {
          if (eat('.')) { next(); return { k: 'classlit', type: ref }; }
          return { k: 'type', type: ref };
        }
        pos = start;
      }
      next();
      if (is('(')) return { k: 'call', target: null, name: t.v, ns: t.s, ne: t.e, args: argumentList() };
      return { k: 'name', name: t.v, s: t.s, e: t.e };
    }
    if (t.v === '@') { const list = []; annotation(list); return primary(); }
    // Not an expression: leave closing tokens to the caller.
    if (![')', ']', '}', ';', ',', ':'].includes(t.v)) next();
    return null;
  }

  function postfix() {
    let node = primary();
    while (node && !atEnd()) {
      if (is('.')) {
        next();
        const typeArgs = is('<') ? typeArguments() : null;
        const t = peek();
        if (t.v === 'new') { node = creator(node); continue; }
        if (t.v === 'class') { next(); node = { k: 'classlit', type: typeOfChain(node) }; continue; }
        if (t.v === 'this' || t.v === 'super') {
          next();
          if (is('(')) node = { k: 'call', target: node, name: t.v, ns: t.s, ne: t.e, args: argumentList() };
          else node = { k: t.v, s: t.s, e: t.e, qualifier: typeOfChain(node) };
          continue;
        }
        if (t.k !== ID || RESERVED.has(t.v)) break; // `foo.` while typing
        next();
        if (is('(')) node = { k: 'call', target: node, name: t.v, ns: t.s, ne: t.e, args: argumentList(), typeArgs };
        else node = { k: 'field', target: node, name: t.v, s: t.s, e: t.e };
        continue;
      }
      if (is('::')) {
        next();
        if (is('<')) typeArguments();
        const t = peek();
        if (t.k !== ID) break;
        next();
        node = { k: 'ref', target: node, name: t.v, s: t.s, e: t.e };
        continue;
      }
      if (is('[')) {
        next();
        const index = is(']') ? null : expression();
        eat(']');
        node = { k: 'index', target: node, index };
        continue;
      }
      break;
    }
    return node;
  }

  // `a.b.C` read as an expression, as a type.
  function typeOfChain(node) {
    const parts = [];
    for (let n = node; n; n = n.k === 'field' ? n.target : null) {
      if (n.k === 'type') return n.type;
      if (n.k !== 'name' && n.k !== 'field') return { parts: [], dims: 0 };
      parts.unshift({ name: n.name, s: n.s, e: n.e, args: null });
    }
    return { parts, dims: 0 };
  }

  // ---------- the compilation unit ----------
  try {
    while (!atEnd()) {
      const before = pos;
      const s = peek().s;
      if (eat(';') || eat('}')) continue;
      if (is('package')) {
        next();
        unit.package = qualifiedName().map(p => p.name).join('.');
        end();
      } else if (is('import')) {
        next();
        const entry = { static: !!eat('static'), wildcard: false, parts: qualifiedName() };
        if (is('.') && is('*', 1)) { next(); next(); entry.wildcard = true; }
        end();
        if (entry.parts.length) unit.imports.push(entry);
      } else {
        const mods = modifiers();
        if (typeKeyword()) {
          const decl = typeDeclaration(mods, null, s);
          if (decl) unit.types.push(decl);
        }
      }
      if (pos === before) next();
    }
  } catch (error) {
    unit.error = String(error && error.message);
  }
  return unit;
}

module.exports = { parse, PRIMITIVES };
