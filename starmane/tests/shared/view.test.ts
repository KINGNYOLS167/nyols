import { describe, expect, it } from 'vitest';
import { setupGame } from '../../src/shared/setup';
import { unicornCount, viewFor, winTarget } from '../../src/shared/view';

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 'abcdef'[i], name: `P${i}` }));

describe('viewFor', () => {
  it('hides other hands and deck order', () => {
    const s = setupGame(mk(3), 3);
    const v = viewFor(s, 'a');
    expect(v.players[1].handCount).toBe(5);
    expect(v.players[1]).not.toHaveProperty('hand');
    expect(v.hand).toEqual(s.players[0].hand);
    const json = JSON.stringify(v);
    for (const c of [...s.players[1].hand, ...s.deck]) expect(json).not.toContain(c.uid);
    expect(v.deckCount).toBe(s.deck.length);
  });

  it('spectator sees no hand', () => {
    const v = viewFor(setupGame(mk(2), 1), null);
    expect(v.you).toBeNull();
    expect(v.hand).toEqual([]);
  });

  it('prompt options only go to the addressee', () => {
    const s = setupGame(mk(3), 1);
    s.prompt = {
      id: 1,
      kind: 'choose',
      player: 'b',
      purpose: 'rascal',
      options: [{ player: 'a' }],
      optional: false,
    };
    expect(viewFor(s, 'b').prompt).toMatchObject({ forYou: true, options: [{ player: 'a' }] });
    const other = viewFor(s, 'a').prompt!;
    expect(other.forYou).toBe(false);
    expect(other).not.toHaveProperty('options');
    expect(viewFor(s, null).prompt).not.toHaveProperty('options');
    s.prompt = { id: 2, kind: 'respond', eligible: ['a', 'c'], passed: ['c'] };
    expect(viewFor(s, 'a').prompt!.forYou).toBe(true);
    expect(viewFor(s, 'b').prompt).toMatchObject({ forYou: false, eligible: ['a', 'c'], passed: ['c'] });
    const pv = viewFor(s, 'b').prompt!;
    // Type-level: narrowing on kind exposes variant fields without casts.
    const eligible = pv.kind === 'respond' ? pv.eligible : [];
    expect(eligible).toEqual(['a', 'c']);
  });

  it('win target is 7, or 6 with six players, plus 1 per Fog of Doubt', () => {
    const s = setupGame(mk(3), 1);
    expect(winTarget(s, s.players[0])).toBe(7);
    s.players[0].stable.push({ uid: 'zzzz', def: 'fog-of-doubt' });
    expect(winTarget(s, s.players[0])).toBe(8);
    expect(unicornCount(s.players[0])).toBe(1);
    expect(winTarget(setupGame(mk(6), 1), setupGame(mk(6), 1).players[0])).toBe(6);
  });
});
