// The travel card (UI-SPEC-BUILDING 3.4): a jump to another space or level. The visitor is moved only behind the card, and only to a place
// that is drawn. Tested by tools/travel.test.mjs with a made-up card.
export const FADE = 150, HOLD = 500, WAIT = 1500;   // ms: the fade to basalt, how long the text stays at least, and how long it waits at most for the place
export const ZONE = 300, QUIET = 400;                // a zone's door (Aubin, 2 Dec 2026): 0.3 s to black, and the text only if the wait goes past 0.4 s
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// card: what draws it, { open(words), text(), ask(kind), close() }: ask('loading' | 'failed' | null) shows its message and buttons.
export function makeTravel(card) {
  let turn = 0, answer = () => {};
  return {
    asking: false,
    press(what) { answer(what); },   // 'retry' or 'cancel', from the buttons or Esc
    stop() { turn++; answer('replaced'); card.close(); this.asking = false; },   // Back during a jump
    // trip: { words, ready(), load() -> Promise<boolean>, arrive(), zone }. zone: across a zone's door, a plain fade to black and back, with
    // the text only when the new zone takes a while. Resolves to 'arrived', 'cancelled', or 'replaced' by a later one.
    async go({ words, ready, load, arrive, zone = false, stay = false }) {   // stay: nothing is drawn behind the card, so no Cancel
      const mine = ++turn, old = () => mine !== turn;
      answer('replaced');
      this.asking = false;
      card.ask(null);
      card.open(words, zone);
      await sleep(zone ? ZONE : FADE);
      if (old()) return 'replaced';
      if (!zone) card.text();
      const hold = sleep(zone ? 0 : HOLD), late = sleep(WAIT).then(() => null);
      let work = ready() ? Promise.resolve(true) : load(), ok;
      if (zone) ok = await Promise.race([work, sleep(QUIET).then(() => null)]);   // a zone in the cache: no text at all
      if (zone && ok !== true && !old()) card.text();
      if (ok !== true) ok = await Promise.race([work, late]);   // null: not yet
      await hold;
      while (!old() && ok !== true) {
        this.asking = true;
        card.ask(ok === null ? 'loading' : 'failed', stay);
        const pressed = new Promise((r) => { answer = r; });
        const got = await Promise.race(ok === null ? [work, pressed] : [pressed]);
        if (old()) return 'replaced';
        if (got === 'cancel' && stay) continue;
        if (got === 'cancel') { this.asking = false; card.close(); return 'cancelled'; }
        if (got === 'retry') { work = load(); ok = null; } else ok = got;
      }
      if (old()) return 'replaced';
      this.asking = false;
      answer = () => {};
      card.ask(null);
      arrive();
      card.close();
      return 'arrived';
    },
  };
}
