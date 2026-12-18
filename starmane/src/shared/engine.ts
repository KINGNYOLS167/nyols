import type { GameEvent } from './events';
import { makeRng, type Rng } from './rng';
import { setupGame } from './setup';
import type { CardRef, GameState, PlayerState, Prompt, Step, Target, Uid } from './types';
import { unicornCount, winTarget } from './view';

export type Action = { promptId: number } & (
  | { type: 'draw' }
  | { type: 'end' }
  | { type: 'play'; card: Uid; target?: Target }
  | { type: 'respond'; card: Uid }
  | { type: 'pass' }
  | { type: 'choose'; choice: Target | null }
  | { type: 'discard'; cards: Uid[] }
);

export type ApplyResult = { ok: true; state: GameState; events: GameEvent[] } | { ok: false; error: string };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What step and action handlers work on. */
export interface Ctx {
  state: GameState;
  events: GameEvent[];
  /** Resumed from state.rng; written back when the run finishes. */
  rng: Rng;
}

// ---- Step machine primitives

export function emit(ctx: Ctx, event: DistributiveOmit<GameEvent, 'seq'>): void {
  ctx.events.push({ seq: ++ctx.state.eventSeq, ...event } as GameEvent);
}

/** Sets the prompt, which pauses the run until an action answers it. */
export function ask(ctx: Ctx, prompt: DistributiveOmit<Prompt, 'id'>): void {
  ctx.state.prompt = { id: ctx.state.nextPromptId++, ...prompt } as Prompt;
}

/** Queues steps ahead of everything pending, so they finish before any later step. */
export function front(state: GameState, ...steps: Step[]): void {
  state.steps.unshift(...steps);
}

export function playerById(state: GameState, id: string): PlayerState {
  const p = state.players.find((x) => x.id === id);
  if (!p) throw new Error(`No player ${id}`);
  return p;
}

function endGame(ctx: Ctx, winners: string[], reason: 'unicorns' | 'deck-empty'): void {
  const { state } = ctx;
  state.winners = winners;
  state.prompt = null;
  state.steps = [];
  emit(ctx, { type: 'gameOver', winners, reason });
}

// ---- Rule hooks

export function handLimit(_state: GameState, _p: PlayerState): number {
  return 7;
}

/** Start-of-turn effects in the player's Stable, in the order they entered. None yet. */
export function startOfTurnSteps(_state: GameState, _playerId: string): Step[] {
  return [];
}

// ---- Steps

function drawCards(ctx: Ctx, playerId: string, n: number): void {
  const { state } = ctx;
  const p = playerById(state, playerId);
  let batch: CardRef[] = [];
  const flush = (): void => {
    if (batch.length > 0) emit(ctx, { type: 'drew', player: p.id, count: batch.length, cards: batch });
    batch = [];
  };
  for (let i = 0; i < n; i++) {
    if (state.deck.length === 0) {
      flush();
      if (state.discard.length === 0) {
        endGame(ctx, mostUnicorns(state), 'deck-empty');
        return;
      }
      state.deck = ctx.rng.shuffle(state.discard);
      state.discard = [];
      emit(ctx, { type: 'deckReshuffled' });
    }
    const card = state.deck.shift()!;
    p.hand.push(card);
    batch.push(card);
  }
  flush();
}

function mostUnicorns(state: GameState): string[] {
  const counts = state.players.map(unicornCount);
  const top = Math.max(...counts);
  return state.players.filter((_, i) => counts[i] === top).map((p) => p.id);
}

type StepOf<T extends Step['t']> = Extract<Step, { t: T }>;

const STEPS: { [T in Step['t']]: (ctx: Ctx, step: StepOf<T>) => void } = {
  startTurn(ctx) {
    const { state } = ctx;
    const player = state.turn.player;
    emit(ctx, { type: 'turnStarted', player, turn: state.turn.number });
    front(
      state,
      ...startOfTurnSteps(state, player),
      { t: 'checkWin' },
      { t: 'draw', player, n: 1 },
      { t: 'actionPrompt' },
    );
  },

  draw(ctx, step) {
    drawCards(ctx, step.player, step.n);
  },

  actionPrompt(ctx) {
    const { turn } = ctx.state;
    ask(ctx, {
      kind: 'action',
      player: turn.player,
      canDraw: turn.played === 0,
      canEnd: turn.played > 0 && turn.playsLeft > 0,
    });
  },

  afterPlay(ctx) {
    front(ctx.state, ctx.state.turn.playsLeft > 0 ? { t: 'actionPrompt' } : { t: 'endTurn' });
  },

  endTurn(ctx) {
    const { state } = ctx;
    const p = playerById(state, state.turn.player);
    const excess = p.hand.length - handLimit(state, p);
    front(state, { t: 'passTurn' });
    if (excess > 0) ask(ctx, { kind: 'discard', player: p.id, count: excess });
  },

  passTurn(ctx) {
    const { state } = ctx;
    emit(ctx, { type: 'turnEnded', player: state.turn.player });
    const seat = state.players.findIndex((p) => p.id === state.turn.player);
    const next = state.players[(seat + 1) % state.players.length];
    state.turn = { player: next.id, number: state.turn.number + 1, playsLeft: 1, played: 0 };
    front(state, { t: 'startTurn' });
  },

  checkWin(ctx) {
    const { state } = ctx;
    const winners = state.players.filter((p) => unicornCount(p) >= winTarget(state, p)).map((p) => p.id);
    if (winners.length > 0) endGame(ctx, winners, 'unicorns');
  },
};

/** Runs steps front-first until a prompt is set or none are left, then saves the rng. */
function drain(ctx: Ctx): void {
  const { state } = ctx;
  while (!state.prompt && state.steps.length > 0) {
    const step = state.steps.shift()!;
    (STEPS[step.t] as (ctx: Ctx, step: Step) => void)(ctx, step);
  }
  state.rng = ctx.rng.state();
}

export function run(state: GameState, events: GameEvent[]): void {
  drain({ state, events, rng: makeRng(state.rng) });
}

export function createGame(
  players: { id: string; name: string }[],
  seed: number,
): { state: GameState; events: GameEvent[] } {
  const state = setupGame(players, seed);
  const ctx: Ctx = { state, events: [], rng: makeRng(state.rng) };
  emit(ctx, { type: 'gameStarted', players: state.players.map((p) => p.id), first: state.turn.player });
  drain(ctx);
  return { state, events: ctx.events };
}

// ---- Actions

type ActionOf<T extends Action['type']> = Extract<Action, { type: T }>;

interface ActionRule<T extends Action['type']> {
  /** The prompt kind this action answers. */
  answers: Prompt['kind'];
  /** Checks and performs the action on the copied state; returns a reason to reject it. */
  perform(ctx: Ctx, playerId: string, action: ActionOf<T>): string | undefined;
}

const notYet = (): string => 'Not available yet';

const ACTIONS: { [T in Action['type']]: ActionRule<T> } = {
  draw: {
    answers: 'action',
    perform({ state }, playerId) {
      if (state.prompt?.kind !== 'action' || !state.prompt.canDraw) return 'You can only draw before playing a card';
      state.prompt = null;
      front(state, { t: 'draw', player: playerId, n: 1 }, { t: 'endTurn' });
      return undefined;
    },
  },

  end: {
    answers: 'action',
    perform({ state }) {
      if (state.prompt?.kind !== 'action' || !state.prompt.canEnd) return 'You can end your turn only after playing a card';
      state.prompt = null;
      front(state, { t: 'endTurn' });
      return undefined;
    },
  },

  discard: {
    answers: 'discard',
    perform(ctx, playerId, action) {
      const { state } = ctx;
      const count = state.prompt?.kind === 'discard' ? state.prompt.count : 0;
      const uids = action.cards;
      if (!Array.isArray(uids) || uids.length !== count) return `Discard exactly ${count} card${count === 1 ? '' : 's'}`;
      if (new Set(uids).size !== uids.length) return 'Pick different cards';
      const p = playerById(state, playerId);
      const cards = uids.map((uid) => p.hand.find((c) => c.uid === uid));
      if (cards.some((c) => !c)) return 'You can only discard cards from your hand';
      state.prompt = null;
      for (const card of cards as CardRef[]) {
        p.hand.splice(p.hand.indexOf(card), 1);
        state.discard.push(card);
        emit(ctx, { type: 'discarded', player: p.id, card, random: false });
      }
      return undefined;
    },
  },

  play: { answers: 'action', perform: notYet },
  respond: { answers: 'respond', perform: notYet },
  pass: { answers: 'respond', perform: notYet },
  choose: { answers: 'choose', perform: notYet },
};

function addressedTo(prompt: Prompt, playerId: string): boolean {
  return prompt.kind === 'respond' ? prompt.eligible.includes(playerId) : prompt.player === playerId;
}

const reject = (error: string): ApplyResult => ({ ok: false, error });

/** Applies a player's action to a copy of the state. The input is never changed. */
export function apply(input: GameState, playerId: string, action: Action): ApplyResult {
  if (input.winners) return reject('The game is over');
  const prompt = input.prompt;
  if (!prompt) return reject('Nothing to answer right now');
  if (action.promptId !== prompt.id) return reject('That prompt is no longer open');
  if (!addressedTo(prompt, playerId)) return reject('This prompt is not for you');
  if (!Object.hasOwn(ACTIONS, action.type)) return reject('Unknown action');
  const rule = ACTIONS[action.type] as ActionRule<Action['type']>;
  if (rule.answers !== prompt.kind) return reject('That action does not answer this prompt');

  const state = structuredClone(input);
  const ctx: Ctx = { state, events: [], rng: makeRng(state.rng) };
  const error = rule.perform(ctx, playerId, action);
  if (error) return reject(error);
  drain(ctx);
  return { ok: true, state, events: ctx.events };
}
