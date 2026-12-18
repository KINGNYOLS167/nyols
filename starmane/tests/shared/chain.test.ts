import { describe, expect, it } from 'vitest';
import type { CardDefId } from '../../src/shared/cards';
import { resolveCancels } from '../../src/shared/chain';
import { apply, type Action, type ApplyResult } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import type { CardRef, ChainItem, GameState } from '../../src/shared/types';
import { scenario } from './helpers';

type Intent = Action extends infer A ? (A extends unknown ? Omit<A, 'promptId'> : never) : never;

const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const hand = (s: GameState, id: string) => player(s, id).hand;
const stable = (s: GameState, id: string) => player(s, id).stable;
const types = (events: GameEvent[]) => events.map((e) => e.type);
/** The first card with this def in the player's hand. */
const held = (s: GameState, id: string, def: CardDefId): CardRef => hand(s, id).find((c) => c.def === def)!;
const resolved = (events: GameEvent[]) => events.find((e) => e.type === 'chainResolved');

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

const play = (card: CardRef, target?: { player?: string; card?: string }): Intent =>
  target ? { type: 'play', card: card.uid, target } : { type: 'play', card: card.uid };
const respond = (card: CardRef): Intent => ({ type: 'respond', card: card.uid });
const pass: Intent = { type: 'pass' };

describe('resolveCancels', () => {
  it('works from the top of the chain down', () => {
    let n = 0;
    const chain = (...defs: CardDefId[]): ChainItem[] =>
      defs.map((def, i) => ({ card: { uid: `u${++n}`, def }, player: `p${i % 2}` }));
    const uids = (c: ChainItem[], ...at: number[]) => new Set(at.map((i) => c[i].card.uid));

    const lone = chain('bramble');
    expect(resolveCancels(lone)).toEqual(new Set());
    const one = chain('bramble', 'hold-your-horses');
    expect(resolveCancels(one)).toEqual(uids(one, 0, 1));
    const two = chain('starfall', 'hold-your-horses', 'hold-your-horses');
    expect(resolveCancels(two)).toEqual(uids(two, 1, 2));
    const three = chain('bramble', 'hold-your-horses', 'hold-your-horses', 'hold-your-horses');
    expect(resolveCancels(three)).toEqual(uids(three, 0, 1, 2, 3));
    const finalWord = chain('bramble', 'final-word');
    expect(resolveCancels(finalWord)).toEqual(uids(finalWord, 0, 1));
    const overruled = chain('bramble', 'hold-your-horses', 'final-word');
    expect(resolveCancels(overruled)).toEqual(uids(overruled, 1, 2));
  });
});

describe('playing a card and the response chain', () => {
  it('playing a card opens a 7 s window for every other player not under bog-chains', () => {
    const s = scenario({ players: 4, hands: { 0: ['bramble'] }, stables: { 2: ['foal-3', 'bog-chains'] } });
    const bramble = held(s, 'p0', 'bramble');
    const r = ok(act(s, 'p0', play(bramble)));
    expect(hand(r.state, 'p0')).toEqual([]);
    expect(r.state.chain).toEqual([{ card: bramble, player: 'p0' }]);
    expect(r.state.turn).toMatchObject({ player: 'p0', played: 1, playsLeft: 0 });
    expect(r.state.stats.p0.cardsPlayed).toBe(1);
    expect(r.state.prompt).toEqual({ id: 2, kind: 'respond', eligible: ['p1', 'p3'], passed: [] });
    expect(r.events).toEqual([
      { seq: 1, type: 'cardPlayed', player: 'p0', card: bramble },
      { seq: 2, type: 'windowOpened', eligible: ['p1', 'p3'] },
    ]);
  });

  it('nobody eligible skips the window', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['golden-horseshoe'], 1: ['hold-your-horses'] },
      stables: { 1: ['foal-2', 'bog-chains'] },
    });
    const blessing = held(s, 'p0', 'golden-horseshoe');
    const r = ok(act(s, 'p0', play(blessing)));
    expect(types(r.events)).toEqual(['cardPlayed', 'chainResolved', 'enteredStable', 'turnEnded', 'turnStarted', 'drew']);
    expect(r.events.slice(0, 3)).toEqual([
      { seq: 1, type: 'cardPlayed', player: 'p0', card: blessing },
      { seq: 2, type: 'chainResolved', original: blessing.uid, cancelled: [] },
      { seq: 3, type: 'enteredStable', player: 'p0', card: blessing, how: 'played' },
    ]);
    expect(stable(r.state, 'p0').at(-1)).toEqual(blessing);
    expect(r.state.stats.p0).toMatchObject({ cardsPlayed: 1, unicornsSummoned: 0 });
    expect(r.state.chain).toBeNull();
    expect(r.state.prompt).toMatchObject({ id: 2, kind: 'action', player: 'p1' });
  });

  it('play checks the card and its target', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['starfall', 'bramble', 'hold-your-horses', 'lost-horseshoe'], 1: ['cinder'] },
      stables: { 0: ['foal-1', 'pebble'] },
    });
    const before = structuredClone(s);
    const [starfall, bramble, hyh, curse] = hand(s, 'p0');
    const foal2 = stable(s, 'p1')[0];
    const pebble = stable(s, 'p0')[1];
    const rejected: Intent[] = [
      play(held(s, 'p1', 'cinder')),
      { type: 'play', card: 'nope' },
      { type: 'play', card: 42 as unknown as string },
      play(hyh),
      play(starfall),
      play(starfall, { card: pebble.uid }),
      play(starfall, { player: 'p1' }),
      play(starfall, { card: foal2.uid, player: 'p1' }),
      { type: 'play', card: starfall.uid, target: foal2.uid as never },
      play(bramble, { player: 'p1' }),
      { type: 'play', card: bramble.uid, target: null as never },
      play(curse),
      play(curse, { player: 'p0' }),
      play(curse, { player: 'stranger' }),
    ];
    for (const intent of rejected) {
      const r = act(s, 'p0', intent);
      expect(r.ok, JSON.stringify(intent)).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/\w/);
    }
    expect(act(s, 'p1', play(held(s, 'p1', 'cinder'))).ok).toBe(false);
    expect(s).toEqual(before);

    const r = ok(act(s, 'p0', play(starfall, { card: foal2.uid })));
    expect(r.state.chain).toEqual([{ card: starfall, player: 'p0', target: { card: foal2.uid } }]);
    expect(r.events[0]).toEqual({ seq: 1, type: 'cardPlayed', player: 'p0', card: starfall, target: { card: foal2.uid } });
  });

  it('one hold-your-horses cancels the card', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble'], 1: ['hold-your-horses'] } });
    const bramble = held(s, 'p0', 'bramble');
    const hyh = held(s, 'p1', 'hold-your-horses');
    const { state, events } = moves(s, ['p0', play(bramble)], ['p1', respond(hyh)], ['p0', pass], ['p2', pass]);
    expect(types(events)).toEqual([
      'cardPlayed',
      'windowOpened',
      'responded',
      'windowOpened',
      'passed',
      'passed',
      'chainResolved',
      'turnEnded',
      'turnStarted',
      'drew',
    ]);
    expect(resolved(events)).toMatchObject({ original: bramble.uid, cancelled: [bramble.uid, hyh.uid] });
    expect(stable(state, 'p0').map((c) => c.def)).toEqual(['foal-1']);
    expect(state.discard).toEqual([bramble, hyh]);
    expect(state.chain).toBeNull();
    expect(state.stats.p0).toMatchObject({ cardsPlayed: 1, unicornsSummoned: 0, cancels: 0 });
    expect(state.stats.p1.cancels).toBe(1);
    // The cancelled card used the only play: the turn passed.
    expect(state.prompt).toMatchObject({ kind: 'action', player: 'p1' });
  });

  it('two cancels let it resolve', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble', 'hold-your-horses'], 1: ['hold-your-horses'] } });
    const bramble = held(s, 'p0', 'bramble');
    const mine = held(s, 'p0', 'hold-your-horses');
    const theirs = held(s, 'p1', 'hold-your-horses');
    const { state, events } = moves(
      s,
      ['p0', play(bramble)],
      ['p1', respond(theirs)],
      ['p0', respond(mine)],
      ['p1', pass],
      ['p2', pass],
    );
    expect(resolved(events)).toMatchObject({ original: bramble.uid, cancelled: [theirs.uid, mine.uid] });
    expect(events).toContainEqual({ seq: expect.any(Number), type: 'enteredStable', player: 'p0', card: bramble, how: 'played' });
    expect(stable(state, 'p0').at(-1)).toEqual(bramble);
    expect(state.discard).toEqual([theirs, mine]);
    expect(state.stats.p0).toMatchObject({ cardsPlayed: 1, unicornsSummoned: 1, cancels: 1 });
    expect(state.stats.p1.cancels).toBe(0);
  });

  it('three cancels cancel it', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['bramble'], 1: ['hold-your-horses', 'hold-your-horses'], 2: ['hold-your-horses'] },
    });
    const bramble = held(s, 'p0', 'bramble');
    const [a, c] = hand(s, 'p1');
    const b = held(s, 'p2', 'hold-your-horses');
    const { state, events } = moves(
      s,
      ['p0', play(bramble)],
      ['p1', respond(a)],
      ['p2', respond(b)],
      ['p1', respond(c)],
      ['p0', pass],
      ['p2', pass],
    );
    expect(resolved(events)).toMatchObject({ original: bramble.uid, cancelled: [bramble.uid, a.uid, b.uid, c.uid] });
    expect(stable(state, 'p0').map((x) => x.def)).toEqual(['foal-1']);
    expect(state.discard).toEqual([bramble, a, b, c]);
    expect(state.stats.p0.unicornsSummoned).toBe(0);
    expect(state.stats.p1.cancels).toBe(2);
    expect(state.stats.p2.cancels).toBe(0);
  });

  it('after a response the window reopens for everyone except the responder, including the original player', () => {
    const s = scenario({
      players: 4,
      hands: { 0: ['bramble'], 2: ['hold-your-horses'], 3: ['hold-your-horses'] },
      stables: { 3: ['foal-4', 'bog-chains'] },
    });
    const bramble = held(s, 'p0', 'bramble');
    const hyh = held(s, 'p2', 'hold-your-horses');

    let r = ok(act(s, 'p0', play(bramble)));
    expect(r.state.prompt).toEqual({ id: 2, kind: 'respond', eligible: ['p1', 'p2'], passed: [] });
    r = ok(act(r.state, 'p1', pass));
    expect(r.events).toEqual([{ seq: 3, type: 'passed', player: 'p1' }]);
    expect(r.state.prompt).toEqual({ id: 2, kind: 'respond', eligible: ['p1', 'p2'], passed: ['p1'] });

    r = ok(act(r.state, 'p2', respond(hyh)));
    expect(r.events).toEqual([
      { seq: 4, type: 'responded', player: 'p2', card: hyh },
      { seq: 5, type: 'windowOpened', eligible: ['p0', 'p1'] },
    ]);
    expect(r.state.prompt).toEqual({ id: 3, kind: 'respond', eligible: ['p0', 'p1'], passed: [] });
    expect(r.state.chain).toEqual([
      { card: bramble, player: 'p0' },
      { card: hyh, player: 'p2' },
    ]);
    expect(hand(r.state, 'p2')).toEqual([]);

    // p1 passed in the earlier window and may answer this one; the responder may not.
    expect(ok(act(r.state, 'p1', pass)).state.prompt).toMatchObject({ id: 3, passed: ['p1'] });
    expect(act(r.state, 'p2', pass).ok).toBe(false);
    expect(act(r.state, 'p3', pass).ok).toBe(false);
  });

  it('final-word closes the window and cannot be answered', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble'], 1: ['final-word'], 2: ['hold-your-horses'] } });
    const bramble = held(s, 'p0', 'bramble');
    const fw = held(s, 'p1', 'final-word');
    const hyh = held(s, 'p2', 'hold-your-horses');
    const opened = ok(act(s, 'p0', play(bramble))).state;
    const windowId = opened.prompt!.id;

    const r = ok(act(opened, 'p1', respond(fw)));
    expect(types(r.events)).toEqual(['responded', 'chainResolved', 'turnEnded', 'turnStarted', 'drew']);
    expect(r.events[1]).toEqual({ seq: 4, type: 'chainResolved', original: bramble.uid, cancelled: [bramble.uid, fw.uid] });
    expect(r.state.discard).toEqual([bramble, fw]);
    expect(r.state.stats.p1.cancels).toBe(1);
    expect(apply(r.state, 'p2', { promptId: windowId, type: 'respond', card: hyh.uid }).ok).toBe(false);
    expect(act(r.state, 'p2', respond(hyh)).ok).toBe(false);
    expect(hand(r.state, 'p2')).toEqual([hyh]);

    // On top of a Hold Your Horses it cancels the cancel, so the original resolves.
    const t = scenario({ players: 3, hands: { 0: ['bramble', 'final-word'], 1: ['hold-your-horses'] } });
    const b2 = held(t, 'p0', 'bramble');
    const mine = held(t, 'p0', 'final-word');
    const theirs = held(t, 'p1', 'hold-your-horses');
    const last = moves(t, ['p0', play(b2)], ['p1', respond(theirs)], ['p0', respond(mine)]);
    expect(types(last.events).slice(2, 4)).toEqual(['responded', 'windowOpened']);
    expect(types(last.events).slice(4, 7)).toEqual(['responded', 'chainResolved', 'enteredStable']);
    expect(resolved(last.events)).toMatchObject({ original: b2.uid, cancelled: [theirs.uid, mine.uid] });
    expect(stable(last.state, 'p0').at(-1)).toEqual(b2);
    expect(last.state.discard).toEqual([theirs, mine]);
    expect(last.state.stats.p0.cancels).toBe(1);
    expect(last.state.stats.p1.cancels).toBe(0);
  });

  it('all eligible passing closes the window', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble'], 1: ['hold-your-horses'] } });
    const bramble = held(s, 'p0', 'bramble');
    const foal = stable(s, 'p0')[0];
    let r = ok(act(s, 'p0', play(bramble)));
    r = ok(act(r.state, 'p1', pass));
    expect(r.state.prompt).toEqual({ id: 2, kind: 'respond', eligible: ['p1', 'p2'], passed: ['p1'] });
    // Having passed, p1 cannot act again in this window.
    expect(act(r.state, 'p1', pass).ok).toBe(false);
    expect(act(r.state, 'p1', respond(held(s, 'p1', 'hold-your-horses'))).ok).toBe(false);

    r = ok(act(r.state, 'p2', pass));
    expect(types(r.events)).toEqual(['passed', 'chainResolved', 'enteredStable', 'turnEnded', 'turnStarted', 'drew']);
    expect(r.events.slice(0, 3)).toEqual([
      { seq: 4, type: 'passed', player: 'p2' },
      { seq: 5, type: 'chainResolved', original: bramble.uid, cancelled: [] },
      { seq: 6, type: 'enteredStable', player: 'p0', card: bramble, how: 'played' },
    ]);
    expect(stable(r.state, 'p0')).toEqual([foal, bramble]);
    expect(r.state.chain).toBeNull();
    expect(r.state.discard).toEqual([]);
    expect(r.state.stats.p0).toMatchObject({ cardsPlayed: 1, unicornsSummoned: 1 });
    expect(r.state.prompt).toMatchObject({ id: 3, kind: 'action', player: 'p1' });
  });

  it('a pass from a non-eligible player is rejected', () => {
    const s = scenario({
      players: 4,
      hands: { 0: ['bramble', 'hold-your-horses'], 3: ['hold-your-horses'] },
      stables: { 3: ['foal-4', 'bog-chains'] },
    });
    const at = ok(act(s, 'p0', play(held(s, 'p0', 'bramble')))).state;
    const before = structuredClone(at);
    for (const p of ['p0', 'p3', 'stranger']) expect(act(at, p, pass).ok, p).toBe(false);
    expect(act(at, 'p0', respond(held(at, 'p0', 'hold-your-horses'))).ok).toBe(false);
    expect(act(at, 'p3', respond(held(at, 'p3', 'hold-your-horses'))).ok).toBe(false);
    expect(at).toEqual(before);
  });

  it('respond needs a cancel card from your own hand', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble'], 1: ['cinder', 'hold-your-horses'], 2: ['final-word'] } });
    const at = ok(act(s, 'p0', play(held(s, 'p0', 'bramble')))).state;
    const before = structuredClone(at);
    const rejected: Intent[] = [
      respond(held(at, 'p1', 'cinder')),
      respond(held(at, 'p2', 'final-word')),
      { type: 'respond', card: 'nope' },
      { type: 'respond', card: 7 as unknown as string },
      { type: 'play', card: held(at, 'p1', 'hold-your-horses').uid },
    ];
    for (const intent of rejected) expect(act(at, 'p1', intent).ok, JSON.stringify(intent)).toBe(false);
    expect(at).toEqual(before);
    expect(act(at, 'p1', respond(held(at, 'p1', 'hold-your-horses'))).ok).toBe(true);
  });

  it('stale promptId is rejected', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble'], 1: ['hold-your-horses'], 2: ['hold-your-horses'] } });
    const mine = held(s, 'p1', 'hold-your-horses');
    const theirs = held(s, 'p2', 'hold-your-horses');
    const at = ok(act(s, 'p0', play(held(s, 'p0', 'bramble')))).state;
    const id = at.prompt!.id;

    const first = ok(apply(at, 'p1', { promptId: id, type: 'respond', card: mine.uid }));
    expect(first.state.prompt!.id).toBe(id + 1);
    // p2 answered the same window at the same moment, and p1 clicked twice: both too late.
    expect(apply(first.state, 'p2', { promptId: id, type: 'respond', card: theirs.uid }).ok).toBe(false);
    expect(apply(first.state, 'p2', { promptId: id, type: 'pass' }).ok).toBe(false);
    expect(apply(first.state, 'p1', { promptId: id, type: 'respond', card: mine.uid }).ok).toBe(false);
    // Against the reopened window p2 can still answer.
    expect(apply(first.state, 'p2', { promptId: id + 1, type: 'respond', card: theirs.uid }).ok).toBe(true);
  });

  it('a curse lands in the target\'s Stable', () => {
    const s = scenario({ players: 3, hands: { 0: ['lost-horseshoe'] } });
    const curse = held(s, 'p0', 'lost-horseshoe');
    const { state, events } = moves(s, ['p0', play(curse, { player: 'p2' })], ['p1', pass], ['p2', pass]);
    expect(events[0]).toEqual({ seq: 1, type: 'cardPlayed', player: 'p0', card: curse, target: { player: 'p2' } });
    expect(events).toContainEqual({ seq: expect.any(Number), type: 'enteredStable', player: 'p2', card: curse, how: 'played' });
    expect(stable(state, 'p2').map((c) => c.def)).toEqual(['foal-3', 'lost-horseshoe']);
    expect(stable(state, 'p0').map((c) => c.def)).toEqual(['foal-1']);
    expect(state.stats.p0).toMatchObject({ cardsPlayed: 1, unicornsSummoned: 0 });
    expect(state.chain).toBeNull();
  });

  it('a spell goes to the discard when it resolves', () => {
    const s = scenario({ players: 2, hands: { 0: ['wishing-well'] } });
    const spell = held(s, 'p0', 'wishing-well');
    const { state, events } = moves(s, ['p0', play(spell)], ['p1', pass]);
    expect(resolved(events)).toMatchObject({ original: spell.uid, cancelled: [] });
    expect(events).toContainEqual({ seq: expect.any(Number), type: 'spellResolved', player: 'p0', card: spell });
    expect(state.discard).toContainEqual(spell);
    expect(state.players.some((p) => p.stable.some((c) => c.uid === spell.uid))).toBe(false);
    expect(state.chain).toBeNull();
  });

  it('with a play left the player gets another action after the card resolves', () => {
    const s = scenario({ players: 2, hands: { 0: ['bramble', 'cinder'] }, playsLeft: 2 });
    expect(s.prompt).toMatchObject({ kind: 'action', player: 'p0', canDraw: true, canEnd: false });
    const { state } = moves(s, ['p0', play(held(s, 'p0', 'bramble'))], ['p1', pass]);
    expect(state.turn).toMatchObject({ player: 'p0', played: 1, playsLeft: 1 });
    expect(state.prompt).toMatchObject({ kind: 'action', player: 'p0', canDraw: false, canEnd: true });
    expect(act(state, 'p0', play(held(state, 'p0', 'cinder'))).ok).toBe(true);
  });
});
