/** The step machine primitives that the engine's step and action handlers and the card effects share. */
import type { GameEvent } from './events';
import type { Rng } from './rng';
import type { GameState, PlayerState, Prompt, Step } from './types';

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What step and action handlers work on. */
export interface Ctx {
  state: GameState;
  events: GameEvent[];
  /** Resumed from state.rng; written back when the run finishes. */
  rng: Rng;
}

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
