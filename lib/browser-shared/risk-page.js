// The page side of the risk classifier ("Risky actions: the classifier" in docs/design/browser-permissions.md).
// `inspectTarget(method, p)` is serialised by chrome.scripting.executeScript into the page's isolated world, so it must stay self-contained
// (no imports, no outer names). It describes the control a command would act on without scrolling or focusing anything.
// -> { found: false } | { found: true, ref, tag, role, type, name, text, value, title, href, download_attr, link_plain, is_submit, button_like,
//      editable, secret, is_file_input, frame, form, field_search, search_text, context, place, rect, fp };
//    for input.fill { found: true, fields, secret } (no ref, no fp).
// It installs globalThis.__tagentRisk = { check(guard, target) } on every call, for the guard of pageAction (page.js): the same code that
// takes the fingerprint checks it, so the two can never disagree.
export function inspectTarget(method, p) {
  const state = globalThis.__tagentPage ||= { refs: new Map(), next: 1 };
  state.ids ||= new WeakMap();
  state.last ||= [];
  // The window of an element, its root (a document or an open shadow root), and where the frames it is in put it in the top viewport.
  const style = element => (element.ownerDocument?.defaultView || globalThis).getComputedStyle(element);
  const offset = element => {
    let x = 0,
      y = 0;
    for (let doc = element.ownerDocument, n = 0; doc && doc !== document && n < 10; n++) {
      const frame = doc.defaultView?.frameElement;
      if (!frame) break;
      const rect = frame.getBoundingClientRect();
      x += rect.left + (frame.clientLeft || 0);
      y += rect.top + (frame.clientTop || 0);
      doc = frame.ownerDocument;
    }
    return { x, y };
  };
  const rectOf = element => {
    const rect = element.getBoundingClientRect(),
      shift = offset(element);
    return { x: rect.x + shift.x, y: rect.y + shift.y, w: rect.width, h: rect.height };
  };
  // Every element under a root, with what is inside open shadow roots and same-origin iframes. The inner elements follow their host or frame.
  const deep = (root, out = [], depth = 0) => {
    for (const element of root.querySelectorAll('*')) {
      if (out.length >= 50000) break;
      out.push(element);
      if (depth >= 8) continue;
      if (element.shadowRoot) deep(element.shadowRoot, out, depth + 1);
      if (element.localName === 'iframe' || element.localName === 'frame') {
        let doc = null;
        try {
          doc = element.contentDocument;
        } catch {/* Cross-origin. */}
        if (doc?.documentElement) deep(doc, out, depth + 1);
      }
    }
    return out;
  };
  // css: a selector also looks into open shadow roots and same-origin iframes when the document itself has no match.
  const deepQuery = selector => {
    const hit = document.querySelector(selector);
    if (hit) return hit;
    for (const element of deep(document)) {
      const inner = element.shadowRoot?.querySelector(selector) || ((element.localName === 'iframe' || element.localName === 'frame') && (() => {
        try {
          return element.contentDocument?.querySelector(selector);
        } catch {
          return null;
        }
      })());
      if (inner) return inner;
    }
    return null;
  };
  // The element at a point of the top viewport, inside shadow roots and same-origin iframes.
  const elementAt = (x, y) => {
    let element = document.elementFromPoint(x, y);
    for (let n = 0; element && n < 10; n++) {
      const inner = element.shadowRoot?.elementFromPoint?.(x - offset(element).x, y - offset(element).y);
      if (inner && inner !== element) {
        element = inner;
        continue;
      }
      if (element.localName === 'iframe' || element.localName === 'frame') {
        let doc = null;
        try {
          doc = element.contentDocument;
        } catch {/* Cross-origin. */}
        const rect = element.getBoundingClientRect();
        const shift = offset(element);
        const hit = doc?.elementFromPoint(x - shift.x - rect.left - (element.clientLeft || 0), y - shift.y - rect.top - (element.clientTop || 0));
        if (hit) {
          element = hit;
          continue;
        }
      }
      break;
    }
    return element;
  };
  const visible = element => !!(element.getClientRects().length && style(element).visibility !== 'hidden' && style(element).display !== 'none');
  // The ref of a DOM node: stable per node, the same map page.js uses, so a ref given here is a ref pageAction knows.
  const refOf = element => {
    let ref = state.ids.get(element);
    if (!ref || state.refs.get(ref) !== element) {
      ref = `e${state.next++}`;
      state.ids.set(element, ref);
      state.refs.set(ref, element);
    }
    return ref;
  };
  // The focused element, inside shadow roots and same-origin iframes (as page.js reads it for input.press).
  const focused = () => {
    let element = document.activeElement;
    for (let n = 0; element && n < 10; n++) {
      let inner = element.shadowRoot?.activeElement;
      if (!inner && (element.localName === 'iframe' || element.localName === 'frame')) {
        try {
          inner = element.contentDocument?.activeElement;
        } catch {/* Cross-origin. */}
      }
      if (!inner || inner === element) break;
      element = inner;
    }
    return element || null;
  };
  // Whether `element` is `node` or inside it, across open shadow roots and same-origin frames.
  const within = (element, node) => {
    for (let e = element, n = 0; e && n < 20; n++) {
      if (e === node || node.contains?.(e)) return true;
      const root = e.getRootNode ? e.getRootNode() : null;
      if (root && root !== document && root.host) {
        e = root.host;
        continue;
      }
      const doc = e.ownerDocument;
      const frame = doc && doc !== document ? doc.defaultView?.frameElement : null;
      if (frame) {
        e = frame;
        continue;
      }
      break;
    }
    return false;
  };
  const collapse = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const cut = (value, max) => collapse(value).slice(0, max);
  const HEADINGS = 'h1,h2,h3,h4,h5,h6';
  // The text of the nearest heading inside a root or before it.
  const headingText = root => {
    const inside = root.querySelector?.(HEADINGS);
    if (inside && collapse(inside.innerText)) return collapse(inside.innerText);
    for (let node = root; node; node = node.parentElement) {
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (/^H[1-6]$/.test(sibling.tagName || '') && collapse(sibling.innerText)) return collapse(sibling.innerText);
      }
    }
    return '';
  };
  const roleOf = element => element.getAttribute('role') || {
    button: 'button', a: 'link', textarea: 'textbox', select: 'combobox', main: 'main', nav: 'navigation', form: 'form', dialog: 'dialog',
    h1: 'heading', h2: 'heading', h3: 'heading',
  }[element.localName] || (element.localName === 'input' ? {
    checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button',
  }[String(element.type || '').toLowerCase()] || 'textbox' : '');
  // Whether a field is a password, card or code field. The same rule as secret() of page.js, plus the common autocomplete names
  // and the short numeric one-time-code inputs.
  const secretOf = element => {
    const get = name => (element.getAttribute ? element.getAttribute(name) || '' : '');
    const type = String(element.type || '').toLowerCase();
    const autocomplete = String(get('autocomplete')).toLowerCase();
    if (type === 'password') return true;
    if (['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year'].includes(autocomplete)) return true;
    if (/(token|secret|session|passw|pwd|api[-_]?key|auth|signature|csrf|xsrf|cookie|ticket|code_verifier)/i.test(`${get('name')} ${element.id || ''} ${autocomplete}`)) return true;
    const maxlength = Number(get('maxlength'));
    const identifiers = `${get('name')} ${element.id || ''}`;
    return String(get('inputmode')).toLowerCase() === 'numeric' && Number.isFinite(maxlength) && maxlength > 0 && maxlength <= 8 && /otp|pin|code|cvv|cvc/i.test(identifiers);
  };
  // The name of a control: aria-label, the text of aria-labelledby, its labels, alt, title, placeholder, the value of a submit button,
  // else its visible text. Whitespace collapsed, cut to 80.
  const nameOf = element => {
    const aria = element.getAttribute ? element.getAttribute('aria-label') : null;
    if (aria && collapse(aria)) return cut(aria, 80);
    const labelledby = element.getAttribute ? element.getAttribute('aria-labelledby') : null;
    if (labelledby) {
      const text = labelledby.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ');
      if (collapse(text)) return cut(text, 80);
    }
    const labels = element.labels ? [...element.labels] : [];
    if (labels.length) {
      const text = labels.map(label => label.innerText || '').join(' ');
      if (collapse(text)) return cut(text, 80);
    }
    const alt = element.getAttribute ? element.getAttribute('alt') : null;
    if (alt && collapse(alt)) return cut(alt, 80);
    const title = element.getAttribute ? element.getAttribute('title') : null;
    if (title && collapse(title)) return cut(title, 80);
    const placeholder = element.getAttribute ? element.getAttribute('placeholder') : null;
    if (placeholder && collapse(placeholder)) return cut(placeholder, 80);
    if (element.localName === 'input' && ['submit', 'button', 'reset'].includes(String(element.type || '').toLowerCase()) && String(element.value || '') !== '') return cut(element.value, 80);
    return cut(element.innerText || '', 80);
  };
  // The control an element belongs to: the first of it and its ancestors (at most 5 levels) that is one of these, else the element itself.
  // A label is described as its control, with the label's text as the name.
  const describe = hit => {
    const CONTROL = 'a[href], button, input, select, textarea, summary, label, [role=button], [role=link], [role=menuitem], [role=option], [role=tab], [role=switch], [role=checkbox], [contenteditable]';
    let control = hit;
    for (let node = hit, step = 0; node && step < 5; step++, node = node.parentElement) {
      if (node.matches?.(CONTROL)) {
        control = node;
        break;
      }
    }
    let name = null;
    if (control.localName === 'label') {
      name = cut(control.innerText || '', 80) || null;
      if (control.control) control = control.control;
    }
    const tag = control.localName;
    const type = typeof control.type === 'string' ? control.type : null;
    const typeLower = String(type || '').toLowerCase();
    const role = roleOf(control);
    if (!name) name = nameOf(control) || null;
    const secret = secretOf(control);
    // The value is never read from a text field or a secret one: only the visible label of a submit, button or reset input.
    const value = !secret && tag === 'input' && ['submit', 'button', 'reset'].includes(typeLower) ? String(control.value ?? '').slice(0, 80) : null;
    const href = typeof control.href === 'string' ? control.href : null;
    const rawHref = tag === 'a' && control.hasAttribute?.('href') ? String(control.getAttribute('href') || '').trim() : '';
    const formNode = control.form || null;
    let form = null;
    if (formNode) {
      const methodAttr = formNode.getAttribute('method');
      const hasPassword = !!formNode.querySelector('input[type="password"]');
      const hasFile = !!formNode.querySelector('input[type="file"]');
      form = {
        name: formNode.getAttribute('name') || null,
        method: methodAttr ? methodAttr.toLowerCase() : null,
        action: typeof formNode.action === 'string' ? formNode.action : null,
        has_password: hasPassword,
        has_file: hasFile,
        structural_search: !!(formNode.closest?.('[role="search"]') || formNode.querySelector('input[type="search"]') || (methodAttr && methodAttr.toLowerCase() === 'get' && !hasPassword && !hasFile)),
      };
    }
    const context = (() => {
      if (formNode) {
        const label = (formNode.getAttribute('aria-label') || '').trim() || (formNode.querySelector('legend') ? collapse(formNode.querySelector('legend').innerText) : '') || headingText(formNode) || formNode.getAttribute('name') || formNode.id || '';
        return label ? `In the form “${cut(label, 60)}”` : '';
      }
      const landmark = control.closest?.('[aria-label],main,nav,section,aside,[role="main"],[role="navigation"],[role="region"],[role="search"]');
      const label = (landmark && landmark.getAttribute ? landmark.getAttribute('aria-label') : '') || headingText(control);
      return label ? `In “${cut(label, 60)}”` : '';
    })();
    const rect = rectOf(hit);
    const centreX = rect.x + rect.w / 2,
      centreY = rect.y + rect.h / 2;
    const place = [
      centreY < (globalThis.innerHeight || 0) / 3 ? 'top' : centreY > (globalThis.innerHeight || 0) * 2 / 3 ? 'bottom' : 'middle',
      centreX < (globalThis.innerWidth || 0) / 3 ? 'left' : centreX > (globalThis.innerWidth || 0) * 2 / 3 ? 'right' : 'centre',
    ].join(' ');
    return {
      tag,
      role,
      type,
      name,
      text: cut(control.innerText || '', 80) || null,
      value,
      title: control.getAttribute?.('title') || null,
      href,
      download_attr: !!control.hasAttribute?.('download'),
      link_plain: !!(tag === 'a' && rawHref && !rawHref.startsWith('#') && !/^javascript:/i.test(rawHref) && /^https?:/i.test(href || '') && !control.closest?.('form')),
      is_submit: !!formNode && ((tag === 'button' && typeLower === 'submit') || (tag === 'input' && (typeLower === 'submit' || typeLower === 'image'))),
      button_like: tag === 'button' || role === 'button' || (tag === 'a' && !!control.hasAttribute?.('href')) || tag === 'summary' || (tag === 'input' && ['submit', 'button', 'image', 'reset'].includes(typeLower)),
      editable: control.isContentEditable === true,
      secret,
      is_file_input: typeLower === 'file',
      frame: (() => {
        if (!['iframe', 'frame', 'embed', 'object'].includes(hit.localName)) return null;
        let src = null;
        const raw = hit.getAttribute ? hit.getAttribute('src') : null;
        if (raw) {
          try {
            src = new URL(raw, location.href).href;
          } catch {
            src = null;
          }
        }
        return { src };
      })(),
      form,
      field_search: typeLower === 'search' || (control.getAttribute ? control.getAttribute('role') === 'searchbox' : false),
      search_text: cut([control.getAttribute?.('name'), control.id, control.getAttribute?.('placeholder'), control.getAttribute?.('aria-label'), formNode && formNode.getAttribute('name'), formNode && formNode.id, formNode && formNode.getAttribute('aria-label')].filter(Boolean).join(' '), 300),
      context,
      place,
      rect,
      // The fingerprint of the control: two inspections of the same control build the same string, and a change of its text, its kind,
      // its address or its form shows as a difference. The guard compares it in the same page.
      // An editable region with no name of its own is named by its text, which typing changes: its fingerprint leaves the name out.
      fp: [tag, role, type || '', control.isContentEditable === true && name === cut(control.innerText || '', 80) ? '' : String(name || '').toLowerCase(), href || '', form ? form.action || '' : '', form ? form.method || '' : ''].join('|'),
    };
  };
  // The fingerprint guard ("The fingerprint" in docs/design/browser-permissions.md): null to go on, else the error pageAction answers.
  // 1. the ref still names a connected node; 2. its control still has the fingerprint the person was asked about; 3. the focus, when the
  // question was about the focused element, is still there; 4. a point in the question is still on the node (or inside it); 5. an x,y
  // target still names the same node. A guard that asked the person answers TARGET_CHANGED, otherwise REF_NOT_FOUND.
  const check = (guard, target) => {
    guard = guard || {};
    const changed = () => (guard.asked === true
      ? 'TARGET_CHANGED: The page changed while the person was deciding; nothing was done'
      : 'REF_NOT_FOUND: Unknown or stale ref');
    const node = globalThis.__tagentPage?.refs?.get(guard.ref);
    if (!node || !node.isConnected) return changed();
    if (describe(node).fp !== guard.fp) return changed();
    if (guard.focus === true && focused() !== node) return changed();
    if (guard.point && Number.isFinite(guard.point.x) && Number.isFinite(guard.point.y)) {
      if (!within(elementAt(guard.point.x, guard.point.y), node)) return 'ELEMENT_NOT_INTERACTABLE: Another element covers the target';
    }
    if (target && Number.isFinite(target.x) && Number.isFinite(target.y) && elementAt(target.x, target.y) !== node) return changed();
    return null;
  };
  globalThis.__tagentRisk = { check };

  // The element of a target: a ref of __tagentPage, a selector (into open shadow roots and same-origin frames), the visible element whose
  // own text is the whole text, or the element at a point of the top viewport. No scrolling and no focusing (unlike target() of page.js).
  const resolve = target => {
    if (!target || typeof target !== 'object') return null;
    let element = null;
    if (target.ref) {
      element = state.refs.get(target.ref);
      if (!element || !element.isConnected) return null;
    } else if (target.selector) element = deepQuery(target.selector);
    else if (target.text) element = deep(document).filter(node => node.localName !== 'head' && visible(node)).find(node => (node.innerText || '').trim() === target.text && ![...node.children].some(child => (child.innerText || '').trim() === target.text));
    else if (Number.isFinite(target.x) && Number.isFinite(target.y)) element = elementAt(target.x, target.y);
    return element || null;
  };

  // input.fill: the fields are what matters (any secret one makes the fill secret), not the target of the command.
  if (method === 'input.fill') {
    if (!Array.isArray(p && p.fields)) return { found: false };
    let secret = false;
    for (const field of p.fields) {
      const element = resolve(field && field.target);
      if (element && describe(element).secret) secret = true;
    }
    return { found: true, fields: p.fields.length, secret };
  }
  // input.press is judged on the focused element (so are type --focused and a paste without a target), input.drag on the drop target,
  // everything else on the command's target.
  const onFocus = method === 'input.press' || (method === 'input.type' && !!p && p.focused === true) || (method === 'input.paste' && !(p && p.target));
  const hit = onFocus ? focused() : method === 'input.drag' ? resolve(p && p.to) : resolve(p && p.target);
  if (!hit) return { found: false };
  return { found: true, ref: refOf(hit), ...describe(hit) };
}
