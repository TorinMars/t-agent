// What is under the cursor: walks the parsed file to the name at `offset`, collecting what is visible there on the way.
//
//   locate(unit, path, offset) -> null | { t: 'decl'|'name'|'field'|'call'|'ref'|'new'|'type'|'import'|'case', node, ctx, ... }
//
// ctx = { unit, path, cls, typeVars, locals }. `locals` is a linked list, innermost first: { kind: 'local'|'type'|'class', name, prev, ... }.
'use strict';

function locate(unit, path, offset) {
  let found = null;
  const hit = node => node && node.ns <= offset && offset <= node.ne;
  const at = node => node && node.s <= offset && offset <= node.e;
  const set = value => { if (!found) found = value; };
  const declaration = (node, ctx) => { if (hit(node)) set({ t: 'decl', node, ctx }); };
  const push = (ctx, entry) => ({ ...ctx, locals: { ...entry, prev: ctx.locals } });

  function typeRef(ref, ctx) {
    if (!ref || found) return;
    for (const annotation of ref.annotations || []) annotationUse(annotation, ctx);
    ref.parts.forEach((part, index) => {
      if (at(part) && part.e > part.s) set({ t: 'type', ref, index, ctx });
      for (const arg of part.args || []) typeRef(arg, ctx);
    });
  }

  function annotationUse(annotation, ctx) {
    typeRef(annotation.ref, ctx);
    for (const arg of annotation.args) expression(arg, ctx);
  }
  const annotations = (node, ctx) => { for (const a of node.annotations || []) annotationUse(a, ctx); };

  const withTypeVars = (ctx, params) => {
    if (!params || !params.length) return ctx;
    const typeVars = new Map(ctx.typeVars);
    const inner = { ...ctx, typeVars };
    for (const p of params) typeVars.set(p.name, { param: p, ctx: inner });
    return inner;
  };

  function typeDeclaration(decl, outer) {
    if (found) return;
    if (!decl.parent) decl.parent = outer.cls;
    decl.locals = outer.locals;
    let ctx = withTypeVars({ ...outer, cls: decl }, decl.typeParams);
    ctx = push(ctx, { kind: 'class', cls: decl });
    if (decl.name) declaration(decl, ctx);
    annotations(decl, outer);
    for (const p of decl.typeParams) { declaration(p, ctx); for (const b of p.bounds) typeRef(b, ctx); }
    if (decl.kind !== 'anonymous') for (const ref of [...decl.extends, ...decl.implements]) typeRef(ref, ctx);
    for (const member of decl.members) {
      if (found) return;
      if (member.kind === 'type') { typeDeclaration(member.decl, ctx); continue; }
      annotations(member, ctx);
      if (member.kind === 'init') { if (member.body) statement(member.body, ctx); continue; }
      declaration(member, ctx);
      if (member.kind === 'enumconst') {
        for (const arg of member.args) expression(arg, ctx);
        if (member.decl) typeDeclaration(member.decl, ctx);
        continue;
      }
      const inner = withTypeVars(ctx, member.typeParams);
      for (const p of member.typeParams || []) { declaration(p, inner); for (const b of p.bounds) typeRef(b, inner); }
      typeRef(member.type, inner);
      for (const t of member.throws || []) typeRef(t, inner);
      if (member.init) expression(member.init, inner);
      let scope = inner;
      for (const p of member.params || []) {
        if (!member.compact) { annotations(p, inner); declaration(p, inner); typeRef(p.type, inner); }
        scope = push(scope, { kind: 'local', name: p.name, node: p, type: p.type, dims: p.varargs ? 1 : 0, ctx: inner });
      }
      if (member.body) statement(member.body, scope);
    }
  }

  function local(ctx, node, more) {
    return push(ctx, { kind: 'local', name: node.name, node, ctx, ...more });
  }

  // Returns the context after the statement (with what it declared).
  function statement(node, ctx) {
    if (!node || found) return ctx;
    switch (node.k) {
      case 'block': {
        // Nothing to find in a block the cursor is not in, and nothing it declares is visible after it.
        if (!at(node)) return ctx;
        let inner = ctx;
        for (const child of node.body) inner = statement(child, inner);
        return ctx;
      }
      case 'local': {
        for (const a of node.annotations || []) annotationUse(a, ctx);
        typeRef(node.type, ctx);
        let after = ctx;
        for (const v of node.vars) {
          declaration(v, after);
          expression(v.init, after);
          after = local(after, v, { type: node.type, dims: v.dims, init: v.init });
        }
        return after;
      }
      case 'expr': return expression(node.expr, ctx);
      case 'multi': {
        let after = ctx;
        for (const e of node.exprs) after = expression(e, after);
        statement(node.body, after);
        return after;
      }
      case 'if': {
        const after = expression(node.cond, ctx);
        statement(node.then, after);
        statement(node.else, after);
        return after;
      }
      case 'loop': {
        const after = expression(node.cond, ctx);
        statement(node.body, after);
        return ctx;
      }
      case 'for': {
        let inner = ctx;
        for (const init of node.init) inner = statement(init, inner);
        inner = expression(node.cond, inner);
        for (const update of node.update) expression(update, inner);
        statement(node.body, inner);
        return ctx;
      }
      case 'foreach': {
        typeRef(node.type, ctx);
        expression(node.expr, ctx);
        if (!node.variable) return ctx;
        declaration(node.variable, ctx);
        statement(node.body, local(ctx, node.variable, { type: node.type, dims: node.variable.dims, iterable: node.expr }));
        return ctx;
      }
      case 'try': {
        let inner = ctx;
        for (const resource of node.resources) inner = statement(resource, inner);
        statement(node.block, inner);
        for (const one of node.catches) {
          for (const t of one.types) typeRef(t, ctx);
          let scope = ctx;
          if (one.name) { declaration(one.name, ctx); scope = local(ctx, one.name, { type: one.types[0] || null }); }
          statement(one.body, scope);
        }
        statement(node.finally, ctx);
        return ctx;
      }
      case 'localtype': {
        const after = push(ctx, { kind: 'type', name: node.decl.name, decl: node.decl });
        typeDeclaration(node.decl, after);
        return after;
      }
      default: return ctx;
    }
  }

  function pattern(node, ctx) {
    typeRef(node.type, ctx);
    let after = ctx;
    for (const inner of node.nested) after = pattern(inner, after);
    if (node.binding) {
      declaration(node.binding, after);
      after = local(after, node.binding, { type: node.type, dims: 0 });
    }
    return after;
  }

  // Returns the context after the expression (pattern bindings stay visible).
  function expression(node, ctx) {
    if (!node || found) return ctx;
    switch (node.k) {
      case 'name':
        if (at(node)) set({ t: 'name', node, ctx });
        return ctx;
      case 'field':
      case 'ref': {
        const after = expression(node.target, ctx);
        if (at(node)) set({ t: node.k, node, ctx });
        return after;
      }
      case 'call': {
        let after = expression(node.target, ctx);
        if (hit(node)) set({ t: 'call', node, ctx });
        for (const arg of node.args) after = expression(arg, after);
        return after;
      }
      case 'new': {
        expression(node.outer, ctx);
        if (node.type) {
          const last = node.type.parts[node.type.parts.length - 1];
          if (last && at(last)) set({ t: 'new', node, ctx });
          typeRef(node.type, ctx);
        }
        let after = ctx;
        for (const arg of node.args) after = expression(arg, after);
        if (node.body) typeDeclaration(node.body, ctx);
        return after;
      }
      case 'this':
      case 'super': typeRef(node.qualifier, ctx); return ctx;
      case 'type':
      case 'classlit': typeRef(node.type, ctx); return ctx;
      case 'cast': typeRef(node.type, ctx); for (const b of node.bounds || []) typeRef(b, ctx); return expression(node.expr, ctx);
      case 'paren': return expression(node.expr, ctx);
      case 'instanceof': {
        const after = expression(node.expr, ctx);
        if (node.pattern) return pattern(node.pattern, after);
        typeRef(node.type, after);
        return after;
      }
      case 'bin': { let after = ctx; for (const item of node.items) after = expression(item, after); return after; }
      case 'cond': {
        const after = expression(node.cond, ctx);
        expression(node.then, after);
        expression(node.else, after);
        return after;
      }
      case 'assign': return expression(node.value, expression(node.target, ctx));
      case 'array': { typeRef(node.type, ctx); let after = ctx; for (const item of node.items) after = expression(item, after); return after; }
      case 'index': return expression(node.index, expression(node.target, ctx));
      case 'lambda': {
        let inner = ctx;
        for (const p of node.params) {
          declaration(p, inner);
          typeRef(p.type, ctx);
          inner = local(inner, p, { type: p.type, dims: p.varargs ? 1 : 0 });
        }
        if (node.body && node.body.k === 'block') statement(node.body, inner);
        else expression(node.body, inner);
        return ctx;
      }
      case 'switch': {
        const selected = expression(node.selector, ctx);
        let inner = selected;
        for (const one of node.cases) {
          let scope = inner;
          for (const label of one.labels) {
            if (!label) continue;
            if (label.k === 'pattern') scope = pattern(label, scope);
            else if (label.k === 'name') { if (at(label)) set({ t: 'case', node: label, selector: node.selector, ctx: selected }); }
            else scope = expression(label, scope);
          }
          scope = expression(one.guard, scope);
          for (const child of one.body) scope = statement(child, scope);
          if (!one.labels.some(l => l && l.k === 'pattern')) inner = scope;
        }
        return ctx;
      }
      default: return ctx;
    }
  }

  for (const entry of unit.imports) {
    entry.parts.forEach((part, index) => { if (at(part)) set({ t: 'import', entry, index, ctx: null }); });
  }
  const ctx = { unit, path, cls: null, typeVars: new Map(), locals: null };
  for (const decl of unit.types) typeDeclaration(decl, ctx);
  return found;
}

module.exports = { locate };
