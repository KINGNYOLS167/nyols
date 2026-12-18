import { describe, expect, it } from 'vitest';
import { CARDS, DECK_LIST, FOALS, isUnicornKind } from '../../src/shared/cards';

const SPEC_COUNTS: Record<string, number> = {
  bramble: 3, cinder: 3, tidewhisk: 3, dunemist: 3, pebble: 3, frostfern: 3,
  lumen: 1, thornback: 1, whisperwing: 1, 'duchess-gilda': 1, moonsong: 1, rascal: 1,
  starfall: 3, 'lasso-of-light': 2, 'wishing-well': 3, 'gust-of-wind': 2,
  'moonlit-swap': 1, 'second-dawn': 2, 'cleansing-rain': 2, butterfingers: 1,
  'hold-your-horses': 10, 'final-word': 2,
  'golden-horseshoe': 2, 'twin-gallop': 2, 'starlit-shield': 2,
  'bog-chains': 2, 'withering-ivy': 2, 'lost-horseshoe': 2, 'fog-of-doubt': 1,
};

describe('card catalogue', () => {
  it('deck has 65 cards with the spec counts', () => {
    expect(DECK_LIST.length).toBe(65);
    const counts: Record<string, number> = {};
    for (const id of DECK_LIST) counts[id] = (counts[id] ?? 0) + 1;
    expect(counts).toEqual(SPEC_COUNTS);
  });

  it('there are six foals and none are in the deck', () => {
    expect(FOALS).toEqual(['foal-1', 'foal-2', 'foal-3', 'foal-4', 'foal-5', 'foal-6']);
    for (const f of FOALS) {
      expect(CARDS[f].kind).toBe('foal');
      expect(DECK_LIST).not.toContain(f);
    }
  });

  it('every card has a name and text, and names are unique', () => {
    const defs = Object.values(CARDS);
    for (const d of defs) {
      expect(d.name.length).toBeGreaterThan(0);
      expect(d.text.length).toBeGreaterThan(0);
    }
    expect(new Set(defs.map((d) => d.name)).size).toBe(defs.length);
  });

  it('targets and characters follow the card kind', () => {
    expect(CARDS['starfall'].target).toBe('other-unicorn-destroyable');
    expect(CARDS['cleansing-rain'].target).toBe('self-has-curse');
    expect(CARDS['fog-of-doubt'].target).toBe('other-player');
    expect(CARDS['bramble'].character).toBe('bramble');
    expect(CARDS['foal-3'].character).toBe('foal-3');
    expect(CARDS['starfall'].character).toBeUndefined();
  });

  it('isUnicornKind covers foal, unicorn and mythic only', () => {
    expect(['foal', 'unicorn', 'mythic'].every((k) => isUnicornKind(k as never))).toBe(true);
    expect(['spell', 'blessing', 'curse', 'instant'].some((k) => isUnicornKind(k as never))).toBe(false);
  });
});
