import { describe, expect, it } from 'vitest';
import { makeRng } from '../../src/shared/rng';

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
