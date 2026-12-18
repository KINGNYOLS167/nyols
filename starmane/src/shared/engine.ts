import { CARDS, isUnicornKind } from './cards';
import { chainEffective, isCancel, resolveCancels, responders } from './chain';
import { applyChoice, handLimit, resolveEffect, runStartEffect, startOfTurnSteps } from './effects';
import type { GameEvent } from './events';
import { makeRng, type RngState } from './rng';
import { setupGame } from './setup';
import { ask, emit, front, playerById, type Ctx } from './stepkit';
import { sameTarget, targetsFor } from './targets';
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

function endGame(ctx: Ctx, winners: string[], reason: 'unicorns' | 'deck-empty'): void {
  const { state } = ctx;
  state.winners = winners;
  state.prompt = null;
  state.steps = [];
  emit(ctx, { type: 'gameOver', winners, reason });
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

  startEffect(ctx, { player, card }) {
    runStartEffect(ctx, player, card);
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

  resolveChain(ctx) {
    const { state } = ctx;
    const chain = state.chain!;
    const [original] = chain;
    const effective = chainEffective(chain);
    const cancelled = resolveCancels(chain);
    const resolves = !cancelled.has(original.card.uid);
    // An uncancelled original stays on the chain while it resolves.
    state.chain = resolves ? [original] : null;
    // An effective response always cancels the item beneath it.
    chain.forEach((item, i) => {
      if (i > 0 && effective[i]) state.stats[item.player].cancels++;
    });
    for (const item of chain) if (cancelled.has(item.card.uid)) state.discard.push(item.card);
    emit(ctx, { type: 'chainResolved', original: original.card.uid, cancelled: [...cancelled] });
    const resolve: Step[] = resolves ? [{ t: 'resolveCard' }] : [];
    // The win check waits until the card's effect, choices included, has finished.
    front(state, ...resolve, { t: 'checkWin' }, { t: 'afterPlay' });
  },

  resolveCard(ctx) {
    const { state } = ctx;
    const item = state.chain![0];
    const { card, player } = item;
    const kind = CARDS[card.def].kind;
    if (kind === 'spell') {
      // Queued before the effect runs, so whatever the effect queues finishes first.
      front(state, { t: 'finishSpell' });
    } else {
      // Unicorns and Blessings join their player's Stable; a Curse joins its target's.
      const owner = kind === 'curse' ? item.target!.player! : player;
      state.chain = null;
      playerById(state, owner).stable.push(card);
      emit(ctx, { type: 'enteredStable', player: owner, card, how: 'played' });
      if (isUnicornKind(kind)) state.stats[player].unicornsSummoned++;
    }
    resolveEffect(ctx, item);
  },

  finishSpell(ctx) {
    const { state } = ctx;
    const [{ card, player }] = state.chain!;
    state.chain = null;
    state.discard.push(card);
    emit(ctx, { type: 'spellResolved', player, card });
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
  seed: number | RngState,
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

/** The card `uid` from the player's hand, or undefined. */
const fromHand = (p: PlayerState, uid: unknown): CardRef | undefined => p.hand.find((c) => c.uid === uid);

/** Opens a response window to the card `actor` just played or responded, or resolves the chain if nobody may answer. */
function openWindow(ctx: Ctx, actor: string): void {
  const eligible = responders(ctx.state, actor);
  if (eligible.length === 0) {
    front(ctx.state, { t: 'resolveChain' });
    return;
  }
  ask(ctx, { kind: 'respond', eligible, passed: [] });
  emit(ctx, { type: 'windowOpened', eligible });
}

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

  play: {
    answers: 'action',
    perform(ctx, playerId, action) {
      const { state } = ctx;
      const p = playerById(state, playerId);
      const card = fromHand(p, action.card);
      if (!card) return 'You can only play a card from your hand';
      const targets = targetsFor(state, playerId, card);
      let target: Target | undefined;
      if (targets === null) {
        if (action.target !== undefined) return 'This card takes no target';
      } else {
        if (targets.length === 0)
          return CARDS[card.def].kind === 'instant'
            ? 'Instants can only answer a card someone else plays'
            : 'This card has nothing to act on right now';
        target = targets.find((t) => sameTarget(t, action.target));
        if (!target) return 'Pick a target this card can be played on';
      }

      state.prompt = null;
      p.hand.splice(p.hand.indexOf(card), 1);
      state.chain = [{ card, player: playerId, ...(target && { target }) }];
      state.turn.played++;
      state.turn.playsLeft--;
      state.stats[playerId].cardsPlayed++;
      emit(ctx, { type: 'cardPlayed', player: playerId, card, ...(target && { target }) });
      openWindow(ctx, playerId);
      return undefined;
    },
  },

  respond: {
    answers: 'respond',
    perform(ctx, playerId, action) {
      const { state } = ctx;
      if (state.prompt?.kind !== 'respond') return 'No card is waiting for an answer';
      if (state.prompt.passed.includes(playerId)) return 'You already passed on this card';
      const p = playerById(state, playerId);
      const card = fromHand(p, action.card);
      if (!card) return 'You can only respond with a card from your hand';
      if (!isCancel(card.def)) return 'Only Hold Your Horses or Final Word can answer a card';

      state.prompt = null;
      p.hand.splice(p.hand.indexOf(card), 1);
      state.chain!.push({ card, player: playerId });
      emit(ctx, { type: 'responded', player: playerId, card });
      // Final Word can't be cancelled, so nobody gets to answer it.
      if (card.def === 'final-word') front(state, { t: 'resolveChain' });
      else openWindow(ctx, playerId);
      return undefined;
    },
  },

  pass: {
    answers: 'respond',
    perform(ctx, playerId) {
      const { state } = ctx;
      const prompt = state.prompt;
      if (prompt?.kind !== 'respond') return 'No card is waiting for an answer';
      if (prompt.passed.includes(playerId)) return 'You already passed on this card';
      // The window stays open under the same prompt id until everyone eligible has passed.
      prompt.passed.push(playerId);
      emit(ctx, { type: 'passed', player: playerId });
      if (prompt.passed.length === prompt.eligible.length) {
        state.prompt = null;
        front(state, { t: 'resolveChain' });
      }
      return undefined;
    },
  },

  choose: {
    answers: 'choose',
    perform(ctx, playerId, action) {
      const { state } = ctx;
      if (state.prompt?.kind !== 'choose') return 'Nothing to choose right now';
      const { purpose, options, optional } = state.prompt;
      const choice: unknown = action.choice;
      if (choice === null) {
        if (!optional) return 'Pick one of the options';
        state.prompt = null;
        return undefined;
      }
      // Exactly an option: the same fields, no others.
      const pick = options.find(
        (o) => sameTarget(o, choice) && Object.keys(choice as object).length === Object.keys(o).length,
      );
      if (!pick) return 'Pick one of the options';
      state.prompt = null;
      applyChoice(ctx, purpose, playerId, pick);
      return undefined;
    },
  },
};

function addressedTo(prompt: Prompt, playerId: string): boolean {
  return prompt.kind === 'respond' ? prompt.eligible.includes(playerId) : prompt.player === playerId;
}

const reject = (error: string): ApplyResult => ({ ok: false, error });

/** Whether an action from the wire has the fields every action needs. Each rule checks the rest. */
function wellFormed(action: unknown): boolean {
  if (typeof action !== 'object' || action === null) return false;
  const a = action as Record<string, unknown>;
  return typeof a.type === 'string' && typeof a.promptId === 'number';
}

/** Applies a player's action to a copy of the state. The input is never changed. */
export function apply(input: GameState, playerId: string, action: Action): ApplyResult {
  if (!wellFormed(action)) return reject('That action is missing its type or prompt id');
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
