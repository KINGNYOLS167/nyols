/** What cards do: spell effects, Mythic unicorn abilities, Blessings and Curses, and the choices they offer. */
import { CARDS, type CardDefId, type CardKind } from './cards';
import { ask, emit, front, playerById, type Ctx } from './stepkit';
import { discardUnicorns } from './targets';
import type { CardRef, ChainItem, ChoosePurpose, GameState, PlayerState, Step, Target, Uid } from './types';

const kindOf = (c: CardRef): CardKind => CARDS[c.def].kind;
const others = (state: GameState, id: string): PlayerState[] => state.players.filter((p) => p.id !== id);

/** Takes card `uid` out of the Stable that holds it. */
function takeFromStable(state: GameState, uid: Uid): { owner: PlayerState; card: CardRef } {
  for (const owner of state.players) {
    const i = owner.stable.findIndex((c) => c.uid === uid);
    if (i >= 0) return { owner, card: owner.stable.splice(i, 1)[0] };
  }
  throw new Error(`No card ${uid} in any Stable`);
}

function takeFromDiscard(ctx: Ctx, player: string, uid: Uid): void {
  const { state } = ctx;
  const i = state.discard.findIndex((c) => c.uid === uid);
  if (i < 0) throw new Error(`No card ${uid} in the discard`);
  const [card] = state.discard.splice(i, 1);
  playerById(state, player).hand.push(card);
  emit(ctx, { type: 'tookFromDiscard', player, card });
}

function discardRandom(ctx: Ctx, p: PlayerState): void {
  if (p.hand.length === 0) return;
  const [card] = p.hand.splice(ctx.rng.int(p.hand.length), 1);
  ctx.state.discard.push(card);
  emit(ctx, { type: 'discarded', player: p.id, card, random: true });
}

// ---- Choices

interface Choice {
  /** Whether the player may decline (choose null). */
  optional: boolean;
  /** What `player` may pick from, in seat and Stable order. */
  options(state: GameState, player: string): Target[];
  /** Carries out `pick`, one of the options. */
  apply(ctx: Ctx, player: string, pick: Target): void;
}

const CHOICES: { [P in ChoosePurpose]: Choice } = {
  duchess: {
    optional: false,
    options: (state, player) => others(state, player).filter((p) => p.hand.length > 0).map((p) => ({ player: p.id })),
    apply(ctx, player, pick) {
      const from = playerById(ctx.state, pick.player!);
      const [card] = from.hand.splice(ctx.rng.int(from.hand.length), 1);
      playerById(ctx.state, player).hand.push(card);
      emit(ctx, { type: 'tookRandom', from: from.id, to: player, card });
    },
  },
  moonsong: {
    optional: false,
    options: discardUnicorns,
    apply: (ctx, player, pick) => takeFromDiscard(ctx, player, pick.card!),
  },
  rascal: {
    optional: true,
    options: (state) =>
      state.players
        .flatMap((p) => p.stable)
        .filter((c) => kindOf(c) === 'blessing' || kindOf(c) === 'curse')
        .map((c) => ({ card: c.uid })),
    apply(ctx, _player, pick) {
      const { owner, card } = takeFromStable(ctx.state, pick.card!);
      ctx.state.discard.push(card);
      emit(ctx, { type: 'destroyed', owner: owner.id, card });
    },
  },
  whisperwing: {
    optional: true,
    options(state, player) {
      const curses = playerById(state, player).stable.filter((c) => kindOf(c) === 'curse');
      return curses.flatMap((c) => others(state, player).map((p) => ({ card: c.uid, player: p.id })));
    },
    apply(ctx, _player, pick) {
      const { owner, card } = takeFromStable(ctx.state, pick.card!);
      playerById(ctx.state, pick.player!).stable.push(card);
      emit(ctx, { type: 'curseMoved', from: owner.id, to: pick.player!, card });
    },
  },
};

/**
 * Offers `player` a choice. With no options nothing happens; a single option they may not decline
 * is taken at once, without a prompt.
 */
function offer(ctx: Ctx, player: string, purpose: ChoosePurpose): void {
  const { optional, options, apply } = CHOICES[purpose];
  const list = options(ctx.state, player);
  if (list.length === 0) return;
  if (list.length === 1 && !optional) apply(ctx, player, list[0]);
  else ask(ctx, { kind: 'choose', player, purpose, options: list, optional });
}

/** Carries out the option `player` picked at a choose prompt. */
export function applyChoice(ctx: Ctx, purpose: ChoosePurpose, player: string, pick: Target): void {
  CHOICES[purpose].apply(ctx, player, pick);
}

// ---- Played cards

/** Spells' effects, and Mythic unicorns' abilities for when they enter their Stable. */
const EFFECTS: Partial<Record<CardDefId, (ctx: Ctx, item: ChainItem) => void>> = {
  lumen: ({ state }, { player }) => front(state, { t: 'draw', player, n: 2 }),
  'duchess-gilda': (ctx, { player }) => offer(ctx, player, 'duchess'),
  moonsong: (ctx, { player }) => offer(ctx, player, 'moonsong'),
  rascal: (ctx, { player }) => offer(ctx, player, 'rascal'),

  starfall(ctx, { player, target }) {
    const { state } = ctx;
    const { owner, card } = takeFromStable(state, target!.card!);
    (kindOf(card) === 'foal' ? state.cradle : state.discard).push(card);
    emit(ctx, { type: 'destroyed', owner: owner.id, card });
    state.stats[player].destroyed++;
  },
  'lasso-of-light'(ctx, { player, target }) {
    const { state } = ctx;
    const { owner, card } = takeFromStable(state, target!.card!);
    playerById(state, player).stable.push(card);
    emit(ctx, { type: 'stolen', from: owner.id, to: player, card });
    state.stats[player].stolen++;
  },
  'wishing-well': ({ state }, { player }) => front(state, { t: 'draw', player, n: 2 }),
  'gust-of-wind'(ctx, { target }) {
    const { state } = ctx;
    const { owner, card } = takeFromStable(state, target!.card!);
    (kindOf(card) === 'foal' ? state.cradle : owner.hand).push(card);
    emit(ctx, { type: 'returned', owner: owner.id, card });
  },
  'moonlit-swap'(ctx, { player, target }) {
    const a = playerById(ctx.state, player);
    const b = playerById(ctx.state, target!.player!);
    [a.hand, b.hand] = [b.hand, a.hand];
    emit(ctx, { type: 'handsSwapped', a: a.id, b: b.id });
  },
  'second-dawn': (ctx, { player, target }) => takeFromDiscard(ctx, player, target!.card!),
  'cleansing-rain'(ctx, { player }) {
    const me = playerById(ctx.state, player);
    const curses = me.stable.filter((c) => kindOf(c) === 'curse');
    me.stable = me.stable.filter((c) => kindOf(c) !== 'curse');
    for (const card of curses) {
      ctx.state.discard.push(card);
      emit(ctx, { type: 'discarded', player, card, random: false });
    }
  },
  butterfingers(ctx, { player }) {
    for (const p of others(ctx.state, player)) discardRandom(ctx, p);
  },
};

/**
 * Carries out a played card's effect as it resolves: a spell's effect (the spell is still on the chain),
 * or a Mythic unicorn's enter ability (it has just entered its Stable). Draws are queued as steps ahead of
 * everything pending; a choice sets a prompt, which pauses the run until it is answered.
 */
export function resolveEffect(ctx: Ctx, item: ChainItem): void {
  EFFECTS[item.card.def]?.(ctx, item);
}

// ---- Start of turn and ongoing effects

/** What a Blessing, Curse or Mythic unicorn does at the start of its holder's turn. */
const START_OF_TURN: Partial<Record<CardDefId, (ctx: Ctx, p: PlayerState) => void>> = {
  'golden-horseshoe': ({ state }, p) => front(state, { t: 'draw', player: p.id, n: 1 }),
  'twin-gallop': ({ state }) => {
    state.turn.playsLeft = 2;
  },
  'withering-ivy': (ctx, p) => discardRandom(ctx, p),
  whisperwing: (ctx, p) => offer(ctx, p.id, 'whisperwing'),
};

/** Start-of-turn effects in the player's Stable, in the order the cards entered it. */
export function startOfTurnSteps(state: GameState, playerId: string): Step[] {
  return playerById(state, playerId)
    .stable.filter((card) => Object.hasOwn(START_OF_TURN, card.def))
    .map((card) => ({ t: 'startEffect', player: playerId, card }));
}

/** Runs `card`'s start-of-turn effect, unless an earlier effect has taken it out of the player's Stable. */
export function runStartEffect(ctx: Ctx, playerId: string, card: CardRef): void {
  const p = playerById(ctx.state, playerId);
  if (p.stable.some((c) => c.uid === card.uid)) START_OF_TURN[card.def]!(ctx, p);
}

/** The most cards a player may keep at the end of their turn: 7, or 4 under Lost Horseshoe. */
export function handLimit(_state: GameState, p: PlayerState): number {
  return p.stable.some((c) => c.def === 'lost-horseshoe') ? 4 : 7;
}
