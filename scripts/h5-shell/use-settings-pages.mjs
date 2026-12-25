// The stack of pages opened from Settings, as Settings.jsx holds it ("A page opened from Settings" in docs/design/page-navigation.md): who is on it, what each entry remembers of
// where it was opened from, and the question about unsaved edits before an entry goes. The pure part is settings-pages.mjs; PluginMarketGroup.jsx draws the pages (PanelPage.jsx).
import { useEffect, useRef, useState } from 'react';
import { hasRow, linkedIds, planStack, pushedIds, ATTENTION_PAGE_ID } from './settings-pages.mjs';

const EMPTY = { pages: [], leaving: [], outside: 0, popped: 0, returned: 0, back: null };

// `open`: whether Settings is open. `sections`: the home's rows. `wide`: the computer's layout. `pane`: the pane that scrolls on a computer.
// `onEmptied(list)`: the last page went (`list`: it was a link to a page with a row of its own, so a phone returns to the list).
export function useSettingsPages({ ui, open, wide, sections, pane, onEmptied }) {
  const [stack, setStack] = useState(EMPTY);
  const latest = useRef({});
  latest.current = { stack, wide, sections };
  const seq = useRef(0);
  // Opened again while it was still on its way out: nothing of the last visit stays.
  const was = useRef(open);
  useEffect(() => {
    if (open && !was.current) { latest.current.stack = EMPTY; setStack(EMPTY); }
    was.current = open;
  }, [open]);

  // Makes the stack hold `ids`. The entries that go are asked about first when they hold edits that are not saved. `outside`: asked for from outside the pages (a row, a link, the
  // guide), so what the page reads is read again. `link`: a page asked for by its address. `restore`: a step back (the place and focus of before come back). `done`: what follows, when the change happens.
  const change = (ids, { outside = false, link = false, restore = false, done } = {}) => {
    const { removed } = planStack(latest.current.stack.pages, ids);
    const run = () => {
      const { stack: now, wide: isWide, sections: rows } = latest.current;
      const plan = planStack(now.pages, ids);
      const from = { focus: document.activeElement, scroll: pane.current ? pane.current.scrollTop : 0 };
      const added = plan.added.map(id => { seq.current += 1; return { id, key: seq.current, link, from }; });
      const next = {
        pages: [...plan.kept, ...added],
        leaving: isWide ? [] : [...now.leaving, ...plan.removed],
        outside: now.outside + (outside ? 1 : 0),
        popped: now.popped + (plan.removed.length && !added.length ? 1 : 0),
        returned: now.returned + (restore && plan.removed.length ? 1 : 0),
        back: restore && plan.removed.length ? plan.removed[0].from : now.back,
      };
      latest.current.stack = next;
      setStack(next);
      if (!next.pages.length && plan.removed.length) onEmptied(plan.removed[0].link && hasRow(rows, plan.removed[0].id));
      if (done) done();
    };
    const leave = removed.length && ui.settingsLeave ? ui.settingsLeave({ pages: removed.map(entry => entry.id) }) : true;
    if (leave === true) run(); else void leave.then(ok => { if (ok) run(); });
  };
  const ids = () => latest.current.stack.pages.map(entry => entry.id);
  // Only a computer has the list beside the page, where a page with a row is a peer of a group; on a phone every page is one more sub-page.
  const row = id => latest.current.wide && hasRow(latest.current.sections, id);
  const push = (id, options) => change(pushedIds(ids(), id, row(id)), options);
  const link = (id, options) => {
    const next = linkedIds(ids(), id, row(id));
    change(next, { ...options, outside: true, link: true });
  };
  // A link that turns out to be a notifier's once the plugins are read: T-Attention's page goes under it.
  const under = () => {
    const now = latest.current.stack;
    if (now.pages.length === 1 && now.pages[0].link) change([ATTENTION_PAGE_ID, now.pages[0].id]);
  };
  const pop = () => change(ids().slice(0, -1), { restore: true }); // a step back: the page under it is as it was left
  const clear = options => change([], options);
  // A page that is gone by itself (its plugin was removed everywhere): nothing is asked.
  const drop = id => setStack(now => ({ ...now, pages: now.pages.filter(entry => entry.id !== id) }));
  const forget = key => setStack(now => ({ ...now, leaving: now.leaving.filter(entry => entry.key !== key) }));
  return { stack, push, link, under, pop, clear, drop, forget };
}
