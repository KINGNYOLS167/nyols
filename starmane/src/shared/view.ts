import { CARDS, isUnicornKind } from './cards';
import type { CardRef, ChainItem, GameState, PlayerState, PlayerStats, Prompt, Target } from './types';

type WithoutOptions<P> = P extends unknown ? Omit<P, 'options'> & { options?: Target[] } : never;

/** The prompt with `options` present only when it is addressed to the viewer. */
export type PromptView = WithoutOptions<Prompt> & { forYou: boolean };

export interface PlayerView {
  you: string | null;
  players: {
    id: string;
    name: string;
    seat: number;
    handCount: number;
    stable: CardRef[];
    unicornCount: number;
    winTarget: number;
  }[];
  hand: CardRef[];
  deckCount: number;
  discard: CardRef[];
  cradleCount: number;
  turn: GameState['turn'];
  chain: ChainItem[] | null;
  prompt: PromptView | null;
  winners: string[] | null;
  stats: Record<string, PlayerStats>;
}

export function unicornCount(p: PlayerState): number {
  return p.stable.filter((c) => isUnicornKind(CARDS[c.def].kind)).length;
}

/** Unicorns needed to win: 7 with 2–3 players, 6 with 4–5, 5 with 6; one more per Fog of Doubt in the Stable. */
export function winTarget(state: GameState, p: PlayerState): number {
  const n = state.players.length;
  const base = n <= 3 ? 7 : n <= 5 ? 6 : 5;
  return base + p.stable.filter((c) => c.def === 'fog-of-doubt').length;
}

function promptView(prompt: Prompt, you: string | null): PromptView {
  const forYou =
    you !== null && (prompt.kind === 'respond' ? prompt.eligible.includes(you) : prompt.player === you);
  if (forYou) return { ...prompt, forYou };
  if (prompt.kind === 'choose') {
    const { options: _hidden, ...rest } = prompt;
    return { ...rest, forYou };
  }
  return { ...prompt, forYou };
}

export function viewFor(state: GameState, playerId: string | null): PlayerView {
  const me = state.players.find((p) => p.id === playerId);
  return {
    you: me ? me.id : null,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      seat: p.seat,
      handCount: p.hand.length,
      stable: p.stable,
      unicornCount: unicornCount(p),
      winTarget: winTarget(state, p),
    })),
    hand: me ? me.hand : [],
    deckCount: state.deck.length,
    discard: state.discard,
    cradleCount: state.cradle.length,
    turn: state.turn,
    chain: state.winners ? null : state.chain,
    prompt: state.prompt ? promptView(state.prompt, me ? me.id : null) : null,
    winners: state.winners,
    stats: state.stats,
  };
}
