import { CARDS, isUnicornKind, type CardKind, type CardTarget } from './cards';
import type { CardRef, GameState, PlayerState, Target, Uid } from './types';

const kindOf = (c: CardRef): CardKind => CARDS[c.def].kind;
const isUnicorn = (c: CardRef): boolean => isUnicornKind(kindOf(c));
const onCards = (cards: CardRef[]): Target[] => cards.map((c) => ({ card: c.uid }));
/** For cards that act without a chosen target: playable (null) or not ([]). */
const playableIf = (legal: boolean): Target[] | null => (legal ? null : []);

/** The unicorns in a Stable that can be destroyed: none under Starlit Shield, never Thornback. */
function destroyable(p: PlayerState): CardRef[] {
  if (p.stable.some((c) => c.def === 'starlit-shield')) return [];
  return p.stable.filter((c) => isUnicorn(c) && c.def !== 'thornback');
}

/** The unicorn cards in the discard pile (Foals never go there). */
export const discardUnicorns = (state: GameState): Target[] =>
  onCards(state.discard.filter((c) => kindOf(c) === 'unicorn' || kindOf(c) === 'mythic'));

const RULES: { [T in CardTarget]: (state: GameState, me: PlayerState, others: PlayerState[]) => Target[] | null } = {
  'other-unicorn-destroyable': (_s, _me, others) => onCards(others.flatMap(destroyable)),
  'other-unicorn': (_s, _me, others) => onCards(others.flatMap((p) => p.stable.filter(isUnicorn))),
  'any-stable-card': (s) => onCards(s.players.flatMap((p) => p.stable)),
  'other-player': (_s, _me, others) => others.map((p) => ({ player: p.id })),
  'other-player-with-cards': (_s, _me, others) => playableIf(others.some((p) => p.hand.length > 0)),
  'discard-unicorn': discardUnicorns,
  'self-has-curse': (_s, me) => playableIf(me.stable.some((c) => kindOf(c) === 'curse')),
};

/**
 * What `playerId` could play `card` on right now, in seat order.
 * null: it needs no target and can be played. []: it cannot be played now.
 * Instants are only ever played as responses, so they are never playable here.
 */
export function targetsFor(state: GameState, playerId: string, card: CardRef): Target[] | null {
  const def = CARDS[card.def];
  if (def.kind === 'instant') return [];
  if (!def.target) return null;
  const me = state.players.find((p) => p.id === playerId);
  if (!me) throw new Error(`No player ${playerId}`);
  return RULES[def.target](state, me, state.players.filter((p) => p !== me));
}

/** Whether `playerId` holds card `uid` and can play it now, on a target where it needs one. */
export function canPlay(state: GameState, playerId: string, uid: Uid): boolean {
  const card = state.players.find((p) => p.id === playerId)?.hand.find((c) => c.uid === uid);
  if (!card) return false;
  const targets = targetsFor(state, playerId, card);
  return targets === null || targets.length > 0;
}

/** Whether `given` (from a client, unchecked) names the same player or card as the legal target `legal`. */
export function sameTarget(legal: Target, given: unknown): boolean {
  if (typeof given !== 'object' || given === null) return false;
  const t = given as Record<string, unknown>;
  return t.card === legal.card && t.player === legal.player;
}
