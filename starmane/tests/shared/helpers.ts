import { botDecide } from '../../src/shared/bot';
import { FOALS, type CardDefId } from '../../src/shared/cards';
import { apply, createGame, run, type Action } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import { timeoutActions } from '../../src/shared/legal';
import { makeRng, type RngState } from '../../src/shared/rng';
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
  /** Seeds the game rng (a number is expanded as makeRng does), default 1. */
  rng?: number | RngState;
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
    rng: makeRng(spec.rng ?? 1).state(),
    nextPromptId: 1,
    eventSeq: 0,
  };
  run(state, events);
  return state;
}

/** The fuzz run's games: seeds 1000.., 2 to 6 players in turn. Other property tests use the first of them. */
export const BOT_GAMES = Array.from({ length: 300 }, (_, i) => ({ seed: 1000 + i, players: 2 + (i % 5) }));

/** One accepted action in a bot game. */
export interface GameStep {
  player: string;
  action: Action;
  /** The action came from timeoutActions rather than botDecide. */
  timedOut: boolean;
  before: GameState;
  after: GameState;
  events: GameEvent[];
}

export interface BotGameSpec {
  seed: number;
  /** 2 to 6, ids 'p0'..'pN'. */
  players: number;
  /** Chance that a prompt times out instead of the bots answering it. Default 0: only when no bot acts. */
  timeoutChance?: number;
  /** The game fails if it needs more actions than this. Default 3000. */
  maxActions?: number;
  /** Called after every accepted action. */
  onStep?: (step: GameStep) => void;
}

/**
 * Plays a seeded game with a bot in every seat. At each prompt the first waiting player (seat order) whose
 * bot answers acts; when no bot acts, or by `timeoutChance`, the prompt's timeout actions are applied instead.
 * Throws if any action is rejected or the game runs past `maxActions`.
 */
export function playBotGame(spec: BotGameSpec): {
  start: { state: GameState; events: GameEvent[] };
  end: GameState;
  actions: number;
} {
  const { seed, timeoutChance = 0, maxActions = 3000, onStep } = spec;
  const ids = Array.from({ length: spec.players }, (_, i) => `p${i}`);
  const start = createGame(
    ids.map((id, i) => ({ id, name: `P${i}` })),
    seed,
  );
  const rng = makeRng(seed * 31 + 7);
  let state = start.state;
  let actions = 0;
  while (!state.winners) {
    const prompt = state.prompt;
    if (!prompt) throw new Error(`seed ${seed}: no prompt and no winners`);
    const waiting = prompt.kind === 'respond' ? prompt.eligible.filter((id) => !prompt.passed.includes(id)) : [prompt.player];
    let moves: { player: string; action: Action; timedOut: boolean }[] = [];
    if (rng.next() >= timeoutChance) {
      for (const player of waiting) {
        const action = botDecide(state, player, rng);
        if (action) {
          moves = [{ player, action, timedOut: false }];
          break;
        }
      }
    }
    if (moves.length === 0) moves = timeoutActions(state).map((m) => ({ ...m, timedOut: true }));
    if (moves.length === 0) throw new Error(`seed ${seed}: nobody can answer prompt ${prompt.kind}`);
    for (const move of moves) {
      if (++actions > maxActions) throw new Error(`seed ${seed}: no winner after ${maxActions} actions`);
      const r = apply(state, move.player, move.action);
      if (!r.ok) throw new Error(`seed ${seed}: ${move.player} ${JSON.stringify(move.action)} rejected: ${r.error}`);
      onStep?.({ ...move, before: state, after: r.state, events: r.events });
      state = r.state;
    }
  }
  return { start, end: state, actions };
}
