/**
 * Bot seats: sensible, fair play. A bot decides only from its own seat's view and its legal actions,
 * never from another player's hand or the deck order.
 */
import { CARDS, isUnicornKind, type CardDefId, type CardKind } from './cards';
import { chainEffective } from './chain';
import type { Action } from './engine';
import { legalActions } from './legal';
import type { Rng } from './rng';
import type { CardRef, ChoosePurpose, GameState, Target, Uid } from './types';
import { viewFor, type PlayerView } from './view';

type Seat = PlayerView['players'][number];
type Play = { card: CardRef; player: string; target?: Target };
/** How much a cancel is worth spending on: Final Word only when a win is at stake. */
type Stake = 'win' | 'harm' | null;

const kindOf = (def: CardDefId): CardKind => CARDS[def].kind;

/** A unicorn's worth in its Stable: mythic > unicorn > Foal. */
const UNICORN_VALUE: Partial<Record<CardKind, number>> = { mythic: 3, unicorn: 2, foal: 1 };
const unicornValue = (def: CardDefId): number => UNICORN_VALUE[kindOf(def)] ?? 0;

/** How much a Curse hurts the player whose Stable it is in. */
const CURSE_HARM: Partial<Record<CardDefId, number>> = {
  'fog-of-doubt': 30,
  'withering-ivy': 25,
  'lost-horseshoe': 20,
  'bog-chains': 15,
};
/** How much a Blessing helps the player whose Stable it is in. */
const BLESSING_HELP: Partial<Record<CardDefId, number>> = {
  'starlit-shield': 10,
  'twin-gallop': 8,
  'golden-horseshoe': 6,
};
/** Blessings and Curses whose second copy in a Stable adds nothing. */
const SINGLE: ReadonlySet<CardDefId> = new Set(['starlit-shield', 'twin-gallop', 'lost-horseshoe', 'bog-chains']);

/** How much a card in hand is worth keeping; the cancels most of all, so they are discarded last. */
const KEEP: Partial<Record<CardDefId, number>> = {
  'final-word': 100,
  'hold-your-horses': 95,
  'lasso-of-light': 66,
  starfall: 64,
  'twin-gallop': 60,
  'starlit-shield': 58,
  'golden-horseshoe': 56,
  'fog-of-doubt': 54,
  'wishing-well': 50,
  'gust-of-wind': 48,
  'second-dawn': 46,
  'withering-ivy': 44,
  'lost-horseshoe': 42,
  'bog-chains': 40,
  butterfingers: 36,
  'moonlit-swap': 30,
  'cleansing-rain': 20,
};

/** What the bot knows: its own view of the table. */
class Board {
  readonly me: Seat;
  constructor(readonly view: PlayerView) {
    this.me = this.seat(view.you!);
  }

  seat(id: string): Seat {
    return this.view.players.find((p) => p.id === id)!;
  }

  get others(): Seat[] {
    return this.view.players.filter((p) => p !== this.me);
  }

  /** Unicorns `id` still needs to win. */
  short(id: string): number {
    const p = this.seat(id);
    return p.winTarget - p.unicornCount;
  }

  /** How close `id` is to winning: 9 when one unicorn short, lower further away. */
  lead(id: string): number {
    return Math.max(0, 10 - this.short(id));
  }

  /** A card in the bot's hand. */
  held(uid: Uid): CardRef {
    return this.view.hand.find((c) => c.uid === uid)!;
  }

  /** A Stable card and whose Stable it is in, if it is in one. */
  placed(uid: Uid | undefined): { card: CardRef; owner: string } | undefined {
    for (const p of this.view.players) {
      const card = p.stable.find((c) => c.uid === uid);
      if (card) return { card, owner: p.id };
    }
    return undefined;
  }

  has(id: string, def: CardDefId): boolean {
    return this.seat(id).stable.some((c) => c.def === def);
  }

  /** The players not yet winning who would reach their win target once `play` resolves. */
  winnersIf(play: Play): string[] {
    const count = new Map(this.view.players.map((p) => [p.id, p.unicornCount]));
    const need = new Map(this.view.players.map((p) => [p.id, p.winTarget]));
    const add = (m: Map<string, number>, id: string, n: number) => m.set(id, m.get(id)! + n);
    const { def } = play.card;
    const on = this.placed(play.target?.card);
    if (isUnicornKind(kindOf(def)) || def === 'lasso-of-light') add(count, play.player, 1);
    if (def === 'gust-of-wind' && on?.card.def === 'fog-of-doubt') add(need, on.owner, -1);
    if (def === 'cleansing-rain') {
      const fogs = this.seat(play.player).stable.filter((c) => c.def === 'fog-of-doubt').length;
      add(need, play.player, -fogs);
    }
    return this.view.players
      .filter((p) => p.unicornCount < p.winTarget && count.get(p.id)! >= need.get(p.id)!)
      .map((p) => p.id);
  }
}

// ---- Choosing among scored actions

/** The highest-scoring action; the rng breaks exact ties. */
function best(legal: Action[], score: (a: Action) => number, rng: Rng): Action {
  let top = -Infinity;
  let picks: Action[] = [];
  for (const a of legal) {
    const s = score(a);
    if (s > top) [top, picks] = [s, [a]];
    else if (s === top) picks.push(a);
  }
  return picks.length === 1 ? picks[0] : rng.pick(picks);
}

// ---- Own turn

/** What playing a Mythic adds over a plain unicorn, by whether its ability has anything to act on. */
function mythicBonus(b: Board, def: CardDefId): number {
  switch (def) {
    case 'lumen':
      return 30;
    case 'thornback':
      return 25;
    case 'moonsong':
      return b.view.discard.some((c) => unicornValue(c.def) > 1) ? 25 : 5;
    case 'duchess-gilda':
      return b.others.some((p) => p.handCount > 0) ? 20 : 5;
    case 'rascal':
      return b.view.players.some((p) => p.stable.some((c) => rascalScore(b, c.uid) > 0)) ? 20 : 5;
    case 'whisperwing':
      return b.me.stable.some((c) => kindOf(c.def) === 'curse') ? 25 : 15;
    default:
      return 10;
  }
}

/** A Curse played on `on`: worst on the leader, worthless where a second copy adds nothing. */
function curseScore(b: Board, def: CardDefId, on: string): number {
  const wasted = SINGLE.has(def) && b.has(on, def) ? 300 : 0;
  return 250 + 3 * CURSE_HARM[def]! + 5 * b.lead(on) - wasted;
}

/** Gust of Wind on a Stable card: a Curse off the bot, or a unicorn or Blessing off the leader. */
function gustScore(b: Board, uid: Uid): number {
  const { card, owner } = b.placed(uid)!;
  const kind = kindOf(card.def);
  if (owner === b.me.id) return kind === 'curse' ? 300 + CURSE_HARM[card.def]! : -100;
  // A Foal goes back to the Cradle for good; a Mythic would only be played again, ability and all.
  if (kind === 'foal') return 200 + 5 * b.lead(owner);
  if (isUnicornKind(kind)) return 120 + 5 * b.lead(owner) + 4 - unicornValue(card.def);
  return kind === 'blessing' ? 150 + 5 * b.lead(owner) : -100;
}

/**
 * How good an action is on the bot's own turn. Draw and end score 100. A winning play beats everything,
 * then unicorns, then the rest; Starfall, Lasso and Curses go to the leader.
 */
function turnScore(b: Board, a: Action): number {
  if (a.type !== 'play') return 100;
  const card = b.held(a.card);
  const { def } = card;
  const kind = kindOf(def);
  const me = b.me.id;
  const target = a.target;
  if (b.winnersIf({ card, player: me, target }).includes(me)) return 1000;
  if (isUnicornKind(kind)) return 500 + mythicBonus(b, def);
  if (kind === 'curse') return curseScore(b, def, target!.player!);
  if (kind === 'blessing') return SINGLE.has(def) && b.has(me, def) ? 50 : 300 + 2 * BLESSING_HELP[def]!;

  const on = b.placed(target?.card);
  switch (def) {
    case 'starfall':
      return 400 + 5 * b.lead(on!.owner) + unicornValue(on!.card.def);
    case 'lasso-of-light':
      return 450 + 5 * b.lead(on!.owner) + unicornValue(on!.card.def);
    case 'gust-of-wind':
      return gustScore(b, target!.card!);
    case 'second-dawn':
      return 250 + 10 * unicornValue(b.view.discard.find((c) => c.uid === target!.card)!.def);
    case 'wishing-well':
      return 220;
    case 'butterfingers':
      return 180;
    case 'cleansing-rain':
      return 200 + b.me.stable.reduce((n, c) => n + 3 * (CURSE_HARM[c.def] ?? 0), 0);
    case 'moonlit-swap': {
      const gain = b.seat(target!.player!).handCount - (b.view.hand.length - 1);
      return gain >= 2 ? 150 + 10 * gain : -50;
    }
    default:
      return 0;
  }
}

// ---- Response windows

/** Whether `play` is aimed at the bot or one of its cards (a Curse taken off it doesn't count). */
function aimsAtMe(b: Board, play: Play): boolean {
  const me = b.me.id;
  if (play.target?.player === me) return true;
  const on = b.placed(play.target?.card);
  return on?.owner === me && kindOf(on.card.def) !== 'curse';
}

/** What is at stake for the bot if `play`, someone else's card, resolves. */
function threat(b: Board, play: Play): Stake {
  const winners = b.winnersIf(play);
  if (winners.includes(b.me.id)) return null;
  if (winners.length > 0) return 'win';
  return aimsAtMe(b, play) || kindOf(play.card.def) === 'mythic' ? 'harm' : null;
}

/**
 * Whether to cancel, judged by the card at the bottom of the chain (each cancel flips whether it resolves).
 * The bot's own card that would not resolve: answer. Someone else's threat that would resolve: cancel it when it
 * was just played, when the cancel on top is aimed at the bot's own cancel, or at any depth when it would win.
 * Hold Your Horses first; Final Word only when a win is at stake.
 */
function respondTo(b: Board, legal: Action[]): Action {
  const pass = legal.find((a) => a.type === 'pass')!;
  const chain = b.view.chain!;
  const [original] = chain;
  const resolves = chainEffective(chain)[0];
  const me = b.me.id;
  let stake: Stake = null;
  if (original.player === me) {
    if (!resolves) stake = b.winnersIf(original).includes(me) ? 'win' : 'harm';
  } else if (resolves) {
    const t = threat(b, original);
    const below = chain.at(-2);
    if (t === 'win' || chain.length === 1 || below?.player === me) stake = t;
  }
  if (!stake) return pass;
  const cancel = (def: CardDefId) => legal.find((a) => a.type === 'respond' && b.held(a.card).def === def);
  return cancel('hold-your-horses') ?? (stake === 'win' ? cancel('final-word') : undefined) ?? pass;
}

// ---- Choices and discards

/** Rascal: a Curse off the bot, or a Blessing off the leader; never the bot's Blessing or another's Curse. */
function rascalScore(b: Board, uid: Uid): number {
  const { card, owner } = b.placed(uid)!;
  const kind = kindOf(card.def);
  if (owner === b.me.id) return kind === 'curse' ? 100 + CURSE_HARM[card.def]! : -1;
  return kind === 'blessing' ? 40 + 5 * b.lead(owner) + BLESSING_HELP[card.def]! : -1;
}

/** How good a choice is; declining (null) scores 0. */
function choiceScore(b: Board, purpose: ChoosePurpose, choice: Target | null): number {
  if (choice === null) return 0;
  switch (purpose) {
    case 'duchess':
      return 10 * b.lead(choice.player!) + b.seat(choice.player!).handCount;
    case 'moonsong':
      return unicornValue(b.view.discard.find((c) => c.uid === choice.card)!.def);
    case 'rascal':
      return rascalScore(b, choice.card!);
    case 'whisperwing': {
      const { def } = b.placed(choice.card)!.card;
      const wasted = SINGLE.has(def) && b.has(choice.player!, def) ? 30 : 0;
      return 50 + CURSE_HARM[def]! + 5 * b.lead(choice.player!) - wasted;
    }
  }
}

/** How much a card in hand is worth keeping: see KEEP; Cleansing Rain is worth more with a Curse to clear. */
function keepScore(b: Board, def: CardDefId): number {
  if (def === 'cleansing-rain' && b.me.stable.some((c) => kindOf(c.def) === 'curse')) return 60;
  return KEEP[def] ?? (kindOf(def) === 'mythic' ? 80 : 70);
}

/** The `count` cards least worth keeping, in hand order among equals. */
function discardLeast(b: Board, count: number, promptId: number): Action {
  const ranked = b.view.hand
    .map((card, i) => ({ card, i, keep: keepScore(b, card.def) }))
    .sort((x, y) => x.keep - y.keep || x.i - y.i);
  return { type: 'discard', cards: ranked.slice(0, count).map((r) => r.card.uid), promptId };
}

/**
 * The bot's action at the current prompt, or null when the prompt is not waiting on it (or it has passed).
 * Plays a winning card, then unicorns, then the rest (Starfall, Lasso and Curses at the leader); cancels cards
 * that would let someone else win, aim at it or are Mythics; discards its least useful cards, cancels last.
 * Decides from viewFor(state, playerId) and legalActions only. The rng breaks ties between equal choices.
 */
export function botDecide(state: GameState, playerId: string, rng: Rng): Action | null {
  const legal = legalActions(state, playerId);
  if (legal.length === 0) return null;
  const view = viewFor(state, playerId);
  const b = new Board(view);
  const prompt = view.prompt!;
  switch (prompt.kind) {
    case 'action':
      return best(legal, (a) => turnScore(b, a), rng);
    case 'respond':
      return respondTo(b, legal);
    case 'choose':
      return best(legal, (a) => choiceScore(b, prompt.purpose, a.type === 'choose' ? a.choice : null), rng);
    case 'discard':
      return discardLeast(b, prompt.count, prompt.id);
  }
}
