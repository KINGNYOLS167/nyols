import { describe, expect, it } from 'vitest';
import { DECK_LIST, type CardDefId } from '../../src/shared/cards';
import { handLimit } from '../../src/shared/effects';
import { apply, type Action, type ApplyResult } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import type { CardRef, GameState, Target } from '../../src/shared/types';
import { winTarget } from '../../src/shared/view';
import { scenario } from './helpers';

type Intent = Action extends infer A ? (A extends unknown ? Omit<A, 'promptId'> : never) : never;
type Unsequenced = GameEvent extends infer E ? (E extends unknown ? Omit<E, 'seq'> : never) : never;

const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const hand = (s: GameState, id: string) => player(s, id).hand;
const stable = (s: GameState, id: string) => player(s, id).stable;
const defs = (cards: CardRef[]) => cards.map((c) => c.def);
const types = (events: GameEvent[]) => events.map((e) => e.type);
/** Events without their sequence numbers, for comparing whole lists. */
const plain = (events: GameEvent[]): Unsequenced[] => events.map(({ seq: _seq, ...e }) => e as Unsequenced);
/** The events from `type`'s first occurrence on, without sequence numbers. */
const from = (events: GameEvent[], type: GameEvent['type']) => plain(events.slice(events.findIndex((e) => e.type === type)));
/** The first card with this def in the player's hand. */
const held = (s: GameState, id: string, def: CardDefId): CardRef => hand(s, id).find((c) => c.def === def)!;
/** Every card in every zone, the chain included. */
const allCards = (s: GameState): CardRef[] => [
  ...s.deck,
  ...s.discard,
  ...s.cradle,
  ...s.players.flatMap((p) => [...p.hand, ...p.stable]),
  ...(s.chain ?? []).map((item) => item.card),
];
const SEVEN: CardDefId[] = ['bramble', 'cinder', 'tidewhisk', 'dunemist', 'pebble', 'frostfern', 'lumen'];

/** Applies an intent against the current prompt id. */
const act = (s: GameState, playerId: string, intent: Intent): ApplyResult =>
  apply(s, playerId, { ...intent, promptId: s.prompt?.id ?? -1 } as Action);

function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if (!r.ok) throw new Error(`rejected: ${r.error}`);
  return r;
}

/** Applies each move in order, each against the prompt current at that point; all must be accepted. */
function moves(s: GameState, ...list: [string, Intent][]): { state: GameState; events: GameEvent[] } {
  const events: GameEvent[] = [];
  for (const [playerId, intent] of list) {
    const r = ok(act(s, playerId, intent));
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

const play = (card: CardRef, target?: Target): Intent =>
  target ? { type: 'play', card: card.uid, target } : { type: 'play', card: card.uid };
const respond = (card: CardRef): Intent => ({ type: 'respond', card: card.uid });
const choose = (choice: Target | null): Intent => ({ type: 'choose', choice });
const pass: Intent = { type: 'pass' };

describe('unicorns and mythic unicorns', () => {
  it('a unicorn and a mythic enter their player\'s Stable', () => {
    const s = scenario({ players: 2, hands: { 0: ['bramble', 'thornback'] }, playsLeft: 2 });
    const bramble = held(s, 'p0', 'bramble');
    const thornback = held(s, 'p0', 'thornback');
    const { state, events } = moves(s, ['p0', play(bramble)], ['p1', pass], ['p0', play(thornback)], ['p1', pass]);
    expect(plain(events.filter((e) => e.type === 'enteredStable'))).toEqual([
      { type: 'enteredStable', player: 'p0', card: bramble, how: 'played' },
      { type: 'enteredStable', player: 'p0', card: thornback, how: 'played' },
    ]);
    expect(defs(stable(state, 'p0'))).toEqual(['foal-1', 'bramble', 'thornback']);
    expect(state.stats.p0).toMatchObject({ cardsPlayed: 2, unicornsSummoned: 2 });
    expect(state.chain).toBeNull();
  });

  it('lumen draws 2', () => {
    const s = scenario({ players: 2, hands: { 0: ['lumen'] }, deck: ['cinder', 'pebble', 'bramble'] });
    const lumen = held(s, 'p0', 'lumen');
    const { state, events } = moves(s, ['p0', play(lumen)], ['p1', pass]);
    const [cinder, pebble] = hand(state, 'p0');
    expect(defs(hand(state, 'p0'))).toEqual(['cinder', 'pebble']);
    expect(from(events, 'chainResolved').slice(1, 3)).toEqual([
      { type: 'enteredStable', player: 'p0', card: lumen, how: 'played' },
      { type: 'drew', player: 'p0', count: 2, cards: [cinder, pebble] },
    ]);
    expect(stable(state, 'p0')).toContainEqual(lumen);
    expect(state.prompt).toMatchObject({ kind: 'action', player: 'p1' });
  });

  it('duchess-gilda takes a random card from the chosen player', () => {
    const s = scenario({ players: 4, hands: { 0: ['duchess-gilda', 'frostfern'], 1: ['bramble'], 3: ['cinder', 'pebble'] } });
    const duchess = held(s, 'p0', 'duchess-gilda');
    const frostfern = held(s, 'p0', 'frostfern');
    const theirs = [...hand(s, 'p3')];
    let r = moves(s, ['p0', play(duchess)], ['p1', pass], ['p2', pass], ['p3', pass]);
    expect(types(r.events).slice(-2)).toEqual(['chainResolved', 'enteredStable']);
    // Only other players, and only those holding cards, are offered.
    expect(r.state.prompt).toEqual({
      id: 3,
      kind: 'choose',
      player: 'p0',
      purpose: 'duchess',
      options: [{ player: 'p1' }, { player: 'p3' }],
      optional: false,
    });
    expect(r.state.winners).toBeNull();

    r = ok(act(r.state, 'p0', choose({ player: 'p3' })));
    const taken = r.events[0];
    expect(taken).toMatchObject({ type: 'tookRandom', from: 'p3', to: 'p0' });
    const card = (taken as Extract<GameEvent, { type: 'tookRandom' }>).card!;
    expect(theirs).toContainEqual(card);
    expect(hand(r.state, 'p0')).toEqual([frostfern, card]);
    expect(hand(r.state, 'p3')).toEqual(theirs.filter((c) => c.uid !== card.uid));
    expect(types(r.events).slice(1, 3)).toEqual(['turnEnded', 'turnStarted']);

    // With one player to take from there is nothing to choose: no prompt, the card is taken at once.
    const one = scenario({ players: 3, hands: { 0: ['duchess-gilda'], 2: ['cinder'] } });
    const auto = moves(one, ['p0', play(held(one, 'p0', 'duchess-gilda'))], ['p1', pass], ['p2', pass]);
    const cinder = held(one, 'p2', 'cinder');
    expect(from(auto.events, 'enteredStable')[1]).toEqual({ type: 'tookRandom', from: 'p2', to: 'p0', card: cinder });
    expect(hand(auto.state, 'p0')).toEqual([cinder]);
    expect(auto.state.nextPromptId).toBe(one.nextPromptId + 2);

    // With nobody holding cards the ability does nothing.
    const none = scenario({ players: 2, hands: { 0: ['duchess-gilda'] } });
    const idle = moves(none, ['p0', play(held(none, 'p0', 'duchess-gilda'))], ['p1', pass]);
    expect(types(idle.events)).not.toContain('tookRandom');
    expect(idle.state.prompt).toMatchObject({ kind: 'action', player: 'p1' });
  });

  it('moonsong takes the chosen discard unicorn', () => {
    const s = scenario({ players: 2, hands: { 0: ['moonsong'] }, discard: ['bramble', 'starfall', 'lumen'] });
    const [bramble, starfall, lumen] = s.discard;
    let r = moves(s, ['p0', play(held(s, 'p0', 'moonsong'))], ['p1', pass]);
    expect(r.state.prompt).toMatchObject({
      kind: 'choose',
      player: 'p0',
      purpose: 'moonsong',
      options: [{ card: bramble.uid }, { card: lumen.uid }],
      optional: false,
    });
    r = ok(act(r.state, 'p0', choose({ card: lumen.uid })));
    expect(plain(r.events)[0]).toEqual({ type: 'tookFromDiscard', player: 'p0', card: lumen });
    expect(hand(r.state, 'p0')).toEqual([lumen]);
    expect(r.state.discard).toEqual([bramble, starfall]);

    // A single unicorn in the discard is taken without a prompt; none means nothing happens.
    const one = scenario({ players: 2, hands: { 0: ['moonsong'] }, discard: ['starfall', 'pebble'] });
    const auto = moves(one, ['p0', play(held(one, 'p0', 'moonsong'))], ['p1', pass]);
    expect(from(auto.events, 'enteredStable')[1]).toEqual({ type: 'tookFromDiscard', player: 'p0', card: one.discard[1] });
    const none = scenario({ players: 2, hands: { 0: ['moonsong'] }, discard: ['starfall'] });
    const idle = moves(none, ['p0', play(held(none, 'p0', 'moonsong'))], ['p1', pass]);
    expect(types(idle.events)).not.toContain('tookFromDiscard');
    expect(idle.state.discard).toEqual(none.discard);
  });

  it('rascal may destroy a chosen blessing or curse, or skip with choice null', () => {
    const spec = {
      players: 3,
      hands: { 0: ['rascal'] as CardDefId[] },
      stables: { 0: ['foal-1', 'twin-gallop'] as CardDefId[], 2: ['foal-3', 'pebble', 'lost-horseshoe'] as CardDefId[] },
    };
    const s = scenario(spec);
    const twin = stable(s, 'p0')[1];
    const curse = stable(s, 'p2')[2];
    const at = moves(s, ['p0', play(held(s, 'p0', 'rascal'))], ['p1', pass], ['p2', pass]).state;
    expect(at.prompt).toMatchObject({
      kind: 'choose',
      player: 'p0',
      purpose: 'rascal',
      options: [{ card: twin.uid }, { card: curse.uid }],
      optional: true,
    });

    const r = ok(act(at, 'p0', choose({ card: curse.uid })));
    expect(plain(r.events)[0]).toEqual({ type: 'destroyed', owner: 'p2', card: curse });
    expect(defs(stable(r.state, 'p2'))).toEqual(['foal-3', 'pebble']);
    expect(r.state.discard).toEqual([curse]);

    const skip = ok(act(at, 'p0', choose(null)));
    expect(types(skip.events)).not.toContain('destroyed');
    expect(defs(stable(skip.state, 'p2'))).toEqual(['foal-3', 'pebble', 'lost-horseshoe']);
    expect(defs(stable(skip.state, 'p0'))).toEqual(['foal-1', 'twin-gallop', 'rascal']);

    // Optional: even a single option is offered. With none, no prompt.
    const one = scenario({ players: 2, hands: { 0: ['rascal'] }, stables: { 1: ['foal-2', 'bog-chains'] } });
    expect(moves(one, ['p0', play(held(one, 'p0', 'rascal'))]).state.prompt).toMatchObject({
      kind: 'choose',
      purpose: 'rascal',
      options: [{ card: stable(one, 'p1')[1].uid }],
    });
    const none = scenario({ players: 2, hands: { 0: ['rascal'] } });
    const idle = moves(none, ['p0', play(held(none, 'p0', 'rascal'))], ['p1', pass]);
    expect(idle.state.prompt).toMatchObject({ kind: 'action', player: 'p1' });
  });

  it('whisperwing at start of turn may move a curse from its own Stable to a chosen other player', () => {
    const events: GameEvent[] = [];
    const s = scenario(
      { players: 3, stables: { 0: ['foal-1', 'whisperwing', 'lost-horseshoe', 'bog-chains'] }, at: 'startTurn', deck: ['cinder'] },
      events,
    );
    const [, , lost, bog] = stable(s, 'p0');
    // The choice comes before the turn's draw.
    expect(types(events)).toEqual(['turnStarted']);
    expect(s.prompt).toEqual({
      id: 1,
      kind: 'choose',
      player: 'p0',
      purpose: 'whisperwing',
      options: [
        { card: lost.uid, player: 'p1' },
        { card: lost.uid, player: 'p2' },
        { card: bog.uid, player: 'p1' },
        { card: bog.uid, player: 'p2' },
      ],
      optional: true,
    });

    const r = ok(act(s, 'p0', choose({ card: bog.uid, player: 'p2' })));
    expect(plain(r.events).slice(0, 2)).toEqual([
      { type: 'curseMoved', from: 'p0', to: 'p2', card: bog },
      { type: 'drew', player: 'p0', count: 1, cards: [s.deck[0]] },
    ]);
    expect(defs(stable(r.state, 'p0'))).toEqual(['foal-1', 'whisperwing', 'lost-horseshoe']);
    expect(defs(stable(r.state, 'p2'))).toEqual(['foal-3', 'bog-chains']);
    expect(r.state.prompt).toMatchObject({ kind: 'action', player: 'p0', canDraw: true });

    const skip = ok(act(s, 'p0', choose(null)));
    expect(types(skip.events)).toEqual(['drew']);
    expect(stable(skip.state, 'p0')).toEqual(stable(s, 'p0'));

    // A curse moved away has no start-of-turn effect left for its old owner.
    const ivy = scenario({
      players: 2,
      hands: { 0: ['pebble'] },
      stables: { 0: ['foal-1', 'whisperwing', 'withering-ivy'] },
      at: 'startTurn',
    });
    const moved = ok(act(ivy, 'p0', choose({ card: stable(ivy, 'p0')[2].uid, player: 'p1' })));
    expect(types(moved.events)).toEqual(['curseMoved', 'drew']);
    expect(defs(hand(moved.state, 'p0'))).toEqual(['pebble', 'pebble']);

    // Without a curse there is nothing to move and no prompt.
    const calm: GameEvent[] = [];
    const t = scenario({ players: 2, stables: { 0: ['foal-1', 'whisperwing'] }, at: 'startTurn' }, calm);
    expect(types(calm)).toEqual(['turnStarted', 'drew']);
    expect(t.prompt).toMatchObject({ kind: 'action', player: 'p0' });
  });

  it('a stolen mythic does not use its enter ability', () => {
    const s = scenario({ players: 2, hands: { 0: ['lasso-of-light'] }, stables: { 1: ['foal-2', 'lumen'] } });
    const lumen = stable(s, 'p1')[1];
    const { state, events } = moves(s, ['p0', play(held(s, 'p0', 'lasso-of-light'), { card: lumen.uid })], ['p1', pass]);
    expect(from(events, 'chainResolved').slice(1, 3)).toEqual([
      { type: 'stolen', from: 'p1', to: 'p0', card: lumen },
      { type: 'spellResolved', player: 'p0', card: expect.objectContaining({ def: 'lasso-of-light' }) },
    ]);
    expect(hand(state, 'p0')).toEqual([]);
  });
});

describe('spells', () => {
  it('starfall destroys: a foal goes to the cradle, others to the discard', () => {
    const s = scenario({ players: 3, hands: { 0: ['starfall', 'starfall'] }, stables: { 1: ['foal-2', 'bramble'] }, playsLeft: 2 });
    const [first, second] = hand(s, 'p0');
    const [foal, bramble] = stable(s, 'p1');
    let r = moves(s, ['p0', play(first, { card: bramble.uid })], ['p1', pass], ['p2', pass]);
    expect(from(r.events, 'chainResolved').slice(1, 3)).toEqual([
      { type: 'destroyed', owner: 'p1', card: bramble },
      { type: 'spellResolved', player: 'p0', card: first },
    ]);
    expect(r.state.discard).toEqual([bramble, first]);
    expect(r.state.stats.p0.destroyed).toBe(1);
    expect(r.state.chain).toBeNull();

    r = moves(r.state, ['p0', play(second, { card: foal.uid })], ['p1', pass], ['p2', pass]);
    expect(from(r.events, 'chainResolved')[1]).toEqual({ type: 'destroyed', owner: 'p1', card: foal });
    expect(stable(r.state, 'p1')).toEqual([]);
    expect(r.state.cradle).toContainEqual(foal);
    expect(r.state.discard).toEqual([bramble, first, second]);
    expect(r.state.stats.p0.destroyed).toBe(2);
  });

  it('lasso-of-light steals a unicorn, a foal too', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['lasso-of-light', 'lasso-of-light'] },
      stables: { 1: ['foal-2', 'cinder'] },
      playsLeft: 2,
    });
    const [first, second] = hand(s, 'p0');
    const [foal, cinder] = stable(s, 'p1');
    let r = moves(s, ['p0', play(first, { card: cinder.uid })], ['p1', pass]);
    expect(from(r.events, 'chainResolved')[1]).toEqual({ type: 'stolen', from: 'p1', to: 'p0', card: cinder });
    r = moves(r.state, ['p0', play(second, { card: foal.uid })], ['p1', pass]);
    expect(from(r.events, 'chainResolved')[1]).toEqual({ type: 'stolen', from: 'p1', to: 'p0', card: foal });
    expect(defs(stable(r.state, 'p0'))).toEqual(['foal-1', 'cinder', 'foal-2']);
    expect(stable(r.state, 'p1')).toEqual([]);
    expect(r.state.discard).toEqual([first, second]);
    expect(r.state.stats.p0).toMatchObject({ stolen: 2, unicornsSummoned: 0 });
  });

  it('gust-of-wind returns a card to the hand of the player whose Stable it is in; a foal goes to the cradle', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['gust-of-wind', 'gust-of-wind', 'gust-of-wind'] },
      stables: { 1: ['foal-2', 'lost-horseshoe'], 2: ['foal-3', 'pebble'] },
      playsLeft: 3,
    });
    const [a, b, c] = hand(s, 'p0');
    const curse = stable(s, 'p1')[1];
    const [foal, pebble] = stable(s, 'p2');
    const gust = (st: GameState, card: CardRef, target: CardRef) =>
      moves(st, ['p0', play(card, { card: target.uid })], ['p1', pass], ['p2', pass]);

    let r = gust(s, a, curse);
    expect(from(r.events, 'chainResolved')[1]).toEqual({ type: 'returned', owner: 'p1', card: curse });
    expect(hand(r.state, 'p1')).toEqual([curse]);
    expect(defs(stable(r.state, 'p1'))).toEqual(['foal-2']);

    r = gust(r.state, b, foal);
    expect(from(r.events, 'chainResolved')[1]).toEqual({ type: 'returned', owner: 'p2', card: foal });
    expect(r.state.cradle).toContainEqual(foal);
    expect(hand(r.state, 'p2')).toEqual([]);

    r = gust(r.state, c, pebble);
    expect(hand(r.state, 'p2')).toEqual([pebble]);
    expect(stable(r.state, 'p2')).toEqual([]);
    expect(r.state.discard).toEqual([a, b, c]);
  });

  it('moonlit-swap swaps hands', () => {
    const s = scenario({ players: 3, hands: { 0: ['moonlit-swap', 'bramble'], 1: ['cinder', 'pebble', 'tidewhisk'] }, playsLeft: 2 });
    const [swap, bramble] = hand(s, 'p0');
    const theirs = hand(s, 'p1');
    const { state, events } = moves(s, ['p0', play(swap, { player: 'p1' })], ['p1', pass], ['p2', pass]);
    expect(from(events, 'chainResolved').slice(1, 3)).toEqual([
      { type: 'handsSwapped', a: 'p0', b: 'p1' },
      { type: 'spellResolved', player: 'p0', card: swap },
    ]);
    expect(hand(state, 'p0')).toEqual(theirs);
    expect(hand(state, 'p1')).toEqual([bramble]);
  });

  it('second-dawn takes the targeted discard unicorn', () => {
    const s = scenario({ players: 2, hands: { 0: ['second-dawn'] }, discard: ['cinder', 'moonsong'] });
    const spell = held(s, 'p0', 'second-dawn');
    const [cinder, moonsong] = s.discard;
    const { state, events } = moves(s, ['p0', play(spell, { card: cinder.uid })], ['p1', pass]);
    expect(from(events, 'chainResolved')[1]).toEqual({ type: 'tookFromDiscard', player: 'p0', card: cinder });
    expect(hand(state, 'p0')).toEqual([cinder]);
    expect(state.discard).toEqual([moonsong, spell]);
  });

  it('cleansing-rain discards every curse in your own Stable', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['cleansing-rain'] },
      stables: { 0: ['foal-1', 'lost-horseshoe', 'twin-gallop', 'fog-of-doubt'], 1: ['foal-2', 'withering-ivy'] },
    });
    const rain = held(s, 'p0', 'cleansing-rain');
    const [, lost, , fog] = stable(s, 'p0');
    const { state, events } = moves(s, ['p0', play(rain)], ['p1', pass]);
    expect(from(events, 'chainResolved').slice(1, 4)).toEqual([
      { type: 'discarded', player: 'p0', card: lost, random: false },
      { type: 'discarded', player: 'p0', card: fog, random: false },
      { type: 'spellResolved', player: 'p0', card: rain },
    ]);
    expect(defs(stable(state, 'p0'))).toEqual(['foal-1', 'twin-gallop']);
    expect(defs(stable(state, 'p1'))).toEqual(['foal-2', 'withering-ivy']);
    expect(state.discard).toEqual([lost, fog, rain]);
  });

  it('butterfingers discards one random card from each other player with cards', () => {
    const s = scenario({
      players: 4,
      hands: { 0: ['butterfingers', 'bramble'], 1: ['cinder', 'pebble'], 3: ['tidewhisk'] },
      playsLeft: 2,
    });
    const spell = held(s, 'p0', 'butterfingers');
    const before = hand(s, 'p1');
    const tidewhisk = held(s, 'p3', 'tidewhisk');
    const { state, events } = moves(s, ['p0', play(spell)], ['p1', pass], ['p2', pass], ['p3', pass]);
    const after = from(events, 'chainResolved').slice(1, 4);
    expect(after[0]).toMatchObject({ type: 'discarded', player: 'p1', random: true });
    const lost = (after[0] as { card: CardRef }).card;
    expect(before).toContainEqual(lost);
    expect(after.slice(1)).toEqual([
      { type: 'discarded', player: 'p3', card: tidewhisk, random: true },
      { type: 'spellResolved', player: 'p0', card: spell },
    ]);
    expect(hand(state, 'p1')).toEqual(before.filter((c) => c.uid !== lost.uid));
    expect(hand(state, 'p3')).toEqual([]);
    expect(defs(hand(state, 'p0'))).toEqual(['bramble']);
    expect(state.discard).toEqual([lost, tidewhisk, spell]);
  });

  it('wishing-well draws 2, staying on the chain while it draws', () => {
    const s = scenario({ players: 2, hands: { 0: ['wishing-well'] }, deck: ['cinder', 'pebble', 'bramble'], playsLeft: 2 });
    const well = held(s, 'p0', 'wishing-well');
    const { state, events } = moves(s, ['p0', play(well)], ['p1', pass]);
    expect(from(events, 'chainResolved').slice(1)).toEqual([
      { type: 'drew', player: 'p0', count: 2, cards: hand(state, 'p0') },
      { type: 'spellResolved', player: 'p0', card: well },
    ]);
    expect(defs(hand(state, 'p0'))).toEqual(['cinder', 'pebble']);

    // A reshuffle mid-draw cannot take the resolving spell back into the deck.
    const t = scenario({ players: 2, hands: { 0: ['wishing-well'] }, deck: ['cinder'], discard: ['pebble'], playsLeft: 2 });
    const r = moves(t, ['p0', play(held(t, 'p0', 'wishing-well'))], ['p1', pass]);
    expect(types(r.events).slice(-5)).toEqual(['chainResolved', 'drew', 'deckReshuffled', 'drew', 'spellResolved']);
    expect(defs(hand(r.state, 'p0'))).toEqual(['cinder', 'pebble']);
    expect(r.state.deck).toEqual([]);
    expect(defs(r.state.discard)).toEqual(['wishing-well']);

    // With nothing left to draw the game ends; the spell is still on the chain, so still counted.
    const dry = scenario({ players: 2, hands: { 0: ['wishing-well'] }, stables: { 1: ['foal-2', 'pebble'] }, deck: [] });
    const end = moves(dry, ['p0', play(held(dry, 'p0', 'wishing-well'))], ['p1', pass]);
    expect(plain(end.events).at(-1)).toEqual({ type: 'gameOver', winners: ['p1'], reason: 'deck-empty' });
    expect(end.state.chain).toEqual([{ card: held(dry, 'p0', 'wishing-well'), player: 'p0' }]);
    expect(allCards(end.state)).toHaveLength(allCards(dry).length);
  });
});

describe('blessings and curses', () => {
  it('golden-horseshoe draws 1 extra at start of turn', () => {
    const events: GameEvent[] = [];
    const s = scenario(
      { players: 2, stables: { 0: ['foal-1', 'golden-horseshoe', 'golden-horseshoe'] }, deck: ['cinder', 'pebble', 'bramble'], at: 'startTurn' },
      events,
    );
    const [cinder, pebble, bramble] = hand(s, 'p0');
    expect(plain(events)).toEqual([
      { type: 'turnStarted', player: 'p0', turn: 1 },
      { type: 'drew', player: 'p0', count: 1, cards: [cinder] },
      { type: 'drew', player: 'p0', count: 1, cards: [pebble] },
      { type: 'drew', player: 'p0', count: 1, cards: [bramble] },
    ]);
  });

  it('twin-gallop gives playsLeft 2; the second action prompt has canDraw false, canEnd true', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['bramble', 'cinder'] },
      stables: { 0: ['foal-1', 'twin-gallop', 'twin-gallop'] },
      at: 'startTurn',
    });
    expect(s.turn).toMatchObject({ player: 'p0', playsLeft: 2, played: 0 });
    expect(s.prompt).toMatchObject({ kind: 'action', player: 'p0', canDraw: true, canEnd: false });

    let r = moves(s, ['p0', play(held(s, 'p0', 'bramble'))], ['p1', pass]);
    expect(r.state.turn).toMatchObject({ player: 'p0', playsLeft: 1, played: 1 });
    expect(r.state.prompt).toMatchObject({ kind: 'action', player: 'p0', canDraw: false, canEnd: true });
    expect(act(r.state, 'p0', { type: 'draw' }).ok).toBe(false);

    r = moves(r.state, ['p0', play(held(r.state, 'p0', 'cinder'))], ['p1', pass]);
    expect(defs(stable(r.state, 'p0'))).toEqual(['foal-1', 'twin-gallop', 'twin-gallop', 'bramble', 'cinder']);
    expect(r.state.turn).toMatchObject({ player: 'p1', playsLeft: 1, played: 0 });

    // Ending after one of the two plays is allowed.
    const once = moves(s, ['p0', play(held(s, 'p0', 'bramble'))], ['p1', pass], ['p0', { type: 'end' }]);
    expect(once.state.turn.player).toBe('p1');
  });

  it('starlit-shield and thornback block destroy', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['starfall'] },
      stables: { 1: ['foal-2', 'thornback'], 2: ['foal-3', 'starlit-shield', 'bramble'] },
    });
    const starfall = held(s, 'p0', 'starfall');
    const [foal2, thornback] = stable(s, 'p1');
    const [foal3, , bramble] = stable(s, 'p2');
    for (const target of [thornback, foal3, bramble]) expect(act(s, 'p0', play(starfall, { card: target.uid })).ok).toBe(false);
    const r = moves(s, ['p0', play(starfall, { card: foal2.uid })], ['p1', pass], ['p2', pass]);
    expect(from(r.events, 'chainResolved')[1]).toEqual({ type: 'destroyed', owner: 'p1', card: foal2 });
    expect(defs(stable(r.state, 'p1'))).toEqual(['thornback']);

    // With every other unicorn protected, starfall cannot be played at all.
    const safe = scenario({ players: 2, hands: { 0: ['starfall'] }, stables: { 1: ['thornback', 'starlit-shield', 'cinder'] } });
    const card = held(safe, 'p0', 'starfall');
    for (const target of [undefined, ...stable(safe, 'p1').map((c) => ({ card: c.uid }))])
      expect(act(safe, 'p0', play(card, target)).ok).toBe(false);
  });

  it('bog-chains removes the player from response eligibility', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['bramble'], 1: ['hold-your-horses'], 2: ['hold-your-horses'] },
      stables: { 1: ['foal-2', 'bog-chains'] },
    });
    const r = ok(act(s, 'p0', play(held(s, 'p0', 'bramble'))));
    expect(r.state.prompt).toMatchObject({ kind: 'respond', eligible: ['p2'] });
    expect(act(r.state, 'p1', respond(held(s, 'p1', 'hold-your-horses'))).ok).toBe(false);
    const t = ok(act(r.state, 'p2', respond(held(s, 'p2', 'hold-your-horses'))));
    expect(t.state.prompt).toMatchObject({ kind: 'respond', eligible: ['p0'] });
  });

  it('withering-ivy discards a random card at start of turn', () => {
    const events: GameEvent[] = [];
    const s = scenario(
      { players: 2, hands: { 0: ['bramble', 'cinder'] }, stables: { 0: ['foal-1', 'withering-ivy'] }, deck: ['pebble'], at: 'startTurn' },
      events,
    );
    expect(types(events)).toEqual(['turnStarted', 'discarded', 'drew']);
    expect(events[1]).toMatchObject({ type: 'discarded', player: 'p0', random: true });
    const lost = (events[1] as { card: CardRef }).card;
    expect(['bramble', 'cinder']).toContain(lost.def);
    expect(s.discard).toEqual([lost]);
    expect(hand(s, 'p0')).toHaveLength(2);
    expect(hand(s, 'p0')).not.toContainEqual(lost);

    // An empty hand has nothing to lose.
    const quiet: GameEvent[] = [];
    scenario({ players: 2, stables: { 0: ['foal-1', 'withering-ivy'] }, at: 'startTurn' }, quiet);
    expect(types(quiet)).toEqual(['turnStarted', 'drew']);
  });

  it('start-of-turn effects run in the order their cards entered the Stable', () => {
    const run = (order: CardDefId[]) => {
      const events: GameEvent[] = [];
      const s = scenario({ players: 2, stables: { 0: ['foal-1', ...order] }, deck: ['cinder', 'pebble'], at: 'startTurn' }, events);
      return { types: types(events), hand: defs(hand(s, 'p0')) };
    };
    // Ivy first finds an empty hand; the horseshoe's card is safe.
    expect(run(['withering-ivy', 'golden-horseshoe'])).toEqual({
      types: ['turnStarted', 'drew', 'drew'],
      hand: ['cinder', 'pebble'],
    });
    // Horseshoe first: ivy then discards the card it drew.
    expect(run(['golden-horseshoe', 'withering-ivy'])).toEqual({
      types: ['turnStarted', 'drew', 'discarded', 'drew'],
      hand: ['pebble'],
    });
  });

  it('lost-horseshoe makes hand limit 4', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['bramble', 'cinder', 'pebble', 'tidewhisk', 'dunemist'] },
      stables: { 0: ['foal-1', 'lost-horseshoe'] },
      deck: ['frostfern', 'lumen'],
    });
    expect(handLimit(s, player(s, 'p0'))).toBe(4);
    expect(handLimit(s, player(s, 'p1'))).toBe(7);
    const r = ok(act(s, 'p0', { type: 'draw' }));
    expect(r.state.prompt).toEqual({ id: 2, kind: 'discard', player: 'p0', count: 2 });
  });

  it('fog-of-doubt raises win target by 1', () => {
    const fogged = scenario({ players: 2, stables: { 1: [...SEVEN, 'fog-of-doubt'] }, active: 1, at: 'startTurn' });
    expect(winTarget(fogged, player(fogged, 'p1'))).toBe(8);
    expect(fogged.winners).toBeNull();
    expect(fogged.prompt).toMatchObject({ kind: 'action', player: 'p1' });

    const eight = scenario({ players: 2, stables: { 1: [...SEVEN, 'fog-of-doubt', 'foal-2'] }, active: 1, at: 'startTurn' });
    expect(eight.winners).toEqual(['p1']);
  });
});

describe('choices, plays and the end of the game', () => {
  it('choose takes one of the offered options, or null only when the choice is optional', () => {
    const s = scenario({ players: 3, hands: { 0: ['duchess-gilda'], 1: ['bramble'], 2: ['cinder'] } });
    const at = moves(s, ['p0', play(held(s, 'p0', 'duchess-gilda'))], ['p1', pass], ['p2', pass]).state;
    expect(at.prompt).toMatchObject({ kind: 'choose', optional: false });
    const before = structuredClone(at);
    const rejected: unknown[] = [
      null,
      undefined,
      'p1',
      ['p1'],
      {},
      { player: 'p0' },
      { player: 'stranger' },
      { player: 'p1', card: 'c1' },
      { player: 'p1', extra: true },
    ];
    for (const choice of rejected) {
      const r = act(at, 'p0', { type: 'choose', choice } as Intent);
      expect(r.ok, JSON.stringify(choice)).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/\w/);
    }
    expect(act(at, 'p1', choose({ player: 'p1' })).ok).toBe(false);
    expect(act(at, 'p0', { type: 'pass' }).ok).toBe(false);
    expect(at).toEqual(before);
    expect(act(at, 'p0', choose({ player: 'p1' })).ok).toBe(true);
  });

  it('random picks come from the game rng', () => {
    const ivy = (rng: number) =>
      scenario({ players: 2, hands: { 0: SEVEN }, stables: { 0: ['foal-1', 'withering-ivy'] }, at: 'startTurn', rng })
        .discard[0].def;
    const duchess = (rng: number) => {
      const s = scenario({ players: 2, hands: { 0: ['duchess-gilda'], 1: SEVEN }, rng });
      return hand(moves(s, ['p0', play(held(s, 'p0', 'duchess-gilda'))], ['p1', pass]).state, 'p0')[0].def;
    };
    const seeds = Array.from({ length: 12 }, (_, i) => i + 1);
    for (const pick of [ivy, duchess]) {
      const picked = seeds.map(pick);
      // Not always the same card, and the same rng state always picks the same one.
      expect(new Set(picked).size).toBeGreaterThan(1);
      expect(seeds.map(pick)).toEqual(picked);
    }
  });

  it('a cancelled card still uses a play', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['bramble', 'lumen'], 1: ['hold-your-horses', 'hold-your-horses'] },
      playsLeft: 2,
    });
    const bramble = held(s, 'p0', 'bramble');
    const [first, second] = hand(s, 'p1');
    let r = moves(s, ['p0', play(bramble)], ['p1', respond(first)], ['p0', pass]);
    expect(r.state.discard).toEqual([bramble, first]);
    expect(r.state.turn).toMatchObject({ player: 'p0', played: 1, playsLeft: 1 });
    expect(r.state.prompt).toMatchObject({ kind: 'action', player: 'p0', canDraw: false, canEnd: true });

    // A cancelled mythic's ability does not happen either.
    r = moves(r.state, ['p0', play(held(s, 'p0', 'lumen'))], ['p1', respond(second)], ['p0', pass]);
    expect(types(r.events)).not.toContain('enteredStable');
    expect(r.events.filter((e) => e.type === 'drew' && e.player === 'p0')).toEqual([]);
    expect(r.state.turn).toMatchObject({ player: 'p1', played: 0, playsLeft: 1 });
  });

  it('win is declared only after the whole resolution finishes', () => {
    const six: CardDefId[] = ['foal-1', 'bramble', 'cinder', 'tidewhisk', 'dunemist', 'pebble'];
    const s = scenario({ players: 2, hands: { 0: ['lumen'], 1: ['hold-your-horses'] }, stables: { 0: six }, deck: ['frostfern', 'pebble'] });
    const { state, events } = moves(s, ['p0', play(held(s, 'p0', 'lumen'))], ['p1', pass]);
    expect(types(events)).toEqual(['cardPlayed', 'windowOpened', 'passed', 'chainResolved', 'enteredStable', 'drew', 'gameOver']);
    expect(plain(events).slice(-2)).toEqual([
      { type: 'drew', player: 'p0', count: 2, cards: hand(state, 'p0') },
      { type: 'gameOver', winners: ['p0'], reason: 'unicorns' },
    ]);
    expect(state.winners).toEqual(['p0']);
    expect(state.prompt).toBeNull();
    expect(state.steps).toEqual([]);

    const intents: Intent[] = [
      { type: 'draw' },
      { type: 'end' },
      { type: 'pass' },
      choose(null),
      { type: 'discard', cards: [] },
      play(hand(state, 'p0')[0]),
      respond(held(state, 'p1', 'hold-your-horses')),
    ];
    for (const id of [s.prompt!.id, state.nextPromptId - 1, state.nextPromptId])
      for (const p of ['p0', 'p1'])
        for (const intent of intents) expect(apply(state, p, { ...intent, promptId: id } as Action).ok).toBe(false);

    // An enter ability's choice also comes before the win.
    const d = scenario({ players: 3, hands: { 0: ['duchess-gilda'], 1: ['bramble'], 2: ['cinder'] }, stables: { 0: six } });
    const at = moves(d, ['p0', play(held(d, 'p0', 'duchess-gilda'))], ['p1', pass], ['p2', pass]).state;
    expect(at.prompt).toMatchObject({ kind: 'choose', purpose: 'duchess' });
    expect(at.winners).toBeNull();
    const won = ok(act(at, 'p0', choose({ player: 'p2' })));
    expect(types(won.events)).toEqual(['tookRandom', 'gameOver']);
    expect(won.state.winners).toEqual(['p0']);
  });

  it('a card in a resolving chain is still counted (71 cards) while its choose prompt is open', () => {
    const rest = [...DECK_LIST];
    const take = (def: CardDefId): CardDefId => rest.splice(rest.indexOf(def), 1)[0];
    const s = scenario({
      players: 3,
      hands: { 0: [take('duchess-gilda')], 1: [take('bramble')], 2: [take('cinder')] },
      deck: rest,
    });
    const counted = (st: GameState) => {
      const uids = allCards(st).map((c) => c.uid);
      expect(uids).toHaveLength(71);
      expect(new Set(uids).size).toBe(71);
    };
    counted(s);
    const duchess = held(s, 'p0', 'duchess-gilda');

    let r = ok(act(s, 'p0', play(duchess)));
    expect(r.state.chain).toEqual([{ card: duchess, player: 'p0' }]);
    counted(r.state);

    r = moves(r.state, ['p1', pass], ['p2', pass]);
    expect(r.state.prompt).toMatchObject({ kind: 'choose', player: 'p0', purpose: 'duchess' });
    counted(r.state);
    // Her ability runs once she has entered her Stable: she is counted there, and only there.
    expect(stable(r.state, 'p0')).toContainEqual(duchess);
    expect(r.state.chain).toBeNull();

    r = ok(act(r.state, 'p0', choose({ player: 'p1' })));
    counted(r.state);
  });
});
