/** Four 32-bit words: a generator's whole state. Plain data, so it can live in a GameState. */
export type RngState = [number, number, number, number];

export type Rng = {
  next(): number;
  int(n: number): number;
  pick<T>(a: readonly T[]): T;
  shuffle<T>(a: T[]): T[];
  /** A copy of the current state: makeRng(state()) resumes the sequence exactly. */
  state(): RngState;
};

/** splitmix32: spreads one 32-bit seed over as many well-mixed words as needed. */
function splitmix32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/**
 * sfc32 over a 128-bit state, so a game's seed cannot be found by trying every value. A number seed is
 * expanded to four words with splitmix32; an RngState resumes exactly. The fourth word is a counter, so even
 * an all-zero state runs.
 */
export function makeRng(seed: number | RngState): Rng {
  let a: number, b: number, c: number, d: number;
  if (typeof seed === 'number') {
    const word = splitmix32(seed);
    [a, b, c, d] = [word(), word(), word(), word()];
  } else {
    [a, b, c, d] = seed.map((w) => w >>> 0);
  }
  const next = (): number => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  return {
    next,
    int,
    pick: (arr) => arr[int(arr.length)],
    shuffle: (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    },
    state: () => [a >>> 0, b >>> 0, c >>> 0, d >>> 0],
  };
}
