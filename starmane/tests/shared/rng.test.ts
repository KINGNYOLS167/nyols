import { describe, expect, it } from 'vitest';
import { makeRng, type RngState } from '../../src/shared/rng';

describe('rng', () => {
  it('is deterministic for a seed and resumable from state()', () => {
    const a = makeRng(42);
    const b = makeRng(42);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);

    const r = makeRng(7);
    r.next();
    r.next();
    const resumed = makeRng(r.state());
    expect(Array.from({ length: 10 }, () => resumed.next())).toEqual(
      Array.from({ length: 10 }, () => r.next()),
    );
  });

  it('state() is four 32-bit words that resume the sequence exactly', () => {
    const r = makeRng(7);
    for (let i = 0; i < 5; i++) r.next();
    const state = r.state();
    expect(state).toHaveLength(4);
    for (const w of state) expect(Number.isInteger(w) && w >= 0 && w < 2 ** 32).toBe(true);
    // The state survives a JSON round trip, as it does inside a saved GameState.
    const resumed = makeRng(JSON.parse(JSON.stringify(state)) as RngState);
    expect(Array.from({ length: 20 }, () => resumed.next())).toEqual(Array.from({ length: 20 }, () => r.next()));
    // Taking the state does not advance it, and the copy is not live.
    const again = r.state();
    r.next();
    expect(again).not.toEqual(r.state());
  });

  it('numeric seeds are deterministic and spread over all four words', () => {
    expect(makeRng(42).state()).toEqual(makeRng(42).state());
    expect(makeRng(42).state()).not.toEqual(makeRng(43).state());
    expect(new Set(makeRng(42).state()).size).toBe(4);
  });

  it('states that differ in one word give different sequences', () => {
    const base: RngState = [0x12345678, 0x9abcdef0, 0x0fedcba9, 0x87654321];
    const seq = (s: RngState) => {
      const r = makeRng(s);
      return Array.from({ length: 8 }, () => r.int(1_000_000));
    };
    for (let w = 0; w < 4; w++) {
      const changed = [...base] as RngState;
      changed[w] ^= 1;
      expect(seq(changed), `word ${w}`).not.toEqual(seq(base));
    }
    // Even an all-zero state runs, and does not repeat itself.
    const zero = makeRng([0, 0, 0, 0]);
    expect(new Set(Array.from({ length: 50 }, () => zero.next())).size).toBe(50);
  });

  it('next is in [0,1) and int is in [0,n)', () => {
    const r = makeRng(1);
    for (let i = 0; i < 500; i++) {
      const x = r.next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      const n = r.int(6);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(6);
    }
  });

  it('pick returns an element of the array', () => {
    const r = makeRng(3);
    const a = ['x', 'y', 'z'];
    for (let i = 0; i < 50; i++) expect(a).toContain(r.pick(a));
  });

  it('shuffle returns a permutation', () => {
    const r = makeRng(99);
    const a = Array.from({ length: 30 }, (_, i) => i);
    const s = r.shuffle(a.slice());
    expect([...s].sort((x, y) => x - y)).toEqual(a);
    expect(s).not.toEqual(a);
  });
});
