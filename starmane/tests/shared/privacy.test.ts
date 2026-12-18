import { describe, expect, it } from 'vitest';
import { apply, type Action } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import { filterEvent } from '../../src/shared/privacy';
import type { CardRef, GameState, Uid } from '../../src/shared/types';
import { viewFor } from '../../src/shared/view';
import { BOT_GAMES, playBotGame, scenario } from './helpers';

const cA: CardRef = { uid: 'c1', def: 'pebble' };
const cB: CardRef = { uid: 'c2', def: 'cinder' };

describe('filterEvent', () => {
  const drew: GameEvent = { seq: 1, type: 'drew', player: 'a', count: 2, cards: [cA, cB] };
  const took: GameEvent = { seq: 2, type: 'tookRandom', from: 'a', to: 'b', card: cA };

  it('drew cards visible only to the drawer', () => {
    expect(filterEvent(drew, 'a')).toEqual(drew);
    for (const viewer of ['b', 'c', null]) {
      const f = filterEvent(drew, viewer);
      expect(f).toEqual({ seq: 1, type: 'drew', player: 'a', count: 2 });
      expect(f).not.toHaveProperty('cards');
    }
  });

  it('tookRandom card visible only to the two players', () => {
    expect(filterEvent(took, 'a')).toEqual(took);
    expect(filterEvent(took, 'b')).toEqual(took);
    const f = filterEvent(took, 'c');
    expect(f).toEqual({ seq: 2, type: 'tookRandom', from: 'a', to: 'b' });
    expect(f).not.toHaveProperty('card');
  });

  it('spectator (null) sees no hidden cards', () => {
    expect(JSON.stringify(filterEvent(drew, null))).not.toContain('c1');
    expect(JSON.stringify(filterEvent(took, null))).not.toContain('c1');
  });

  it('never mutates the input and leaves public events equal', () => {
    const before = JSON.stringify([drew, took]);
    filterEvent(drew, 'c');
    filterEvent(took, 'c');
    expect(JSON.stringify([drew, took])).toBe(before);
    const pub: GameEvent = { seq: 3, type: 'cardPlayed', player: 'a', card: cA };
    expect(filterEvent(pub, 'c')).toEqual(pub);
    const noCards: GameEvent = { seq: 4, type: 'drew', player: 'a', count: 1 };
    expect(filterEvent(noCards, 'c')).toEqual(noCards);
  });

  it('a scripted Duchess Gilda and Wishing Well leak no hand uid to the third player', () => {
    let s: GameState = scenario({
      players: 3,
      hands: { 0: ['duchess-gilda', 'wishing-well'], 1: ['bramble', 'frostfern'], 2: ['cinder'] },
      deck: ['pebble', 'tidewhisk', 'dunemist'],
      playsLeft: 2,
    });
    const uid = (id: string, def: string) => s.players.find((p) => p.id === id)!.hand.find((c) => c.def === def)!.uid;
    const all: GameEvent[] = [];
    const leaks: string[] = [];
    const step = (who: string, intent: object) => {
      const r = apply(s, who, { ...intent, promptId: s.prompt?.id ?? -1 } as Action);
      if (!r.ok) throw new Error(r.error);
      s = r.state;
      all.push(...r.events);
      const hidden = [...s.players[0].hand, ...s.players[1].hand].map((c) => c.uid);
      for (const e of r.events) {
        const json = JSON.stringify(filterEvent(e, 'p2'));
        for (const h of hidden) if (json.includes(`"${h}"`)) leaks.push(`${e.type}:${h}`);
      }
    };
    step('p0', { type: 'play', card: uid('p0', 'duchess-gilda') });
    step('p1', { type: 'pass' });
    step('p2', { type: 'pass' });
    step('p0', { type: 'choose', choice: { player: 'p1' } });
    step('p0', { type: 'play', card: uid('p0', 'wishing-well') });
    step('p1', { type: 'pass' });
    step('p2', { type: 'pass' });

    // The script really produced the hidden-card events, and p0 does see them.
    const took = all.find((e) => e.type === 'tookRandom');
    const drewEv = all.find((e) => e.type === 'drew');
    expect(took && 'card' in took && took.card).toBeTruthy();
    expect(drewEv && 'cards' in drewEv && drewEv.cards).toBeTruthy();
    expect(filterEvent(drewEv!, 'p0')).toEqual(drewEv);
    expect(leaks).toEqual([]);
  });
});

describe('viewFor after the game ends', () => {
  it('reports no chain once there are winners', () => {
    const s = scenario({ players: 2, hands: { 0: ['wishing-well'] } });
    s.chain = [{ card: { uid: 'x1', def: 'wishing-well' }, player: 'p0' }];
    expect(viewFor(s, 'p0').chain).not.toBeNull();
    s.winners = ['p0'];
    expect(viewFor(s, 'p0').chain).toBeNull();
    expect(viewFor(s, null).chain).toBeNull();
  });
});

/** Cards everyone can see: Stables, discard, Cradle and chain. */
const publicUids = (s: GameState): Uid[] =>
  [...s.players.flatMap((p) => p.stable), ...s.discard, ...s.cradle, ...(s.chain ?? []).map((item) => item.card)].map(
    (c) => c.uid,
  );

/** Keys whose string values are never card uids. */
const NOT_UIDS = new Set(['type', 'def', 'name', 'kind', 'purpose', 'reason']);

/** Calls `found` with every string in `x` that could be a card uid. */
function eachString(x: unknown, found: (s: string) => void, key = ''): void {
  if (typeof x === 'string') {
    if (!NOT_UIDS.has(key)) found(x);
  } else if (Array.isArray(x)) {
    for (const v of x) eachString(v, found, key);
  } else if (typeof x === 'object' && x !== null) {
    for (const k in x) eachString((x as Record<string, unknown>)[k], found, k);
  }
}

describe('privacy over bot games', () => {
  it('no event or view shows a viewer a card in another hand or the deck', { timeout: 20_000 }, () => {
    const leaks: string[] = [];
    let hiddenEvents = 0;
    for (const { seed, players } of BOT_GAMES.slice(0, 100)) {
      const viewers: (string | null)[] = [...Array.from({ length: players }, (_, i) => `p${i}`), null];
      const check = (before: GameState | null, after: GameState, events: GameEvent[]) => {
        const states = before ? [before, after] : [after];
        // Public at some point in the step: in a public zone before or after, or reshuffled from the discard
        // (every card in the deck after a reshuffle, and every card drawn after it, came from the discard).
        const seen = new Set(states.flatMap(publicUids));
        const reshuffle = events.findIndex((e) => e.type === 'deckReshuffled');
        if (reshuffle >= 0) {
          for (const c of after.deck) seen.add(c.uid);
          for (const e of events.slice(reshuffle)) if (e.type === 'drew') for (const c of e.cards ?? []) seen.add(c.uid);
        }
        // Who held each never-public card, before or after the step: a player, or null for the deck.
        const holders = new Map<Uid, Set<string | null>>();
        const hold = (uid: Uid, who: string | null) => {
          if (seen.has(uid)) return;
          if (!holders.has(uid)) holders.set(uid, new Set());
          holders.get(uid)!.add(who);
        };
        for (const s of states) {
          for (const p of s.players) for (const c of p.hand) hold(c.uid, p.id);
          for (const c of s.deck) hold(c.uid, null);
        }
        for (const viewer of viewers) {
          // Hidden from the viewer: a never-public card that was not in their own hand before or after the step.
          for (const e of events)
            eachString(filterEvent(e, viewer), (u) => {
              const who = holders.get(u);
              if (who && !(viewer !== null && who.has(viewer))) leaks.push(`seed ${seed}: ${e.type} shows ${u} to ${viewer}`);
            });
          // The view the server sends next shows no other hand and no deck card.
          const secret = new Set(
            [...after.players.filter((p) => p.id !== viewer).flatMap((p) => p.hand), ...after.deck].map((c) => c.uid),
          );
          eachString(viewFor(after, viewer), (u) => {
            if (secret.has(u)) leaks.push(`seed ${seed}: the view shows ${u} to ${viewer}`);
          });
        }
        hiddenEvents += events.filter((e) => e.type === 'drew' || e.type === 'tookRandom').length;
      };
      const { start } = playBotGame({ seed, players, onStep: ({ before, after, events }) => check(before, after, events) });
      check(null, start.state, start.events);
    }
    expect(leaks.slice(0, 10)).toEqual([]);
    // The games really produced hidden-card events to check.
    expect(hiddenEvents).toBeGreaterThan(1000);
  });
});
