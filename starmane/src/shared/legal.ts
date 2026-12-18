/** What a player may do at the current prompt, what happens when its timer runs out, and how long that is. */
import { isCancel } from './chain';
import type { Action } from './engine';
import { makeRng, type Rng, type RngState } from './rng';
import { playerById } from './stepkit';
import { targetsFor } from './targets';
import type { GameState, Prompt } from './types';

/** The most discard combinations legalActions lists. */
const MAX_DISCARDS = 50;

const TIME_LIMITS: Record<Prompt['kind'], number> = {
  action: 75_000,
  respond: 7_000,
  choose: 30_000,
  discard: 30_000,
};

/** How long a player has to answer `prompt`: 75 s for a turn, 7 s to respond, 30 s for a choice or a discard. */
export function promptTimeLimitMs(prompt: Prompt): number {
  return TIME_LIMITS[prompt.kind];
}

/** Whether `prompt` is waiting on `playerId`: addressed to them and, in a response window, not yet passed. */
function waitsOn(prompt: Prompt, playerId: string): boolean {
  if (prompt.kind === 'respond') return prompt.eligible.includes(playerId) && !prompt.passed.includes(playerId);
  return prompt.player === playerId;
}

/** The first `max` ways to pick `k` of `items`, in order. */
function combinations<T>(items: T[], k: number, max: number): T[][] {
  const out: T[][] = [];
  if (k > items.length) return out;
  const at = Array.from({ length: k }, (_, i) => i);
  while (out.length < max) {
    out.push(at.map((i) => items[i]));
    let i = k - 1;
    while (i >= 0 && at[i] === items.length - k + i) i--;
    if (i < 0) break;
    at[i]++;
    for (let j = i + 1; j < k; j++) at[j] = at[j - 1] + 1;
  }
  return out;
}

/**
 * Every action `playerId` may take now: each play with each legal target (then draw or end), each cancel held
 * (then pass), each option (then null if optional), or the first 50 sets of cards to discard.
 * Empty when the prompt is not waiting on the player or the game is over.
 */
export function legalActions(state: GameState, playerId: string): Action[] {
  const prompt = state.prompt;
  if (state.winners || !prompt || !waitsOn(prompt, playerId)) return [];
  const promptId = prompt.id;
  const { hand } = playerById(state, playerId);
  switch (prompt.kind) {
    case 'action': {
      const plays = hand.flatMap((card): Action[] => {
        const targets = targetsFor(state, playerId, card);
        if (targets === null) return [{ type: 'play', card: card.uid, promptId }];
        return targets.map((target) => ({ type: 'play', card: card.uid, target, promptId }));
      });
      const draw: Action[] = prompt.canDraw ? [{ type: 'draw', promptId }] : [];
      const end: Action[] = prompt.canEnd ? [{ type: 'end', promptId }] : [];
      return [...plays, ...draw, ...end];
    }
    case 'respond':
      return [
        ...hand.filter((c) => isCancel(c.def)).map((c): Action => ({ type: 'respond', card: c.uid, promptId })),
        { type: 'pass', promptId },
      ];
    case 'choose': {
      const decline: Action[] = prompt.optional ? [{ type: 'choose', choice: null, promptId }] : [];
      return [...prompt.options.map((option): Action => ({ type: 'choose', choice: { ...option }, promptId })), ...decline];
    }
    case 'discard':
      return combinations(
        hand.map((c) => c.uid),
        prompt.count,
        MAX_DISCARDS,
      ).map((cards): Action => ({ type: 'discard', cards, promptId }));
  }
}

/**
 * A generator for timeout picks: a copy of the game rng state with the prompt id mixed into its first word,
 * run 12 rounds so the change spreads through all four words before any pick is made.
 */
function timeoutRng(game: RngState, promptId: number): Rng {
  const [a, b, c, d] = game;
  const rng = makeRng([(a ^ Math.imul(promptId, 0x9e3779b1)) >>> 0, b, c, d]);
  for (let i = 0; i < 12; i++) rng.next();
  return rng;
}

/**
 * What to apply, in order, when the prompt's timer runs out: draw (or end the turn after a play), pass for
 * everyone still eligible, decline an optional choice or take a random option, discard random cards.
 * Pure: random picks come from the game rng state mixed with the prompt id, so a public timeout pick does not
 * reveal the engine's next random value; the game rng is not advanced. Empty when nothing is waiting.
 */
export function timeoutActions(state: GameState): { player: string; action: Action }[] {
  const prompt = state.prompt;
  if (state.winners || !prompt) return [];
  const promptId = prompt.id;
  const rng = timeoutRng(state.rng, promptId);
  switch (prompt.kind) {
    case 'action':
      return [{ player: prompt.player, action: { type: prompt.canDraw ? 'draw' : 'end', promptId } }];
    case 'respond':
      return prompt.eligible
        .filter((id) => !prompt.passed.includes(id))
        .map((player) => ({ player, action: { type: 'pass', promptId } }));
    case 'choose': {
      const choice = prompt.optional ? null : { ...rng.pick(prompt.options) };
      return [{ player: prompt.player, action: { type: 'choose', choice, promptId } }];
    }
    case 'discard': {
      const uids = playerById(state, prompt.player).hand.map((c) => c.uid);
      const cards = rng.shuffle(uids).slice(0, prompt.count);
      return [{ player: prompt.player, action: { type: 'discard', cards, promptId } }];
    }
  }
}
