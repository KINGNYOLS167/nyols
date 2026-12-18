import { FOALS, type CardDefId } from '../../src/shared/cards';
import { run } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import type { CardRef, GameState, PlayerState, PlayerStats } from '../../src/shared/types';

export interface ScenarioSpec {
  players: number;
  /** Seat → hand. Unlisted seats hold no cards. */
  hands?: Record<number, CardDefId[]>;
  /** Seat → Stable, used exactly. Unlisted seats get their own Foal. */
  stables?: Record<number, CardDefId[]>;
  /**
   * Top first. When omitted: 20 plain unicorns whose uids come after every other card's,
   * so a scenario can run into later turns. Pass `[]` for an empty deck.
   */
  deck?: CardDefId[];
  /** Bottom first (the last card is on top). Empty when omitted. */
  discard?: CardDefId[];
  /** Active seat, default 0. */
  active?: number;
  /** Cards already played this action, default 0. */
  played?: number;
  /** Plays left this action, default 1. */
  playsLeft?: number;
  /**
   * 'action' (default): sitting at the active player's action prompt, no draw made.
   * 'startTurn': runs the start of the active player's turn (effects, win check, draw).
   */
  at?: 'action' | 'startTurn';
  /** The game rng state, default 1. */
  rng?: number;
}

const FILLER: CardDefId[] = ['pebble', 'bramble', 'cinder', 'tidewhisk', 'dunemist', 'frostfern'];

/**
 * An exact game position. Players are 'p0'..'pN' named 'P0'..; uids are 'c1', 'c2', …
 * in the order stables, hands, deck, discard, cradle are listed, then the filler deck.
 * The events of the opening run (e.g. the start of the turn) are pushed to `events`.
 */
export function scenario(spec: ScenarioSpec, events: GameEvent[] = []): GameState {
  let n = 0;
  const card = (def: CardDefId): CardRef => ({ uid: `c${++n}`, def });

  const seats = Array.from({ length: spec.players }, (_, seat) => seat);
  const players: PlayerState[] = seats.map((seat) => ({
    id: `p${seat}`,
    name: `P${seat}`,
    seat,
    hand: [],
    stable: (spec.stables?.[seat] ?? [FOALS[seat]]).map(card),
  }));
  for (const p of players) p.hand = (spec.hands?.[p.seat] ?? []).map(card);
  const deck = (spec.deck ?? []).map(card);
  const discard = (spec.discard ?? []).map(card);
  const placed = new Set(players.flatMap((p) => p.stable.map((c) => c.def)));
  const cradle = FOALS.filter((f) => !placed.has(f)).map(card);
  if (!spec.deck) deck.push(...Array.from({ length: 20 }, (_, i) => card(FILLER[i % FILLER.length])));

  const stats: Record<string, PlayerStats> = {};
  for (const p of players)
    stats[p.id] = { cardsPlayed: 0, unicornsSummoned: 0, destroyed: 0, stolen: 0, cancels: 0 };

  const state: GameState = {
    players,
    deck,
    discard,
    cradle,
    turn: {
      player: players[spec.active ?? 0].id,
      number: 1,
      playsLeft: spec.playsLeft ?? 1,
      played: spec.played ?? 0,
    },
    prompt: null,
    chain: null,
    steps: [spec.at === 'startTurn' ? { t: 'startTurn' } : { t: 'actionPrompt' }],
    winners: null,
    stats,
    rng: spec.rng ?? 1,
    nextPromptId: 1,
    eventSeq: 0,
  };
  run(state, events);
  return state;
}
