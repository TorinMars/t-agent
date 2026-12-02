'use strict';
// The sentences of a workflow (package C): `stepText(step)` for the person and the page, `targetText(target)` for the CLI, `slug(text)` for input
// names. Pure functions, no I/O. See "Making one from a recording" in docs/design/browser-workflows.md.

const NAME_MAX = 40;

const flat = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
// Text cut to `max` characters, the last one being the ellipsis when something was cut.
const cut = (value, max = NAME_MAX) => {
  const text = flat(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

// A template as the person reads it: {{search}} -> {search}.
const showTemplate = text => String(text == null ? '' : text).replace(/\{\{\s*([^{}]*?)\s*\}\}/g, '{$1}');

// "acme.example/reports": no scheme, no query, no fragment, no trailing slash. A text that is not an address is returned cut.
function hostPath(url) {
  const text = flat(url).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[?#]/)[0].replace(/\/+$/, '');
  return text || flat(url);
}

// A typed or chosen value: an input alone as {name}, any other text in curved quotes (cut).
function valueText(text) {
  const raw = String(text == null ? '' : text);
  if (/^\{\{[^{}]*\}\}$/.test(raw.trim())) return showTemplate(raw.trim());
  return `“${cut(showTemplate(raw))}”`;
}

// The element of a step in a sentence: its name in curved quotes, else "the button" (role, else tag).
function phrase(target) {
  if (!target || typeof target !== 'object') return 'the element';
  const name = cut(target.name || (Array.isArray(target.names) && target.names[0]) || '');
  if (name) return `“${name}”`;
  return `the ${flat(target.role) || flat(target.tag) || 'element'}`;
}

function stepText(step) {
  if (!step || typeof step !== 'object') return '';
  const t = step.target;
  switch (step.do) {
    case 'go': return `Go to ${hostPath(showTemplate(step.url))}`;
    case 'click': {
      const verb = step.button === 'right' ? 'Right-click' : step.button === 'middle' ? 'Middle-click' : Number(step.count) === 2 ? 'Double-click' : 'Click';
      return `${verb} ${phrase(t)}`;
    }
    case 'type': return step.text === '' ? `Clear ${phrase(t)}` : `Type ${valueText(step.text)} into ${phrase(t)}`;
    case 'select': {
      const values = Array.isArray(step.values) ? step.values : [];
      return `Choose ${values.map(valueText).join(', ')} in ${phrase(t)}`;
    }
    case 'check': return `${step.checked === false ? 'Uncheck' : 'Check'} ${phrase(t)}`;
    case 'press': return `Press ${[...(Array.isArray(step.modifiers) ? step.modifiers : []), step.key].filter(Boolean).join('+')}`;
    case 'wait': {
      const wanted = step.for && typeof step.for === 'object' ? step.for : {};
      if (wanted.text !== undefined) return `Wait for the text ${valueText(wanted.text)}`;
      if (wanted.selector !== undefined) return `Wait for the element css:${cut(wanted.selector, 80)}`;
      if (wanted.url !== undefined) return `Wait for the address ${cut(hostPath(wanted.url), 80)}`;
      return 'Wait';
    }
    case 'manual': return t ? `You fill ${phrase(t)} yourself` : `Do this yourself: ${cut(step.note, 80)}`;
    default: return flat(step.do);
  }
}

// `button "Export report"` for the CLI: the role (else the tag) and the name in straight quotes.
function targetText(target) {
  if (!target || typeof target !== 'object') return '';
  const kind = flat(target.role) || flat(target.tag) || 'element';
  const name = cut(target.name || (Array.isArray(target.names) && target.names[0]) || '');
  return name ? `${kind} "${name}"` : kind;
}

// An input name from a field's name: lower case, digits and "_", starting with a letter, at most 32 characters ("input" when nothing is left).
function slug(text, max = 32) {
  let name = flat(text).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (name && !/^[a-z]/.test(name)) name = `f_${name}`;
  name = name.slice(0, Math.max(1, max)).replace(/_+$/, '');
  return name || 'input';
}

module.exports = { stepText, targetText, slug, cut, hostPath };
