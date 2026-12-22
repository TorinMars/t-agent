// The members Lombok writes at compile time, as far as "Go to Definition" needs them: where to jump (the field, or the annotation) and what the
// call returns. Used only when no declaration of that name exists.
'use strict';

const LOG_ANNOTATIONS = new Set(['Slf4j', 'XSlf4j', 'Log4j', 'Log4j2', 'Log', 'CommonsLog', 'JBossLog', 'Flogger', 'CustomLog']);
const BUILDERS = new Set(['Builder', 'SuperBuilder']);

const find = (node, names) => (node.annotations || []).find(a => names.has(a.name)) || null;
const has = (node, ...names) => find(node, new Set(names)) !== null;
const capital = name => name.charAt(0).toUpperCase() + name.slice(1);
const fieldsOf = decl => decl.members.filter(m => m.kind === 'field' && !m.modifiers.has('static'));
const logAnnotation = decl => find(decl, LOG_ANNOTATIONS);

// The class annotation, constructor or static method that carries @Builder: { annotation, inputs: [field or parameter] }.
function builderOf(decl) {
  const own = find(decl, BUILDERS);
  if (own) return { annotation: own, inputs: fieldsOf(decl), inherits: own.name === 'SuperBuilder' };
  for (const member of decl.members) {
    if (member.kind !== 'ctor' && member.kind !== 'method') continue;
    const annotation = find(member, BUILDERS);
    if (annotation) return { annotation, inputs: member.params, inherits: false };
  }
  return null;
}

// A generated method of the class itself. -> { at, field, returns: 'field'|'self'|'void'|'builder' } or null.
function generated(decl, name, count) {
  const chained = has(decl, 'Accessors');
  const fluent = (decl.annotations || []).some(a => a.name === 'Accessors' && a.args.length > 0);
  for (const field of fieldsOf(decl)) {
    const bare = /^is[A-Z]/.test(field.name) ? field.name.slice(2) : capital(field.name);
    const getter = has(decl, 'Data', 'Value', 'Getter') || has(field, 'Getter');
    const setter = has(decl, 'Data', 'Setter') || has(field, 'Setter');
    if (getter && count === 0 && (name === `get${bare}` || name === `is${bare}` || (fluent && name === field.name))) return { at: field, field, returns: 'field' };
    if (setter && count === 1 && (name === `set${bare}` || (fluent && name === field.name))) return { at: field, field, returns: chained ? 'self' : 'void' };
    if (count === 1 && name === `with${bare}` && (has(decl, 'With', 'Wither') || has(field, 'With', 'Wither'))) return { at: field, field, returns: 'self' };
  }
  const builder = builderOf(decl);
  if (builder && count === 0 && name === 'builder') return { at: builder.annotation, field: null, returns: 'builder' };
  if (builder && count === 0 && name === 'toBuilder' && builder.annotation.args.length) return { at: builder.annotation, field: null, returns: 'builder' };
  return null;
}

// A method of the generated builder. -> { at, returns: 'builder'|'self' } or null.
function builderMethod(decl, name, count) {
  const builder = builderOf(decl);
  if (!builder) return null;
  if (name === 'build' && count === 0) return { at: builder.annotation, returns: 'self' };
  for (const input of builder.inputs) {
    if (input.name === name) return { at: input, returns: 'builder' };
    if (has(input, 'Singular') && (input.name === `${name}s` || input.name === `${name}es`)) return { at: input, returns: 'builder' };
    if (has(input, 'Singular') && name === `clear${capital(input.name)}`) return { at: input, returns: 'builder' };
  }
  return null;
}

module.exports = { generated, builderMethod, builderOf, logAnnotation };
