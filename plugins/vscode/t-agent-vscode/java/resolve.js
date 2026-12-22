// "Go to Definition" over the Java sources of a workspace. No `vscode` and no I/O of its own:
//
//   createResolver(workspace).definition({ path, text }, offset, { cancelled }) -> [{ path, start: { line, character }, end }]
//
// workspace = { findTypes(simpleName) -> Promise<[path]>, load(path) -> Promise<unit|null> }. Types of the JDK and of libraries are not in the
// workspace: they resolve to { kind: 'lib' }, and nothing is found on them. Nothing is ever guessed from a method name alone.
//
// A type is { kind: 'class', info: { decl, unit, path }, args, static? } | { kind: 'lib', name, args } | { kind: 'prim', name }
// | { kind: 'array', of } | { kind: 'builder', info } | null (unknown).
'use strict';
const { parse, PRIMITIVES } = require('./parse');
const { locate } = require('./locate');
const lombok = require('./lombok');
const { sharedDepth, normalize } = require('./index');

const MAX_LOADS_PER_NAME = 40;
const MAX_DEPTH = 40;
const BOXED = { int: 'Integer', long: 'Long', short: 'Short', byte: 'Byte', char: 'Character', boolean: 'Boolean', float: 'Float', double: 'Double' };
const NUMERIC = ['byte', 'short', 'char', 'int', 'long', 'float', 'double'];
// Final JDK types: a value of one is never a subtype of anything but these.
const FINAL_SUPERS = {
  String: ['Object', 'CharSequence', 'Comparable', 'Serializable'], Integer: ['Object', 'Number', 'Comparable', 'Serializable'],
  Long: ['Object', 'Number', 'Comparable', 'Serializable'], Double: ['Object', 'Number', 'Comparable', 'Serializable'],
  Boolean: ['Object', 'Comparable', 'Serializable'], Character: ['Object', 'Comparable', 'Serializable'],
};
const ITERABLES = new Set(['Iterable', 'Collection', 'List', 'Set', 'ArrayList', 'LinkedList', 'HashSet', 'LinkedHashSet', 'TreeSet', 'SortedSet', 'NavigableSet', 'Queue', 'Deque', 'ArrayDeque', 'CopyOnWriteArrayList']);

class Cancelled extends Error {
  constructor() { super('cancelled'); this.name = 'Cancelled'; }
}

const lib = (name, args = []) => ({ kind: 'lib', name, args });
const prim = name => ({ kind: 'prim', name });
const arrayOf = (type, dims) => { let out = type; for (let i = 0; i < dims && out; i += 1) out = { kind: 'array', of: out }; return out; };
const typeName = t => (!t ? '' : t.kind === 'class' ? t.info.decl.name : t.kind === 'array' ? `${typeName(t.of)}[]` : t.name || '');
const classType = (info, args = [], extra = {}) => ({ kind: 'class', info, args, ...extra });
const spot = (info, node) => ({ path: info.path, unit: info.unit, ns: node.ns, ne: node.ne });

function createResolver(workspace) {
  async function definition(document, offset, token) {
    const path = normalize(document.path);
    const unit = parse(document.text);
    const target = locate(unit, path, offset);
    if (!target) return [];
    const session = createSession(path, unit, token);
    const spots = await session.definitionOf(target);
    const out = [];
    const seen = new Set();
    for (const s of spots) {
      const key = `${s.path}:${s.ns}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ path: s.path, start: position(s.unit, s.ns), end: position(s.unit, s.ne) });
    }
    return out;
  }
  return { definition };

  function createSession(currentPath, currentUnit, token) {
    const memo = new Map();
    const resolvingSupers = new Set();
    let depth = 0;

    const check = () => { if (token && token.cancelled()) throw new Cancelled(); };

    async function load(path) {
      check();
      return path === currentPath ? currentUnit : workspace.load(path);
    }

    // ---------- finding types ----------
    // Top-level or nested types with the qualified name `names`, the closest to the current file first (only the closest ones).
    async function lookupQualified(names) {
      const key = names.join('.');
      if (memo.has(key)) return memo.get(key);
      memo.set(key, []);
      let out = [];
      for (let i = names.length - 1; i >= 0 && !out.length; i -= 1) {
        const simple = names[i];
        const pkg = names.slice(0, i).join('.');
        const folder = pkg.replace(/\./g, '/');
        const here = currentPath.slice(0, currentPath.lastIndexOf('/') + 1);
        const files = (await workspace.findTypes(simple)).filter(file => (pkg
          ? file.slice(0, file.lastIndexOf('/')).endsWith(`/${folder}`)
          : file.startsWith(here) && file.indexOf('/', here.length) < 0));
        const ranked = files.map(file => ({ file, score: sharedDepth(file, currentPath) }))
          .sort((a, b) => b.score - a.score || a.file.length - b.file.length || (a.file < b.file ? -1 : 1));
        let best = null;
        for (const { file, score } of ranked.slice(0, MAX_LOADS_PER_NAME)) {
          if (best !== null && score < best) break;
          const unit = await load(file);
          if (!unit || unit.package !== pkg) continue;
          let decl = unit.types.find(t => t.name === simple);
          if (!decl) continue;
          let info = { decl, unit, path: file };
          for (const nested of names.slice(i + 1)) info = info && await memberType(info, nested);
          if (info) { out.push(info); best = score; }
        }
      }
      memo.set(key, out);
      return out;
    }

    // A type declared inside `info`, or inherited by it.
    async function memberType(info, name, seen = new Set()) {
      if (seen.has(info.decl)) return null;
      seen.add(info.decl);
      const own = info.decl.members.find(m => m.kind === 'type' && m.name === name);
      if (own) {
        if (!own.decl.parent) own.decl.parent = info.decl;
        return { decl: own.decl, unit: info.unit, path: info.path };
      }
      for (const parent of await supers(classType(info))) {
        if (parent.kind !== 'class') continue;
        const found = await memberType(parent.info, name, seen);
        if (found) return found;
      }
      return null;
    }

    // What the first part of a type name means here: { types: [Type], used: how many parts it took }.
    async function head(names, ctx) {
      const name = names[0];
      const variable = ctx.typeVars && ctx.typeVars.get(name);
      if (variable) return { types: [await variableType(variable)], used: 1, variable };
      for (let entry = ctx.locals; entry; entry = entry.prev) {
        if (entry.kind === 'type' && entry.name === name) return { types: [classType({ decl: entry.decl, unit: ctx.unit, path: ctx.path })], used: 1 };
      }
      for (let cls = ctx.cls; cls; cls = cls.parent) {
        if (cls.name === name) return { types: [classType({ decl: cls, unit: ctx.unit, path: ctx.path })], used: 1 };
        const member = await memberType({ decl: cls, unit: ctx.unit, path: ctx.path }, name);
        if (member) return { types: [classType(member)], used: 1 };
      }
      const same = ctx.unit.types.find(t => t.name === name);
      if (same) return { types: [classType({ decl: same, unit: ctx.unit, path: ctx.path })], used: 1 };
      const classes = infos => ({ types: infos.map(info => classType(info)), used: 1 });
      for (const entry of ctx.unit.imports) {
        if (entry.static || entry.wildcard || entry.parts[entry.parts.length - 1].name !== name) continue;
        return classes(await lookupQualified(entry.parts.map(p => p.name)));
      }
      const pkg = ctx.unit.package ? ctx.unit.package.split('.') : [];
      let infos = await lookupQualified([...pkg, name]);
      if (infos.length) return classes(infos);
      for (const entry of ctx.unit.imports) {
        if (entry.static || !entry.wildcard) continue;
        infos = await lookupQualified([...entry.parts.map(p => p.name), name]);
        if (infos.length) return classes(infos);
      }
      // A fully qualified name: the shortest prefix that is a type.
      for (let used = 2; used <= names.length; used += 1) {
        infos = await lookupQualified(names.slice(0, used));
        if (infos.length) return { types: infos.map(info => classType(info)), used };
      }
      return { types: [], used: 1 };
    }

    // All types a dotted name can mean (several copies of one class can be equally close).
    async function typesNamed(parts, ctx) {
      const names = parts.map(p => p.name);
      const first = await head(names, ctx);
      let types = first.types.filter(Boolean);
      for (const name of names.slice(first.used)) {
        const next = [];
        for (const type of types) {
          if (type.kind !== 'class') continue;
          const member = await memberType(type.info, name);
          if (member) next.push(classType(member));
        }
        types = next;
      }
      return types;
    }

    // The type a written type refers to, in its context.
    async function resolveRef(ref, ctx) {
      if (!ref || !ref.parts.length || depth > MAX_DEPTH) return null;
      const last = ref.parts[ref.parts.length - 1];
      if (ref.parts.length === 1 && PRIMITIVES.has(last.name)) return arrayOf(prim(last.name), ref.dims);
      if (ref.parts.length === 1 && last.name === 'var') return null;
      depth += 1;
      try {
        const args = [];
        for (const arg of last.args || []) args.push(await resolveRef(arg, ctx));
        let type = (await typesNamed(ref.parts, ctx))[0];
        if (!type) {
          const variable = ref.parts.length === 1 && ctx.typeVars && ctx.typeVars.get(last.name);
          type = variable ? null : lib(last.name, args);
        } else if (args.length && type.kind === 'class') type = { ...type, args };
        return arrayOf(type, ref.dims);
      } finally { depth -= 1; }
    }

    // A type variable: the type bound to it, or its first bound.
    async function variableType(variable) {
      if (variable.type !== undefined) return variable.type;
      if (!variable.param.bound || depth > MAX_DEPTH) return null;
      depth += 1;
      try { return await resolveRef(variable.param.bound, variable.ctx); } finally { depth -= 1; }
    }

    // ---------- the hierarchy ----------
    // The context the members of a class type are written in.
    function contextOf(type) {
      const { decl, unit, path } = type.info;
      const typeVars = new Map();
      const ctx = { unit, path, cls: decl, typeVars, locals: decl.locals || null };
      const chain = [];
      for (let cls = decl.parent; cls; cls = cls.parent) chain.unshift(cls);
      for (const cls of chain) for (const p of cls.typeParams) typeVars.set(p.name, { param: p, ctx });
      decl.typeParams.forEach((p, i) => typeVars.set(p.name, type.args[i] ? { type: type.args[i], param: p } : { param: p, ctx }));
      return ctx;
    }

    async function supers(type) {
      const { decl } = type.info;
      if (resolvingSupers.has(decl) || depth > MAX_DEPTH) return [];
      resolvingSupers.add(decl);
      try {
        // Written outside the class body: its own members are not in scope there, its type variables are.
        const ctx = { ...contextOf(type), cls: decl.parent };
        const out = [];
        for (const ref of [...decl.extends, ...decl.implements]) {
          const parent = await resolveRef(ref, ctx);
          if (parent) out.push(parent);
        }
        return out;
      } finally { resolvingSupers.delete(decl); }
    }

    // The class and everything above it, nearest first. `incomplete`: some of it is in a library.
    async function hierarchy(type) {
      const out = [type];
      const seen = new Set([type.info.decl]);
      let incomplete = false;
      for (let i = 0; i < out.length && out.length < 200; i += 1) {
        for (const parent of await supers(out[i])) {
          if (parent.kind !== 'class') { if (parent.name !== 'Object') incomplete = true; continue; }
          if (!seen.has(parent.info.decl)) { seen.add(parent.info.decl); out.push(parent); }
        }
      }
      return { types: out, incomplete };
    }

    async function superclass(type) {
      const ref = type.info.decl.extends[0];
      if (!ref || type.info.decl.kind === 'interface') return null;
      return (await supers(type))[0] || null;
    }

    // ---------- members ----------
    async function findField(type, name) {
      if (!type || type.kind !== 'class') return null;
      for (const owner of (await hierarchy(type)).types) {
        const member = owner.info.decl.members.find(m => (m.kind === 'field' || m.kind === 'enumconst' || m.kind === 'component') && m.name === name);
        if (member) return { member, owner };
      }
      return null;
    }

    async function fieldType({ member, owner }) {
      if (member.kind === 'enumconst') return classType(owner.info);
      const ctx = contextOf(owner);
      if (member.type && member.type.parts.length === 1 && member.type.parts[0].name === 'var') return null;
      return arrayOf(await resolveRef(member.type, ctx), member.varargs ? 1 : 0);
    }

    // A parameter type as text, with the type variables of the owner filled in: what makes two methods override each other.
    function signature(member, owner) {
      return member.params.map((p) => {
        const name = p.type.parts[p.type.parts.length - 1].name;
        const at = owner.info.decl.typeParams.findIndex(t => t.name === name);
        const bound = at >= 0 && owner.args[at] ? typeName(owner.args[at]) : name;
        return `${bound}${'[]'.repeat(p.type.dims + (p.varargs ? 1 : 0))}`;
      }).join(',');
    }

    // Declared methods of that name in the whole hierarchy, overridden ones left out. Without any: what Lombok or the language writes.
    async function findMethods(type, name, count) {
      if (!type) return { methods: [], incomplete: false };
      if (type.kind === 'builder') return builderMethods(type, name, count);
      if (type.kind !== 'class') return { methods: [], incomplete: true };
      const { types, incomplete } = await hierarchy(type);
      const methods = [];
      const seen = new Set();
      for (const owner of types) {
        for (const member of owner.info.decl.members) {
          if (member.kind !== 'method' || member.name !== name) continue;
          const key = signature(member, owner);
          if (!seen.has(key)) { seen.add(key); methods.push({ member, owner }); }
        }
      }
      if (methods.length) return { methods, incomplete };
      for (const owner of types) {
        const made = count === null ? null : lombok.generated(owner.info.decl, name, count);
        if (made) return { methods: [{ made, owner }], incomplete };
        if (count === 0 && owner.info.decl.kind === 'record') {
          const component = owner.info.decl.members.find(m => m.kind === 'component' && m.name === name);
          if (component) return { methods: [{ made: { at: component, field: component, returns: 'field' }, owner }], incomplete };
        }
        if (owner.info.decl.kind === 'enum' && ((name === 'values' && count === 0) || (name === 'valueOf' && count === 1))) {
          return { methods: [{ made: { at: null, returns: name === 'values' ? 'selves' : 'self' }, owner }], incomplete };
        }
      }
      return { methods: [], incomplete };
    }

    async function builderMethods(type, name, count) {
      for (const owner of (await hierarchy(classType(type.info))).types) {
        const made = lombok.builderMethod(owner.info.decl, name, count === null ? 1 : count);
        if (made) return { methods: [{ made: made.returns === 'self' ? { ...made, built: type.info } : made, owner }], incomplete: false };
      }
      return { methods: [], incomplete: true };
    }

    // ---------- overloads ----------
    async function isSubtype(type, of) {
      const { types, incomplete } = await hierarchy(type);
      if (types.some(t => t.info.decl === of.info.decl || (t.info.decl.name === of.info.decl.name && t.info.unit.package === of.info.unit.package))) return 2;
      return incomplete ? 1 : -1;
    }

    // -1: cannot be passed; 1: cannot tell; 2: converts; 3: the same type.
    async function fits(arg, param) {
      if (!arg || !param) return 1;
      if (arg.name === 'null') return param.kind === 'prim' ? -1 : 1;
      if (arg.kind === 'prim') {
        if (param.kind === 'prim') {
          if (param.name === arg.name) return 3;
          const from = NUMERIC.indexOf(arg.name);
          return from >= 0 && NUMERIC.indexOf(param.name) > from ? 2 : -1;
        }
        if (param.kind !== 'lib') return -1;
        return param.name === BOXED[arg.name] ? 2 : ['Object', 'Number', 'Comparable', 'Serializable'].includes(param.name) ? 1 : -1;
      }
      if (arg.kind === 'array') {
        if (param.kind === 'array') return fits(arg.of, param.of);
        return param.kind === 'lib' && param.name === 'Object' ? 1 : -1;
      }
      if (param.kind === 'prim') return arg.kind === 'lib' && arg.name === BOXED[param.name] ? 2 : -1;
      if (param.kind === 'array') return -1;
      if (arg.kind === 'lib') {
        if (param.kind !== 'lib') return FINAL_SUPERS[arg.name] ? -1 : 1;
        if (arg.name === param.name) return 3;
        return FINAL_SUPERS[arg.name] && !FINAL_SUPERS[arg.name].includes(param.name) ? -1 : 1;
      }
      if (arg.kind !== 'class') return 1;
      if (param.kind === 'lib') return FINAL_SUPERS[param.name] ? -1 : 1;
      if (param.kind !== 'class') return 1;
      if (arg.info.decl === param.info.decl) return 3;
      return isSubtype(arg, param);
    }

    async function paramTypes({ member, owner }) {
      const base = contextOf(owner);
      const typeVars = new Map(base.typeVars);
      const ctx = { ...base, typeVars };
      for (const p of member.typeParams || []) typeVars.set(p.name, { param: p, ctx });
      const out = [];
      for (const p of member.params) out.push(arrayOf(await resolveRef(p.type, ctx), p.varargs ? 1 : 0));
      return out;
    }

    // The methods (or constructors) a call with these arguments can mean.
    async function select(candidates, args, incomplete = false) {
      const declared = candidates.filter(c => c.member);
      if (!declared.length) return candidates;
      const n = args.length;
      const varargs = c => c.member.params.length > 0 && c.member.params[c.member.params.length - 1].varargs;
      let matching = declared.filter(c => !varargs(c) && c.member.params.length === n);
      const spread = declared.filter(c => varargs(c) && n >= c.member.params.length - 1);
      matching = [...matching, ...spread];
      // While typing the count is often wrong: offer every overload, unless a library class above could have the right one.
      if (!matching.length) return incomplete ? [] : declared;
      if (matching.length === 1) return matching;
      const argTypes = [];
      for (const arg of args) argTypes.push(await typeOf(arg.expr, arg.ctx));
      const scored = [];
      for (const candidate of matching) {
        const params = await paramTypes(candidate);
        let score = varargs(candidate) ? -0.5 : 0;
        let ok = true;
        for (let i = 0; i < n && ok; i += 1) {
          let param = params[Math.min(i, params.length - 1)];
          if (varargs(candidate) && i >= params.length - 1 && !(n === params.length && argTypes[i] && argTypes[i].kind === 'array')) param = param && param.of;
          const fit = await fits(argTypes[i], param);
          if (fit < 0) ok = false;
          else score += fit;
        }
        if (ok) scored.push({ candidate, score });
      }
      if (!scored.length) return matching;
      const top = Math.max(...scored.map(s => s.score));
      return scored.filter(s => s.score === top).map(s => s.candidate);
    }

    const argsOf = (node, ctx) => node.args.map(expr => ({ expr, ctx }));

    async function constructorsOf(type, args) {
      const ctors = type.info.decl.members.filter(m => m.kind === 'ctor').map(member => ({ member, owner: type }));
      return (await select(ctors, args)).map(c => spot(c.owner.info, c.member));
    }

    // ---------- calls ----------
    // { candidates: [{ member, owner } | { made, owner }], incomplete }
    async function callTargets(node, ctx) {
      const count = node.args.length;
      const narrow = async (result) => ({ candidates: await select(result.methods, argsOf(node, ctx), result.incomplete), incomplete: result.incomplete });
      if (node.target && node.target.k === 'super' && node.name !== 'super') {
        const own = ctx.cls && classType({ decl: ctx.cls, unit: ctx.unit, path: ctx.path });
        if (!own) return { candidates: [] };
        // `super.x()` or `Interface.super.x()`: everything above this class.
        for (const parent of await supers(own)) {
          const result = await findMethods(parent, node.name, count);
          if (result.methods.length) return narrow(result);
        }
        return { candidates: [] };
      }
      if (node.target) return narrow(await findMethods(await typeOf(node.target, ctx), node.name, count));
      for (let cls = ctx.cls; cls; cls = cls.parent) {
        const result = await findMethods(classType({ decl: cls, unit: ctx.unit, path: ctx.path }), node.name, count);
        if (result.methods.length) return narrow(result);
      }
      return narrow({ methods: await staticallyImported(ctx, node.name, type => findMethods(type, node.name, count).then(r => r.methods)), incomplete: false });
    }

    // Members brought in by `import static`, single imports first.
    async function staticallyImported(ctx, name, pick) {
      for (const wildcard of [false, true]) {
        const out = [];
        for (const entry of ctx.unit.imports) {
          if (!entry.static || entry.wildcard !== wildcard) continue;
          const names = entry.parts.map(p => p.name);
          if (!wildcard && names[names.length - 1] !== name) continue;
          for (const info of await lookupQualified(wildcard ? names : names.slice(0, -1))) out.push(...await pick(classType(info)));
        }
        if (out.length) return out;
      }
      return [];
    }

    async function returnType(candidate, node, ctx) {
      const { owner } = candidate;
      if (candidate.made) {
        const { returns, field, built } = candidate.made;
        if (returns === 'builder') return { kind: 'builder', info: owner.info };
        if (returns === 'self') return classType(built || owner.info);
        if (returns === 'selves') return arrayOf(classType(owner.info), 1);
        if (returns === 'void' || !field) return null;
        return fieldType({ member: field, owner });
      }
      const { member } = candidate;
      const base = contextOf(owner);
      const typeVars = new Map(base.typeVars);
      const inner = { ...base, typeVars };
      for (const p of member.typeParams || []) typeVars.set(p.name, { param: p, ctx: inner });
      // Method type variables: written at the call, or taken from an argument (`T x`, `Class<T> type`).
      for (const [i, p] of (member.typeParams || []).entries()) {
        let bound = node.typeArgs && node.typeArgs[i] ? await resolveRef(node.typeArgs[i], ctx) : null;
        for (let j = 0; !bound && j < member.params.length && j < node.args.length; j += 1) {
          const ref = member.params[j].type;
          const arg = node.args[j];
          if (ref.parts.length === 1 && ref.parts[0].name === p.name && !ref.dims) bound = await typeOf(arg, ctx);
          else if (ref.parts[ref.parts.length - 1].name === 'Class' && ((ref.parts[0].args || [])[0] || { parts: [] }).parts.some(x => x.name === p.name) && arg && arg.k === 'classlit') bound = await resolveRef(arg.type, ctx);
        }
        if (bound) typeVars.set(p.name, { type: bound, param: p });
      }
      return resolveRef(member.type, inner);
    }

    // ---------- names ----------
    // What a simple name in an expression is: { local } | { field: { member, owner } } | { log: spot } | { types }.
    async function lookupName(name, ctx) {
      let logger = null;
      for (let entry = ctx.locals; entry; entry = entry.prev) {
        if (entry.kind === 'local' && entry.name === name) return { local: entry };
        if (entry.kind !== 'class') continue;
        const own = classType({ decl: entry.cls, unit: ctx.unit, path: ctx.path });
        const field = await findField(own, name);
        if (field) return { field };
        const annotation = name === 'log' && lombok.logAnnotation(entry.cls);
        if (annotation && !logger) logger = spot(own.info, annotation);
      }
      if (logger) return { log: logger };
      const imported = await staticallyImported(ctx, name, async (type) => { const f = await findField(type, name); return f ? [f] : []; });
      if (imported.length) return { field: imported[0] };
      return { types: await typesNamed([{ name }], ctx) };
    }

    async function localType(entry) {
      if (depth > MAX_DEPTH) return null;
      depth += 1;
      try {
        const ref = entry.type;
        if (!ref) return null;
        if (!(ref.parts.length === 1 && ref.parts[0].name === 'var')) return arrayOf(await resolveRef(ref, entry.ctx), entry.dims);
        if (entry.init) return await typeOf(entry.init, entry.ctx);
        if (!entry.iterable) return null;
        const source = await typeOf(entry.iterable, entry.ctx);
        if (source && source.kind === 'array') return source.of;
        return source && source.kind === 'lib' && ITERABLES.has(source.name) ? source.args[0] || null : null;
      } finally { depth -= 1; }
    }

    // `a.b.C` written as an expression.
    function chainOf(node) {
      const parts = [];
      for (let n = node; n; n = n.k === 'field' ? n.target : null) {
        if (n.k !== 'name' && n.k !== 'field') return null;
        parts.unshift({ name: n.name });
      }
      return parts;
    }

    async function typeOf(node, ctx) {
      if (!node || depth > MAX_DEPTH) return null;
      check();
      depth += 1;
      try { return await typeOfNode(node, ctx); } finally { depth -= 1; }
    }

    async function typeOfNode(node, ctx) {
      switch (node.k) {
        case 'literal': return node.type === 'String' ? lib('String') : node.type === 'null' ? lib('null') : prim(node.type);
        case 'name': {
          const found = await lookupName(node.name, ctx);
          if (found.local) return localType(found.local);
          if (found.field) return fieldType(found.field);
          if (found.log) return lib('Logger');
          return found.types[0] ? { ...found.types[0], static: true } : null;
        }
        case 'field': {
          const target = await typeOf(node.target, ctx);
          if (target && target.kind === 'array') return node.name === 'length' ? prim('int') : null;
          if (target && target.kind === 'class') {
            const field = await findField(target, node.name);
            if (field) return fieldType(field);
            const member = await memberType(target.info, node.name);
            return member ? classType(member, [], { static: true }) : null;
          }
          const chain = chainOf(node);
          if (!chain || (target && target.kind !== 'lib')) return null;
          const info = (await lookupQualified(chain.map(p => p.name)))[0];
          return info ? classType(info, [], { static: true }) : null;
        }
        case 'call': {
          if (node.name === 'this' || node.name === 'super') return null;
          const { candidates } = await callTargets(node, ctx);
          return candidates.length ? returnType(candidates[0], node, ctx) : null;
        }
        case 'new': {
          if (node.body) {
            if (!node.body.parent) node.body.parent = ctx.cls;
            node.body.locals = ctx.locals;
            return classType({ decl: node.body, unit: ctx.unit, path: ctx.path });
          }
          if (node.outer) {
            const outer = await typeOf(node.outer, ctx);
            const member = outer && outer.kind === 'class' && node.type && await memberType(outer.info, node.type.parts[0].name);
            return member ? classType(member) : null;
          }
          return resolveRef(node.type, ctx);
        }
        case 'this':
        case 'super': {
          if (node.qualifier) {
            const named = (await typesNamed(node.qualifier.parts, ctx))[0];
            if (!named) return null;
            return node.k === 'this' ? named : superclass(named);
          }
          if (!ctx.cls) return null;
          const own = classType({ decl: ctx.cls, unit: ctx.unit, path: ctx.path });
          return node.k === 'this' ? own : superclass(own);
        }
        case 'cast': return resolveRef(node.type, ctx);
        case 'type': return resolveRef(node.type, ctx).then(t => (t && t.kind === 'class' ? { ...t, static: true } : t));
        case 'classlit': return lib('Class', [await resolveRef(node.type, ctx)]);
        case 'paren': return typeOf(node.expr, ctx);
        case 'index': { const t = await typeOf(node.target, ctx); return t && t.kind === 'array' ? t.of : null; }
        case 'cond': {
          const first = await typeOf(node.then, ctx);
          return first && first.name !== 'null' ? first : typeOf(node.else, ctx);
        }
        case 'assign': return typeOf(node.target, ctx);
        case 'instanceof': return prim('boolean');
        case 'array': return node.type ? resolveRef(node.type, ctx) : null;
        case 'bin': {
          if (node.ops.some(op => ['==', '!=', '<', '>', '<=', '>=', '&&', '||'].includes(op))) return prim('boolean');
          let widest = null;
          for (const item of node.items.slice(0, 20)) {
            const t = await typeOf(item, ctx);
            if (t && t.name === 'String') return lib('String');
            if (t && t.kind === 'prim' && (!widest || NUMERIC.indexOf(t.name) > NUMERIC.indexOf(widest.name))) widest = t;
          }
          return widest;
        }
        default: return null;
      }
    }

    // ---------- the answer ----------
    const typeSpots = types => types.filter(t => t && t.kind === 'class').map(t => spot(t.info, t.info.decl));
    const candidateSpots = candidates => candidates.map(c => (c.member ? spot(c.owner.info, c.member) : c.made.at && spot(c.owner.info, c.made.at))).filter(Boolean);
    const here = node => ({ path: currentPath, unit: currentUnit, ns: node.ns, ne: node.ne });

    async function memberSpots(types, name) {
      const out = [];
      for (const type of types) {
        const { methods } = await findMethods(type, name, null);
        out.push(...candidateSpots(methods));
        const field = await findField(type, name);
        if (field) out.push(spot(field.owner.info, field.member));
        const member = await memberType(type.info, name);
        if (member) out.push(spot(member, member.decl));
      }
      return out;
    }

    async function definitionOf(target) {
      const { t, node, ctx } = target;
      switch (t) {
        case 'decl': return [here(node)];
        case 'import': {
          const names = target.entry.parts.map(p => p.name);
          if (target.entry.static && !target.entry.wildcard && target.index === names.length - 1) {
            return memberSpots((await lookupQualified(names.slice(0, -1))).map(info => classType(info)), names[target.index]);
          }
          return typeSpots((await lookupQualified(names.slice(0, target.index + 1))).map(info => classType(info)));
        }
        case 'type': {
          const parts = target.ref.parts.slice(0, target.index + 1);
          if (parts.length === 1) {
            const variable = ctx.typeVars.get(parts[0].name);
            if (variable) return [here(variable.param)];
          }
          return typeSpots(await typesNamed(parts, ctx));
        }
        case 'name': {
          const found = await lookupName(node.name, ctx);
          if (found.local) return [here(found.local.node)];
          if (found.field) return [spot(found.field.owner.info, found.field.member)];
          if (found.log) return [found.log];
          return typeSpots(found.types);
        }
        case 'field': {
          const type = await typeOf(node.target, ctx);
          if (type && type.kind === 'class') {
            const field = await findField(type, node.name);
            if (field) return [spot(field.owner.info, field.member)];
            const member = await memberType(type.info, node.name);
            return member ? [spot(member, member.decl)] : [];
          }
          const chain = chainOf(node);
          if (!chain || (type && type.kind !== 'lib')) return [];
          return typeSpots((await lookupQualified(chain.map(p => p.name))).map(info => classType(info)));
        }
        case 'call': {
          if (node.name === 'this' || node.name === 'super') {
            let type = ctx.cls && classType({ decl: ctx.cls, unit: ctx.unit, path: ctx.path });
            if (type && node.name === 'super') type = await superclass(type);
            if (!type || type.kind !== 'class') return [];
            const found = await constructorsOf(type, argsOf(node, ctx));
            return found.length ? found : typeSpots([type]);
          }
          return candidateSpots((await callTargets(node, ctx)).candidates);
        }
        case 'ref': {
          const type = await typeOf(node.target, ctx);
          if (!type) return [];
          if (node.name === 'new') {
            if (type.kind !== 'class') return [];
            const ctors = type.info.decl.members.filter(m => m.kind === 'ctor').map(m => spot(type.info, m));
            return ctors.length ? ctors : typeSpots([type]);
          }
          return candidateSpots((await findMethods(type, node.name, 0)).methods);
        }
        case 'new': {
          let types;
          if (node.outer) types = [await typeOf({ ...node, body: null }, ctx)];
          else types = await typesNamed(node.type.parts, ctx);
          const out = [];
          for (const type of types) {
            if (!type || type.kind !== 'class') continue;
            const found = await constructorsOf(type, argsOf(node, ctx));
            out.push(...(found.length ? found : typeSpots([type])));
          }
          return out;
        }
        case 'case': {
          const type = await typeOf(target.selector, ctx);
          const field = await findField(type, node.name);
          return field ? [spot(field.owner.info, field.member)] : [];
        }
        default: return [];
      }
    }

    return { definitionOf };
  }
}

function position(unit, offset) {
  const starts = unit.lineStarts;
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low, character: offset - starts[low] };
}

module.exports = { createResolver, Cancelled };
