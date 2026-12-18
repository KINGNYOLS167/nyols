import { DECK_LIST, FOALS } from './cards';
import { makeRng, type RngState } from './rng';
import type { CardRef, GameState, PlayerState, PlayerStats } from './types';

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function setupGame(players: { id: string; name: string }[], seed: number | RngState): GameState {
  if (players.length < 2 || players.length > 6) throw new Error('Starmane needs 2 to 6 players');
  const rng = makeRng(seed);
  const defs = rng.shuffle([...DECK_LIST]);

  // Uids are drawn after shuffling so their order says nothing about identity.
  const used = new Set<string>();
  const uid = (): string => {
    for (;;) {
      let s = '';
      for (let i = 0; i < 4; i++) s += ID_CHARS[rng.int(ID_CHARS.length)];
      if (!used.has(s)) {
        used.add(s);
        return s;
      }
    }
  };
  const deck: CardRef[] = defs.map((def) => ({ uid: uid(), def }));
  const foals: CardRef[] = FOALS.map((def) => ({ uid: uid(), def }));

  const ps: PlayerState[] = players.map((p, seat) => ({
    id: p.id,
    name: p.name,
    seat,
    hand: [],
    stable: [foals[seat]],
  }));
  for (const p of ps) p.hand = deck.splice(0, 5);

  const first = ps[rng.int(ps.length)].id;
  const stats: Record<string, PlayerStats> = {};
  for (const p of ps)
    stats[p.id] = { cardsPlayed: 0, unicornsSummoned: 0, destroyed: 0, stolen: 0, cancels: 0 };

  return {
    players: ps,
    deck,
    discard: [],
    cradle: foals.slice(ps.length),
    turn: { player: first, number: 1, playsLeft: 1, played: 0 },
    prompt: null,
    chain: null,
    steps: [{ t: 'startTurn' }],
    winners: null,
    stats,
    rng: rng.state(),
    nextPromptId: 1,
    eventSeq: 0,
  };
}
