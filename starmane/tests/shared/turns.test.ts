import { describe, expect, it } from 'vitest';
import { CARDS, type CardDefId } from '../../src/shared/cards';
import { handLimit } from '../../src/shared/effects';
import { apply, createGame, run, type Action, type ApplyResult } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import { makeRng } from '../../src/shared/rng';
import type { GameState } from '../../src/shared/types';
import { scenario } from './helpers';

type Intent = Action extends infer A ? (A extends unknown ? Omit<A, 'promptId'> : never) : never;

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
const hand = (s: GameState, id: string) => s.players.find((p) => p.id === id)!.hand;
const types = (events: GameEvent[]) => events.map((e) => e.type);
const repeat = (def: CardDefId, n: number): CardDefId[] => Array.from({ length: n }, () => def);
const SEVEN = ['bramble', 'cinder', 'tidewhisk', 'dunemist', 'pebble', 'frostfern', 'lumen'] as CardDefId[];

/** Applies an intent against the current prompt id. */
const act = (s: GameState, player: string, intent: Intent): ApplyResult =>
  apply(s, player, { ...intent, promptId: s.prompt?.id ?? -1 } as Action);

function ok(r: ApplyResult): { state: GameState; events: GameEvent[] } {
  if (!r.ok) throw new Error(`rejected: ${r.error}`);
  return r;
}

function allCards(s: GameState) {
  return [...s.deck, ...s.discard, ...s.cradle, ...s.players.flatMap((p) => [...p.hand, ...p.stable])];
}

describe('turn flow', () => {
  it('turn starts with a draw and an action prompt', () => {
    const { state, events } = createGame(mk(3), 11);
    const active = state.turn.player;
    expect(hand(state, active)).toHaveLength(6);
    for (const p of state.players) if (p.id !== active) expect(p.hand).toHaveLength(5);
    expect(state.deck).toHaveLength(65 - 15 - 1);
    expect(state.prompt).toEqual({ id: 1, kind: 'action', player: active, canDraw: true, canEnd: false });
    expect(state.steps).toEqual([]);
    expect(events).toEqual([
      { seq: 1, type: 'gameStarted', players: ['p0', 'p1', 'p2'], first: active },
      { seq: 2, type: 'turnStarted', player: active, turn: 1 },
      { seq: 3, type: 'drew', player: active, count: 1, cards: [hand(state, active)[5]] },
    ]);
    expect(state.eventSeq).toBe(3);
    expect(state.nextPromptId).toBe(2);
  });

  it('draw instead ends the action and passes the turn', () => {
    const { state } = createGame(mk(3), 11);
    const active = state.turn.player;
    const next = state.players[(state.players.findIndex((p) => p.id === active) + 1) % 3].id;
    const top = state.deck[0];

    const r = ok(act(state, active, { type: 'draw' }));
    expect(hand(r.state, active)).toHaveLength(7);
    expect(hand(r.state, active).at(-1)).toEqual(top);
    expect(types(r.events)).toEqual(['drew', 'turnEnded', 'turnStarted', 'drew']);
    expect(r.events.slice(0, 3)).toEqual([
      { seq: 4, type: 'drew', player: active, count: 1, cards: [top] },
      { seq: 5, type: 'turnEnded', player: active },
      { seq: 6, type: 'turnStarted', player: next, turn: 2 },
    ]);
    expect(r.events[3]).toMatchObject({ seq: 7, player: next, count: 1 });
    expect(hand(r.state, next)).toHaveLength(6);
    expect(r.state.turn).toEqual({ player: next, number: 2, playsLeft: 1, played: 0 });
    expect(r.state.prompt).toEqual({ id: 2, kind: 'action', player: next, canDraw: true, canEnd: false });
  });

  it('turns pass in seat order and wrap around', () => {
    let s = scenario({ players: 3, active: 2, deck: repeat('pebble', 10) });
    expect(s.prompt).toMatchObject({ kind: 'action', player: 'p2' });
    s = ok(act(s, 'p2', { type: 'draw' })).state;
    expect(s.turn.player).toBe('p0');
    s = ok(act(s, 'p0', { type: 'draw' })).state;
    expect(s.turn.player).toBe('p1');
    expect(s.turn.number).toBe(3);
  });

  it('end of turn asks to discard down to 7', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['bramble', 'cinder', 'starfall', 'tidewhisk', 'wishing-well', 'pebble', 'dunemist', 'frostfern'] },
      deck: ['lumen', 'rascal', 'moonsong'],
    });
    expect(handLimit(s, s.players[0])).toBe(7);

    const r1 = ok(act(s, 'p0', { type: 'draw' }));
    expect(hand(r1.state, 'p0')).toHaveLength(9);
    expect(types(r1.events)).toEqual(['drew']);
    expect(r1.state.prompt).toEqual({ id: 2, kind: 'discard', player: 'p0', count: 2 });

    const [a, b] = [hand(r1.state, 'p0')[2], hand(r1.state, 'p0')[8]];
    const r2 = ok(act(r1.state, 'p0', { type: 'discard', cards: [a.uid, b.uid] }));
    expect(hand(r2.state, 'p0')).toHaveLength(7);
    expect(hand(r2.state, 'p0')).not.toContainEqual(a);
    expect(hand(r2.state, 'p0')).not.toContainEqual(b);
    expect(r2.state.discard).toEqual([a, b]);
    expect(types(r2.events)).toEqual(['discarded', 'discarded', 'turnEnded', 'turnStarted', 'drew']);
    expect(r2.events.slice(0, 2)).toEqual([
      { seq: 2, type: 'discarded', player: 'p0', card: a, random: false },
      { seq: 3, type: 'discarded', player: 'p0', card: b, random: false },
    ]);
    expect(r2.state.prompt).toMatchObject({ id: 3, kind: 'action', player: 'p1' });
  });

  it('a hand at the limit needs no discard', () => {
    const s = scenario({ players: 2, hands: { 0: repeat('bramble', 6) }, deck: ['cinder', 'pebble'] });
    const r = ok(act(s, 'p0', { type: 'draw' }));
    expect(hand(r.state, 'p0')).toHaveLength(7);
    expect(types(r.events)).toEqual(['drew', 'turnEnded', 'turnStarted', 'drew']);
  });

  it('discard must name exactly the excess, distinct cards from your own hand', () => {
    const s = scenario({
      players: 2,
      hands: { 0: repeat('bramble', 8), 1: ['cinder'] },
      deck: ['pebble', 'tidewhisk'],
    });
    const at = ok(act(s, 'p0', { type: 'draw' })).state;
    expect(at.prompt).toMatchObject({ kind: 'discard', count: 2 });
    const before = structuredClone(at);
    const [x, y, z] = hand(at, 'p0').map((c) => c.uid);
    const bad: [string, string[]][] = [
      ['p0', [x]],
      ['p0', [x, y, z]],
      ['p0', [x, x]],
      ['p0', [x, hand(at, 'p1')[0].uid]],
      ['p0', [x, at.deck[0].uid]],
      ['p1', [hand(at, 'p1')[0].uid, x]],
    ];
    for (const [player, cards] of bad) {
      const r = act(at, player, { type: 'discard', cards });
      expect(r.ok, `${player} ${cards}`).toBe(false);
    }
    expect(at).toEqual(before);
  });

  it('wrong player, wrong prompt id or illegal action is rejected without changing state', () => {
    const { state } = createGame(mk(3), 5);
    const before = structuredClone(state);
    const active = state.turn.player;
    const other = state.players.find((p) => p.id !== active)!.id;
    const id = state.prompt!.id;
    const uid = hand(state, active)[0].uid;
    const notYours = hand(state, other)[0].uid;
    const rejected: [string, Action][] = [
      [other, { promptId: id, type: 'draw' }],
      ['stranger', { promptId: id, type: 'draw' }],
      [active, { promptId: id + 1, type: 'draw' }],
      [active, { promptId: id - 1, type: 'draw' }],
      [active, { promptId: id, type: 'end' }],
      [active, { promptId: id, type: 'discard', cards: [] }],
      [active, { promptId: id, type: 'play', card: notYours }],
      [active, { promptId: id, type: 'respond', card: uid }],
      [active, { promptId: id, type: 'pass' }],
      [active, { promptId: id, type: 'choose', choice: null }],
      [active, { promptId: id, type: 'cheat' } as unknown as Action],
    ];
    for (const [player, action] of rejected) {
      const r = apply(state, player, action);
      expect(r.ok, `${player} ${JSON.stringify(action)}`).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/\w/);
    }
    expect(state).toEqual(before);

    // An accepted action leaves its input alone too, and cannot be applied twice.
    const r = ok(apply(state, active, { promptId: id, type: 'draw' }));
    expect(state).toEqual(before);
    expect(apply(r.state, active, { promptId: id, type: 'draw' }).ok).toBe(false);
  });

  it('malformed actions are rejected, not thrown', () => {
    const s = scenario({ players: 2 });
    const before = structuredClone(s);
    const id = s.prompt!.id;
    const junk: unknown[] = [
      null,
      undefined,
      42,
      'draw',
      [],
      {},
      { type: 'draw' },
      { promptId: id },
      { type: 7, promptId: id },
      { type: 'draw', promptId: String(id) },
    ];
    for (const action of junk) {
      const r = apply(s, 'p0', action as Action);
      expect(r.ok, JSON.stringify(action)).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/\w/);
    }
    expect(s).toEqual(before);
  });

  it('a scenario without a deck gets plain unicorns numbered after every other card', () => {
    const s = scenario({ players: 2, hands: { 0: ['starfall'] }, discard: ['wishing-well'] });
    // Stables c1-c2, hand c3, discard c4, cradle c5-c8, then the filler deck.
    expect(hand(s, 'p0')[0].uid).toBe('c3');
    expect(s.discard[0].uid).toBe('c4');
    expect(s.cradle.map((c) => c.uid)).toEqual(['c5', 'c6', 'c7', 'c8']);
    expect(s.deck.map((c) => c.uid)).toEqual(Array.from({ length: 20 }, (_, i) => `c${i + 9}`));
    expect(s.deck.every((c) => CARDS[c.def].kind === 'unicorn')).toBe(true);
    expect(scenario({ players: 2, deck: [] }).deck).toEqual([]);

    const later = scenario({ players: 2, played: 1, playsLeft: 1 });
    expect(later.turn).toMatchObject({ played: 1, playsLeft: 1 });
    expect(later.prompt).toMatchObject({ kind: 'action', canDraw: false, canEnd: true });
  });

  it('after a play the player may end the turn but no longer draw instead', () => {
    const s = scenario({ players: 2, hands: { 0: ['bramble'] }, deck: ['cinder', 'pebble'] });
    // Stand-in for a resolved play with a second play still available.
    s.turn = { ...s.turn, played: 1, playsLeft: 1 };
    s.prompt = null;
    s.steps = [{ t: 'afterPlay' }];
    run(s, []);
    expect(s.prompt).toEqual({ id: 2, kind: 'action', player: 'p0', canDraw: false, canEnd: true });
    expect(act(s, 'p0', { type: 'draw' }).ok).toBe(false);

    const r = ok(act(s, 'p0', { type: 'end' }));
    expect(hand(r.state, 'p0')).toHaveLength(1);
    expect(types(r.events)).toEqual(['turnEnded', 'turnStarted', 'drew']);
    expect(r.state.turn).toEqual({ player: 'p1', number: 2, playsLeft: 1, played: 0 });
  });

  it('with no plays left the turn ends after the play', () => {
    const s = scenario({ players: 2, deck: ['cinder'] });
    s.turn = { ...s.turn, played: 1, playsLeft: 0 };
    s.prompt = null;
    s.steps = [{ t: 'afterPlay' }];
    const events: GameEvent[] = [];
    run(s, events);
    expect(types(events)).toEqual(['turnEnded', 'turnStarted', 'drew']);
    expect(s.prompt).toMatchObject({ kind: 'action', player: 'p1', canDraw: true, canEnd: false });
  });

  it('empty deck reshuffles the discard', () => {
    const s = scenario({ players: 2, deck: [], discard: ['bramble', 'cinder', 'pebble'] });
    const pile = s.discard.map((c) => c.uid);
    const r = ok(act(s, 'p0', { type: 'draw' }));
    expect(types(r.events).slice(0, 3)).toEqual(['deckReshuffled', 'drew', 'turnEnded']);
    const drawn = hand(r.state, 'p0');
    expect(drawn).toHaveLength(1);
    expect(r.events[1]).toMatchObject({ type: 'drew', player: 'p0', count: 1, cards: drawn });
    expect(pile).toContain(drawn[0].uid);
    expect(r.state.discard).toEqual([]);
    // p1 drew the second card at the start of their turn.
    expect(r.state.deck).toHaveLength(1);
    const after = [...drawn, ...hand(r.state, 'p1'), ...r.state.deck].map((c) => c.uid);
    expect(after.sort()).toEqual([...pile].sort());
    expect(r.state.rng).not.toEqual(s.rng);
  });

  it('the reshuffled order comes from the game rng', () => {
    const order = (rng: number) => {
      const s = scenario({ players: 2, deck: [], discard: SEVEN });
      s.rng = makeRng(rng).state();
      return ok(act(s, 'p0', { type: 'draw' })).state.deck.map((c) => c.def);
    };
    expect(order(1)).toEqual(order(1));
    expect(order(1)).not.toEqual(order(2));
  });

  it('a draw of several cards reshuffles between them', () => {
    const s = scenario({ players: 2, deck: ['lumen'], discard: ['bramble', 'cinder'] });
    s.prompt = null;
    s.steps = [{ t: 'draw', player: 'p1', n: 2 }];
    const events: GameEvent[] = [];
    run(s, events);
    const p1 = hand(s, 'p1');
    expect(p1.map((c) => c.def)[0]).toBe('lumen');
    expect(events).toEqual([
      { seq: 1, type: 'drew', player: 'p1', count: 1, cards: [p1[0]] },
      { seq: 2, type: 'deckReshuffled' },
      { seq: 3, type: 'drew', player: 'p1', count: 1, cards: [p1[1]] },
    ]);
    expect(s.deck).toHaveLength(1);
    expect(s.discard).toEqual([]);
  });

  it('deck and discard both empty ends the game, most unicorns wins, ties share', () => {
    const s = scenario({
      players: 3,
      stables: { 0: ['foal-1', 'bramble'], 1: ['foal-2', 'golden-horseshoe', 'cinder'], 2: ['foal-3', 'bog-chains'] },
      deck: [],
    });
    const r = ok(act(s, 'p0', { type: 'draw' }));
    expect(r.events).toEqual([{ seq: 1, type: 'gameOver', winners: ['p0', 'p1'], reason: 'deck-empty' }]);
    expect(r.state.winners).toEqual(['p0', 'p1']);
    expect(r.state.prompt).toBeNull();
    expect(r.state.steps).toEqual([]);
    expect(act(r.state, 'p1', { type: 'draw' }).ok).toBe(false);
    expect(apply(r.state, 'p0', { promptId: 1, type: 'draw' }).ok).toBe(false);

    const lone = scenario({ players: 2, stables: { 1: ['foal-2', 'pebble'] }, deck: [] });
    expect(ok(act(lone, 'p0', { type: 'draw' })).state.winners).toEqual(['p1']);
  });

  it('a player at the win target wins at the start of the next turn, before the draw', () => {
    const s = scenario({ players: 2, stables: { 1: SEVEN }, deck: ['cinder', 'pebble'] });
    const r = ok(act(s, 'p0', { type: 'draw' }));
    expect(r.events.slice(1)).toEqual([
      { seq: 2, type: 'turnEnded', player: 'p0' },
      { seq: 3, type: 'turnStarted', player: 'p1', turn: 2 },
      { seq: 4, type: 'gameOver', winners: ['p1'], reason: 'unicorns' },
    ]);
    expect(hand(r.state, 'p1')).toEqual([]);
    expect(r.state.prompt).toBeNull();
    expect(r.state.steps).toEqual([]);
    expect(r.state.winners).toEqual(['p1']);
    for (const p of ['p0', 'p1']) expect(act(r.state, p, { type: 'draw' }).ok).toBe(false);
  });

  it('every player at their win target shares the win; 4–5 players need six, six players need five', () => {
    const both = scenario({ players: 3, stables: { 0: SEVEN, 2: SEVEN }, active: 1, at: 'startTurn', deck: ['cinder'] });
    expect(both.winners).toEqual(['p0', 'p2']);

    const six = SEVEN.slice(0, 6);
    const five = SEVEN.slice(0, 5);
    const startWith = (players: number, stable: typeof six) =>
      scenario({ players, stables: { 2: stable }, active: 2, at: 'startTurn', deck: ['cinder'] });
    expect(startWith(3, six).winners).toBeNull();
    expect(startWith(4, six).winners).toEqual(['p2']);
    expect(startWith(5, six).winners).toEqual(['p2']);
    expect(startWith(6, five).winners).toEqual(['p2']);
    for (const players of [4, 5]) {
      const short = startWith(players, five);
      expect(short.winners).toBeNull();
      expect(short.prompt).toMatchObject({ kind: 'action', player: 'p2', canDraw: true });
      expect(hand(short, 'p2')).toHaveLength(1);
    }
  });

  it('apply is deterministic', () => {
    const playOut = (seed: number) => {
      const game = createGame(mk(4), seed);
      let state = game.state;
      const log = [...game.events];
      for (let i = 0; i < 120; i++) {
        const p = state.prompt!;
        let action: Action;
        if (p.kind === 'action') action = { promptId: p.id, type: 'draw' };
        else if (p.kind === 'discard') {
          const cards = hand(state, p.player).slice(0, p.count).map((c) => c.uid);
          action = { promptId: p.id, type: 'discard', cards };
        } else throw new Error(`unexpected prompt ${p.kind}`);
        const r = ok(apply(state, p.player, action));
        state = r.state;
        log.push(...r.events);
      }
      return { state, log };
    };
    const a = playOut(21);
    expect(playOut(21)).toEqual(a);
    expect(playOut(22).state).not.toEqual(a.state);

    expect(a.log.some((e) => e.type === 'deckReshuffled')).toBe(true);
    expect(a.log.map((e) => e.seq)).toEqual(a.log.map((_, i) => i + 1));
    const cards = allCards(a.state);
    expect(cards).toHaveLength(71);
    expect(new Set(cards.map((c) => c.uid)).size).toBe(71);
  });
});
