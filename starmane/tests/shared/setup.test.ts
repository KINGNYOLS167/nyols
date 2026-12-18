import { describe, expect, it } from 'vitest';
import { CARDS, DECK_LIST } from '../../src/shared/cards';
import { makeRng } from '../../src/shared/rng';
import { setupGame } from '../../src/shared/setup';

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 'abcdef'[i], name: `P${i}` }));

describe('setupGame', () => {
  it('gives each player a foal and 5 cards', () => {
    const s = setupGame(mk(4), 7);
    for (const p of s.players) {
      expect(p.stable).toHaveLength(1);
      expect(CARDS[p.stable[0].def].kind).toBe('foal');
      expect(p.hand).toHaveLength(5);
    }
    expect(s.deck).toHaveLength(45);
    expect(s.cradle).toHaveLength(2);
    expect(s.turn).toEqual({ player: s.turn.player, number: 1, playsLeft: 1, played: 0 });
    expect(s.steps).toEqual([{ t: 'startTurn' }]);
  });

  it('first player and order depend on the seed', () => {
    const firsts = new Set<string>();
    const decks = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const s = setupGame(mk(4), seed);
      firsts.add(s.turn.player);
      decks.add(s.deck.map((c) => c.def).join());
    }
    expect(firsts.size).toBeGreaterThan(1);
    expect(decks.size).toBeGreaterThan(1);
    const a = setupGame(mk(4), 5);
    expect(setupGame(mk(4), 5)).toEqual(a);
  });

  it('uids are unique and do not reveal card identity', () => {
    const smallest = new Set<string>();
    for (let seed = 1; seed <= 50; seed++) {
      const s = setupGame(mk(2), seed);
      const all = [...s.deck, ...s.cradle, ...s.players.flatMap((p) => [...p.hand, ...p.stable])];
      expect(all).toHaveLength(71);
      expect(new Set(all.map((c) => c.uid)).size).toBe(71);
      for (const c of all) {
        expect(c.uid).toMatch(/^[a-z0-9]{4}$/);
        expect(c.uid).not.toContain(c.def);
      }
      smallest.add([...all].sort((x, y) => (x.uid < y.uid ? -1 : 1))[0].def);
    }
    expect(smallest.size).toBeGreaterThan(1);
  });

  it('draws uids only after shuffling, so uid order carries no identity', () => {
    for (const seed of [1, 2, 3, 40]) {
      const rng = makeRng(seed);
      const shuffled = rng.shuffle([...DECK_LIST]);
      const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
      let first = '';
      for (let i = 0; i < 4; i++) first += chars[rng.int(chars.length)];
      const s = setupGame(mk(2), seed);
      const all = [...s.players.flatMap((p) => p.hand), ...s.deck];
      expect(all.map((c) => c.def).sort()).toEqual([...DECK_LIST].sort());
      // The first uid drawn is the stream position right after the shuffle.
      expect(s.players[0].hand[0].uid).toBe(first);
      expect(s.players[0].hand[0].def).toBe(shuffled[0]);
    }
  });

  it('rejects bad player counts', () => {
    expect(() => setupGame(mk(1), 1)).toThrow();
    expect(() => setupGame([...mk(6), { id: 'g', name: 'G' }], 1)).toThrow();
    expect(setupGame(mk(6), 1).cradle).toHaveLength(0);
  });
});
