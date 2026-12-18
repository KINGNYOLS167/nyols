import { describe, expect, it } from 'vitest';
import { handLimit } from '../../src/shared/effects';
import type { CardRef, GameState, Uid } from '../../src/shared/types';
import { BOT_GAMES, playBotGame } from './helpers';

/** Every card in every zone, the chain included. */
const allCards = (s: GameState): CardRef[] => [
  ...s.players.flatMap((p) => [...p.hand, ...p.stable]),
  ...s.deck,
  ...s.discard,
  ...s.cradle,
  ...(s.chain ?? []).map((item) => item.card),
];

describe('bot games', () => {
  it('300 seeded 2–6 player bot games end with winners and conserve all 71 cards', { timeout: 20_000 }, () => {
    const problems: string[] = [];
    let unicornWins = 0;
    for (const { seed, players } of BOT_GAMES) {
      let first: Set<Uid> | undefined;
      /** All 71 cards, each once, the same ones all game. */
      const conserved = (s: GameState) => {
        const cards = allCards(s);
        const uids = new Set(cards.map((c) => c.uid));
        if (cards.length !== 71 || uids.size !== 71) problems.push(`seed ${seed}: ${cards.length} cards, ${uids.size} uids`);
        first ??= uids;
        for (const u of uids) if (!first.has(u)) problems.push(`seed ${seed}: card ${u} appeared from nowhere`);
      };
      const { start, end } = playBotGame({
        seed,
        players,
        onStep({ after, events }) {
          conserved(after);
          // Hands are checked as each player's own turn ends; nothing later in the same run touches that hand.
          for (const e of events) {
            if (e.type === 'gameOver' && e.reason === 'unicorns') unicornWins++;
            if (e.type !== 'turnEnded') continue;
            const p = after.players.find((x) => x.id === e.player)!;
            if (p.hand.length > handLimit(after, p))
              problems.push(`seed ${seed}: ${p.id} ended a turn with ${p.hand.length} cards`);
          }
        },
      });
      conserved(start.state);
      if (!end.winners?.length) problems.push(`seed ${seed}: no winners`);
    }
    expect(problems.slice(0, 10)).toEqual([]);
    // Bots play to win: every game ends on unicorns, not on an empty deck.
    expect(unicornWins).toBe(BOT_GAMES.length);
  });
});
