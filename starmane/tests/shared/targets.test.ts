import { describe, expect, it } from 'vitest';
import type { CardDefId } from '../../src/shared/cards';
import { canPlay, targetsFor } from '../../src/shared/targets';
import type { CardRef, GameState, Target } from '../../src/shared/types';
import { scenario } from './helpers';

const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
/** The first card with this def in the player's hand. */
const held = (s: GameState, id: string, def: CardDefId): CardRef => player(s, id).hand.find((c) => c.def === def)!;
/** Card targets for these defs in the player's Stable, in Stable order. */
const inStable = (s: GameState, id: string, ...defs: CardDefId[]): Target[] =>
  player(s, id)
    .stable.filter((c) => defs.includes(c.def))
    .map((c) => ({ card: c.uid }));

describe('targets', () => {
  it('curse needs another player as target; blessing and unicorn need none', () => {
    const curses: CardDefId[] = ['bog-chains', 'withering-ivy', 'lost-horseshoe', 'fog-of-doubt'];
    const s = scenario({
      players: 3,
      hands: { 0: [...curses, 'golden-horseshoe', 'twin-gallop', 'starlit-shield', 'bramble', 'lumen'], 1: curses },
    });
    for (const def of curses) {
      expect(targetsFor(s, 'p0', held(s, 'p0', def)), def).toEqual([{ player: 'p1' }, { player: 'p2' }]);
      expect(targetsFor(s, 'p1', held(s, 'p1', def)), def).toEqual([{ player: 'p0' }, { player: 'p2' }]);
    }
    for (const def of ['golden-horseshoe', 'twin-gallop', 'starlit-shield', 'bramble', 'lumen'] as CardDefId[])
      expect(targetsFor(s, 'p0', held(s, 'p0', def)), def).toBeNull();
    for (const c of player(s, 'p0').hand) expect(canPlay(s, 'p0', c.uid), c.def).toBe(true);
  });

  it('starfall cannot target thornback, starlit-shield stables, or your own unicorns; with no legal target it cannot be played', () => {
    const s = scenario({
      players: 4,
      hands: { 0: ['starfall', 'lasso-of-light'] },
      stables: {
        0: ['foal-1', 'bramble'],
        1: ['foal-2', 'thornback', 'cinder', 'golden-horseshoe'],
        2: ['foal-3', 'starlit-shield', 'pebble', 'lumen'],
        3: ['foal-4', 'bog-chains'],
      },
    });
    const starfall = held(s, 'p0', 'starfall');
    expect(targetsFor(s, 'p0', starfall)).toEqual([
      ...inStable(s, 'p1', 'foal-2', 'cinder'),
      ...inStable(s, 'p3', 'foal-4'),
    ]);
    expect(canPlay(s, 'p0', starfall.uid)).toBe(true);

    // Lasso of Light steals, so protection from destruction does not matter.
    expect(targetsFor(s, 'p0', held(s, 'p0', 'lasso-of-light'))).toEqual([
      ...inStable(s, 'p1', 'foal-2', 'thornback', 'cinder'),
      ...inStable(s, 'p2', 'foal-3', 'pebble', 'lumen'),
      ...inStable(s, 'p3', 'foal-4'),
    ]);

    const opponentStables: CardDefId[][] = [['thornback'], ['foal-2', 'starlit-shield', 'cinder'], [], ['golden-horseshoe']];
    for (const stable of opponentStables) {
      const none = scenario({
        players: 2,
        hands: { 0: ['starfall'] },
        stables: { 0: ['foal-1', 'bramble'], 1: stable },
      });
      const card = held(none, 'p0', 'starfall');
      expect(targetsFor(none, 'p0', card), stable.join()).toEqual([]);
      expect(canPlay(none, 'p0', card.uid), stable.join()).toBe(false);
    }
  });

  it('cleansing-rain needs a curse in your stable; second-dawn needs a unicorn in discard; butterfingers needs another player with cards', () => {
    const spells: CardDefId[] = ['cleansing-rain', 'second-dawn', 'butterfingers'];
    // A curse in someone else's Stable, no unicorn in the discard, and only p0 holds cards.
    const none = scenario({
      players: 3,
      hands: { 0: spells },
      stables: { 0: ['foal-1', 'golden-horseshoe'], 1: ['foal-2', 'lost-horseshoe'] },
      discard: ['starfall', 'twin-gallop', 'fog-of-doubt'],
    });
    for (const def of spells) {
      const card = held(none, 'p0', def);
      expect(targetsFor(none, 'p0', card), def).toEqual([]);
      expect(canPlay(none, 'p0', card.uid), def).toBe(false);
    }

    const some = scenario({
      players: 3,
      hands: { 0: spells, 2: ['hold-your-horses'] },
      stables: { 0: ['foal-1', 'lost-horseshoe'] },
      discard: ['cinder', 'starfall', 'moonsong'],
    });
    expect(targetsFor(some, 'p0', held(some, 'p0', 'cleansing-rain'))).toBeNull();
    expect(targetsFor(some, 'p0', held(some, 'p0', 'second-dawn'))).toEqual([
      { card: some.discard[0].uid },
      { card: some.discard[2].uid },
    ]);
    expect(targetsFor(some, 'p0', held(some, 'p0', 'butterfingers'))).toBeNull();
    for (const def of spells) expect(canPlay(some, 'p0', held(some, 'p0', def).uid), def).toBe(true);
  });

  it('gust-of-wind targets any card in any stable; moonlit-swap another player; wishing-well needs none', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['gust-of-wind', 'moonlit-swap', 'wishing-well'] },
      stables: { 0: ['foal-1', 'twin-gallop'], 1: ['foal-2', 'bog-chains'], 2: [] },
    });
    expect(targetsFor(s, 'p0', held(s, 'p0', 'gust-of-wind'))).toEqual([
      ...inStable(s, 'p0', 'foal-1', 'twin-gallop'),
      ...inStable(s, 'p1', 'foal-2', 'bog-chains'),
    ]);
    expect(targetsFor(s, 'p0', held(s, 'p0', 'moonlit-swap'))).toEqual([{ player: 'p1' }, { player: 'p2' }]);
    expect(targetsFor(s, 'p0', held(s, 'p0', 'wishing-well'))).toBeNull();

    const bare = scenario({ players: 2, hands: { 0: ['gust-of-wind'] }, stables: { 0: [], 1: [] } });
    expect(canPlay(bare, 'p0', held(bare, 'p0', 'gust-of-wind').uid)).toBe(false);
  });

  it('instants are only responses, and canPlay needs the card in your own hand', () => {
    const s = scenario({ players: 2, hands: { 0: ['hold-your-horses', 'final-word'], 1: ['bramble'] } });
    for (const c of player(s, 'p0').hand) {
      expect(targetsFor(s, 'p0', c), c.def).toEqual([]);
      expect(canPlay(s, 'p0', c.uid), c.def).toBe(false);
    }
    const bramble = held(s, 'p1', 'bramble');
    expect(canPlay(s, 'p1', bramble.uid)).toBe(true);
    expect(canPlay(s, 'p0', bramble.uid)).toBe(false);
    expect(canPlay(s, 'p0', s.deck[0].uid)).toBe(false);
    expect(canPlay(s, 'p0', 'nope')).toBe(false);
  });
});
