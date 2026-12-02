// Back and Forward (UI-SPEC-BUILDING 6.2): one history entry for each place reached by a jump to another space or level, and one for each
// open panel. Walking, choices, language and stops within a place only change the current entry. Tested by tools/travel.test.mjs.
//   history   the browser's; `state` of each of ours is { tour: true, id, panels }
//   where()   the visitor's exact place, to come back to;  url() the address now;  go(place) brings the visitor to a place
//   panels()  how many panels are open;  close() closes the top one;  store  { get, set } for the places, so that a reload keeps them
export function makeJournal({ history, where, url, go, panels, close, store }) {
  const places = new Map(store.get() ?? []), old = history.state?.tour ? history.state : null;
  let cur = old ?? { tour: true, id: 1, panels: 0 }, moving = false, asked = false;
  let last = Math.max(cur.id, ...places.keys());   // ids only go up, so a new one never takes an old one's place
  if (!old) history.replaceState(cur, '', url());
  const save = () => { places.set(cur.id, where()); store.set([...places].slice(-50)); };

  // The panels on screen and the entries for them agree: one more entry for a panel that opened, one less for one that closed.
  function settle() {
    asked = false;
    if (moving) return;
    const n = panels();
    if (n > cur.panels) while (cur.panels < n) { cur = { ...cur, panels: cur.panels + 1 }; history.pushState(cur, '', url()); }
    else if (n < cur.panels) { moving = true; history.go(n - cur.panels); }
  }
  return {
    save,
    sync() { if (!asked) { asked = true; setTimeout(settle); } },   // after everything that this click closes and opens
    address() { history.replaceState(cur, '', url()); },            // the place in the address, a choice or the language
    // A jump to another space or level starts: the place it leaves is kept. From a panel, the panel's entry becomes the new place (true).
    jump() {
      save();
      const inPanel = cur.panels > 0;
      cur = { tour: true, id: ++last, panels: 0 };
      if (inPanel) history.replaceState(cur, '', url()); else history.pushState(cur, '', url());
      return inPanel;
    },
    back: () => history.back(),   // a jump that was cancelled: its entry goes, and the place it left comes back
    // The browser went to another entry of ours (popstate).
    moved(state) {
      moving = false;
      if (!state?.tour) return;
      const was = cur;
      cur = state;
      if (state.id !== was.id) { const p = places.get(state.id); if (p) go(p); }
      for (let n = panels(); n > state.panels; n--) close();
      if (panels() !== state.panels) this.sync();   // Forward to a panel that was closed: it stays closed
    },
  };
}
