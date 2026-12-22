'use strict';
// The component library of the design canvas ("Built: the design canvas (P3)" in docs/design/prototype-editing.md): small Material Design 2 parts of a phone
// screen as plain HTML, and the CSS kit they use. The kit is added to the prototype's shared css when the first component is placed, so the screens stay plain
// HTML and CSS that an agent can read with `tcli proto pull`. Its colours are custom properties a prototype can set. No Node module, no DOM.

const KIT_MARK = '/* t-agent md kit v1 */';
const KIT_CSS = `${KIT_MARK}
[class*="md-"] { box-sizing: border-box; font-family: Roboto, system-ui, sans-serif; letter-spacing: 0.01em; }
.md-appbar { display: flex; align-items: center; gap: 16px; min-height: 56px; padding: 0 16px; background: var(--md-primary, #6200ee); color: var(--md-on-primary, #fff); font-size: 20px; font-weight: 500; }
.md-button { display: inline-flex; align-items: center; justify-content: center; min-height: 36px; min-width: 64px; margin: 8px; padding: 0 16px; border: 1px solid transparent; border-radius: 4px; font-size: 14px; font-weight: 500; letter-spacing: 0.08em; text-transform: uppercase; cursor: pointer; }
.md-contained { background: var(--md-primary, #6200ee); color: var(--md-on-primary, #fff); box-shadow: 0 2px 4px rgba(0, 0, 0, 0.3); }
.md-outlined { background: transparent; color: var(--md-primary, #6200ee); border-color: rgba(0, 0, 0, 0.12); }
.md-text { background: transparent; color: var(--md-primary, #6200ee); }
.md-fab { position: fixed; right: 16px; bottom: 16px; width: 56px; height: 56px; border: 0; border-radius: 50%; background: var(--md-secondary, #03dac6); color: #000; font-size: 24px; box-shadow: 0 6px 10px rgba(0, 0, 0, 0.3); }
.md-field { display: block; margin: 8px 16px; padding: 8px 12px; border-bottom: 1px solid rgba(0, 0, 0, 0.42); border-radius: 4px 4px 0 0; background: rgba(0, 0, 0, 0.04); }
.md-field span { display: block; font-size: 12px; color: rgba(0, 0, 0, 0.6); }
.md-field input { width: 100%; border: 0; padding: 4px 0; background: transparent; font: inherit; font-size: 16px; }
.md-card { margin: 8px 16px; padding: 16px; border-radius: 4px; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3); }
.md-list { margin: 8px 0; }
.md-list-item { display: flex; align-items: center; gap: 16px; min-height: 48px; padding: 8px 16px; font-size: 16px; }
.md-chip { display: inline-flex; align-items: center; height: 32px; margin: 4px; padding: 0 12px; border-radius: 16px; background: rgba(0, 0, 0, 0.08); font-size: 14px; }
.md-switch-row, .md-check-row { display: flex; align-items: center; gap: 16px; min-height: 48px; padding: 0 16px; font-size: 16px; }
.md-switch-row span { flex: 1; }
.md-switch { appearance: none; position: relative; width: 36px; height: 14px; margin: 0 4px; border-radius: 7px; background: rgba(0, 0, 0, 0.38); }
.md-switch::after { content: ""; position: absolute; top: -3px; left: -2px; width: 20px; height: 20px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4); }
.md-switch:checked { background: rgba(98, 0, 238, 0.5); }
.md-switch:checked::after { transform: translateX(20px); background: var(--md-primary, #6200ee); }
.md-checkbox { width: 18px; height: 18px; margin: 0; accent-color: var(--md-primary, #6200ee); }
.md-tabs, .md-bottom-nav { display: flex; }
.md-tabs { border-bottom: 1px solid rgba(0, 0, 0, 0.12); }
.md-tabs > * { flex: 1; padding: 14px 8px; text-align: center; font-size: 14px; font-weight: 500; text-transform: uppercase; color: rgba(0, 0, 0, 0.6); }
.md-tabs > .md-active { color: var(--md-primary, #6200ee); box-shadow: inset 0 -2px 0 var(--md-primary, #6200ee); }
.md-bottom-nav { position: sticky; bottom: 0; background: #fff; box-shadow: 0 -2px 4px rgba(0, 0, 0, 0.12); }
.md-bottom-nav > * { flex: 1; padding: 12px 8px; text-align: center; font-size: 12px; color: rgba(0, 0, 0, 0.6); }
.md-bottom-nav > .md-active { color: var(--md-primary, #6200ee); font-weight: 500; }
.md-image { display: flex; align-items: center; justify-content: center; height: 160px; margin: 8px 16px; border-radius: 4px; background: #e0e0e0; color: rgba(0, 0, 0, 0.54); font-size: 14px; }
.md-heading { margin: 16px 16px 8px; font-size: 24px; font-weight: 400; }
.md-body { margin: 8px 16px; font-size: 16px; line-height: 24px; color: rgba(0, 0, 0, 0.6); }
.md-divider { height: 1px; margin: 8px 0; border: 0; background: rgba(0, 0, 0, 0.12); }
.md-dialog { margin: 24px; padding: 24px 24px 8px; border-radius: 4px; background: #fff; box-shadow: 0 11px 24px rgba(0, 0, 0, 0.35); }
.md-dialog-title { margin: 0 0 16px; font-size: 20px; font-weight: 500; }
.md-dialog-actions { display: flex; justify-content: flex-end; margin: 16px -16px 0 0; }
`;

const component = (id, label, html) => Object.freeze({ id, label, html });
const item = text => `<div class="md-list-item">${text}</div>`;
// `label` is the English name in the library (translated by the page); the text inside a snippet is sample content of the prototype.
const COMPONENTS = Object.freeze([
  component('appbar', 'App bar', '<header class="md-appbar">Title</header>'),
  component('button', 'Button', '<button class="md-button md-contained">Button</button>'),
  component('button-outlined', 'Outlined button', '<button class="md-button md-outlined">Button</button>'),
  component('button-text', 'Text button', '<button class="md-button md-text">Button</button>'),
  component('fab', 'Floating button', '<button class="md-fab" aria-label="Add">+</button>'),
  component('field', 'Text field', '<label class="md-field"><span>Label</span><input type="text" placeholder="Text"></label>'),
  component('card', 'Card', '<div class="md-card">\n  <h2 class="md-dialog-title">Card title</h2>\n  <div>Supporting text of the card.</div>\n</div>'),
  component('list', 'List', `<div class="md-list">\n  ${item('First item')}\n  ${item('Second item')}\n  ${item('Third item')}\n</div>`),
  component('list-item', 'List item', item('List item')),
  component('chip', 'Chip', '<span class="md-chip">Chip</span>'),
  component('switch', 'Toggle switch', '<label class="md-switch-row"><span>Setting</span><input type="checkbox" class="md-switch" checked></label>'),
  component('checkbox', 'Checkbox', '<label class="md-check-row"><input type="checkbox" class="md-checkbox"><span>Option</span></label>'),
  component('tabs', 'Tabs', '<div class="md-tabs">\n  <div class="md-active">One</div>\n  <div>Two</div>\n  <div>Three</div>\n</div>'),
  component('bottom-nav', 'Bottom navigation', '<nav class="md-bottom-nav">\n  <div class="md-active">Home</div>\n  <div>Search</div>\n  <div>Profile</div>\n</nav>'),
  component('image', 'Image', '<div class="md-image">Image</div>'),
  component('heading', 'Heading', '<h1 class="md-heading">Heading</h1>'),
  component('body', 'Body text', '<p class="md-body">Body text that describes something.</p>'),
  component('divider', 'Divider', '<hr class="md-divider">'),
  component('dialog', 'Dialog', '<div class="md-dialog">\n  <h2 class="md-dialog-title">Dialog title</h2>\n  <div>What the dialog asks.</div>\n  <div class="md-dialog-actions">\n    <button class="md-button md-text">Cancel</button>\n    <button class="md-button md-text">OK</button>\n  </div>\n</div>'),
]);
const componentOf = id => COMPONENTS.find(entry => entry.id === id) || null;

// The shared css with the kit, added at the end and only when it is not there.
function addKit(css) {
  const text = String(css || '');
  if (text.includes(KIT_MARK)) return text;
  return text.trim() ? `${text.replace(/\s+$/, '')}\n\n${KIT_CSS}` : KIT_CSS;
}

module.exports = { KIT_MARK, KIT_CSS, COMPONENTS, componentOf, addKit };
