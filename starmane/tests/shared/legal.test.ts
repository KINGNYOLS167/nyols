import { describe, expect, it } from 'vitest';
import type { CardDefId } from '../../src/shared/cards';
import { apply, type Action, type ApplyResult } from '../../src/shared/engine';
import { legalActions, promptTimeLimitMs, timeoutActions } from '../../src/shared/legal';
import type { CardRef, GameState, Prompt } from '../../src/shared/types';
import { BOT_GAMES, playBotGame, scenario } from './helpers';

type Intent = Action extends infer A ? (A extends unknown ? Omit<A, 'promptId'> : never) : never;

const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
const hand = (s: GameState, id: string) => player(s, id).hand;
const stable = (s: GameState, id: string) => player(s, id).stable;
/** The first card with this def in the player's hand. */
const held = (s: GameState, id: string, def: CardDefId): CardRef => hand(s, id).find((c) => c.def === def)!;
const placed = (s: GameState, id: string, def: CardDefId): CardRef => stable(s, id).find((c) => c.def === def)!;

const act = (s: GameState, playerId: string, intent: Intent): ApplyResult =>
  apply(s, playerId, { ...intent, promptId: s.prompt?.id ?? -1 } as Action);

function ok(r: ApplyResult): GameState {
  if (!r.ok) throw new Error(`rejected: ${r.error}`);
  return r.state;
}

/** The actions with the current prompt id, for comparing whole lists. */
const at = (s: GameState, ...intents: Intent[]): Action[] =>
  intents.map((i) => ({ ...i, promptId: s.prompt!.id }) as Action);

describe('legalActions', () => {
  it('lists every play with every legal target, then draw; instants and dead plays are left out', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['bramble', 'starfall', 'hold-your-horses', 'cleansing-rain', 'bog-chains'] },
      stables: { 1: ['foal-2', 'cinder'], 2: ['foal-3', 'starlit-shield'] },
    });
    const card = (def: CardDefId) => held(s, 'p0', def).uid;
    expect(legalActions(s, 'p0')).toEqual(
      at(
        s,
        { type: 'play', card: card('bramble') },
        { type: 'play', card: card('starfall'), target: { card: placed(s, 'p1', 'foal-2').uid } },
        { type: 'play', card: card('starfall'), target: { card: placed(s, 'p1', 'cinder').uid } },
        { type: 'play', card: card('bog-chains'), target: { player: 'p1' } },
        { type: 'play', card: card('bog-chains'), target: { player: 'p2' } },
        { type: 'draw' },
      ),
    );
    // Every one of them is accepted.
    for (const a of legalActions(s, 'p0')) expect(apply(s, 'p0', a).ok).toBe(true);
  });

  it('offers end instead of draw for a second action', () => {
    const s = scenario({ players: 2, hands: { 0: ['pebble'] }, played: 1, playsLeft: 1 });
    expect(legalActions(s, 'p0')).toEqual(at(s, { type: 'play', card: held(s, 'p0', 'pebble').uid }, { type: 'end' }));
  });

  it('in a response window lists each cancel held and pass, until the player has passed', () => {
    const s0 = scenario({
      players: 3,
      hands: { 0: ['bramble'], 1: ['hold-your-horses', 'pebble', 'final-word'] },
    });
    const s = ok(act(s0, 'p0', { type: 'play', card: held(s0, 'p0', 'bramble').uid }));
    expect(legalActions(s, 'p1')).toEqual(
      at(
        s,
        { type: 'respond', card: held(s, 'p1', 'hold-your-horses').uid },
        { type: 'respond', card: held(s, 'p1', 'final-word').uid },
        { type: 'pass' },
      ),
    );
    expect(legalActions(s, 'p2')).toEqual(at(s, { type: 'pass' }));
    expect(legalActions(s, 'p0')).toEqual([]);
    const passed = ok(act(s, 'p1', { type: 'pass' }));
    expect(legalActions(passed, 'p1')).toEqual([]);
    expect(legalActions(passed, 'p2')).toEqual(at(passed, { type: 'pass' }));
  });

  it('at a choice lists each option, and null when the choice is optional', () => {
    const s0 = scenario({
      players: 2,
      hands: { 0: ['rascal'] },
      stables: { 0: ['foal-1', 'twin-gallop'], 1: ['foal-2', 'withering-ivy'] },
    });
    let s = ok(act(s0, 'p0', { type: 'play', card: held(s0, 'p0', 'rascal').uid }));
    s = ok(act(s, 'p1', { type: 'pass' }));
    expect(s.prompt).toMatchObject({ kind: 'choose', purpose: 'rascal', optional: true });
    expect(legalActions(s, 'p0')).toEqual(
      at(
        s,
        { type: 'choose', choice: { card: placed(s, 'p0', 'twin-gallop').uid } },
        { type: 'choose', choice: { card: placed(s, 'p1', 'withering-ivy').uid } },
        { type: 'choose', choice: null },
      ),
    );
    expect(legalActions(s, 'p1')).toEqual([]);
  });

  it('at a discard lists the combinations of cards in hand order, at most 50', () => {
    const small = ok(
      act(scenario({ players: 2, hands: { 0: Array<CardDefId>(8).fill('pebble') } }), 'p0', { type: 'draw' }),
    );
    expect(small.prompt).toMatchObject({ kind: 'discard', count: 2 });
    const uids = hand(small, 'p0').map((c) => c.uid);
    const pairs = legalActions(small, 'p0');
    expect(pairs).toHaveLength(36); // 9 choose 2
    expect(pairs.slice(0, 2)).toEqual(
      at(small, { type: 'discard', cards: [uids[0], uids[1]] }, { type: 'discard', cards: [uids[0], uids[2]] }),
    );
    expect(pairs.at(-1)).toEqual(at(small, { type: 'discard', cards: [uids[7], uids[8]] })[0]);

    const big = ok(
      act(scenario({ players: 2, hands: { 0: Array<CardDefId>(12).fill('pebble') } }), 'p0', { type: 'draw' }),
    );
    expect(big.prompt).toMatchObject({ kind: 'discard', count: 6 });
    const sixes = legalActions(big, 'p0');
    expect(sixes).toHaveLength(50); // of 13 choose 6 = 1716
    expect(new Set(sixes.map((a) => JSON.stringify(a))).size).toBe(50);
    for (const a of sixes) expect(apply(big, 'p0', a).ok).toBe(true);
  });

  it('is empty for a player the prompt is not for, and once the game is over', () => {
    const s = scenario({ players: 2, hands: { 0: ['pebble'], 1: ['cinder'] } });
    expect(legalActions(s, 'p1')).toEqual([]);
    const over = scenario({
      players: 2,
      hands: { 0: ['pebble'] },
      stables: { 0: ['foal-1', 'bramble', 'cinder', 'tidewhisk', 'dunemist', 'frostfern'] },
      deck: [],
    });
    const won = ok(act(ok(act(over, 'p0', { type: 'play', card: held(over, 'p0', 'pebble').uid })), 'p1', { type: 'pass' }));
    expect(won.winners).toEqual(['p0']);
    expect(legalActions(won, 'p0')).toEqual([]);
    expect(legalActions(won, 'p1')).toEqual([]);
  });
});

describe('legalActions over bot games', () => {
  it('every legal action is accepted', { timeout: 20_000 }, () => {
    const rejected: string[] = [];
    let checked = 0;
    for (const { seed, players } of BOT_GAMES.slice(0, 15)) {
      playBotGame({
        seed,
        players,
        onStep({ after }) {
          const prompt = after.prompt;
          if (!prompt) return;
          const waiting =
            prompt.kind === 'respond' ? prompt.eligible.filter((id) => !prompt.passed.includes(id)) : [prompt.player];
          for (const id of waiting)
            for (const a of legalActions(after, id)) {
              checked++;
              const r = apply(after, id, a);
              if (!r.ok) rejected.push(`seed ${seed}: ${id} ${JSON.stringify(a)}: ${r.error}`);
            }
        },
      });
    }
    expect(rejected.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(5000);
  });
});

describe('promptTimeLimitMs', () => {
  it('gives 75 s for a turn, 7 s for a response window, 30 s for choices and discards', () => {
    const prompts: Prompt[] = [
      { id: 1, kind: 'action', player: 'p0', canDraw: true, canEnd: false },
      { id: 2, kind: 'respond', eligible: ['p1'], passed: [] },
      { id: 3, kind: 'choose', player: 'p0', purpose: 'rascal', options: [], optional: true },
      { id: 4, kind: 'discard', player: 'p0', count: 1 },
    ];
    expect(prompts.map(promptTimeLimitMs)).toEqual([75000, 7000, 30000, 30000]);
  });
});

describe('timeoutActions', () => {
  it('draws for a player who has not played, else ends the turn', () => {
    const s = scenario({ players: 2, hands: { 0: ['pebble'] } });
    expect(timeoutActions(s)).toEqual([{ player: 'p0', action: { type: 'draw', promptId: s.prompt!.id } }]);
    const second = scenario({ players: 2, hands: { 0: ['pebble'] }, played: 1, playsLeft: 1 });
    expect(timeoutActions(second)).toEqual([{ player: 'p0', action: { type: 'end', promptId: second.prompt!.id } }]);
  });

  it('passes for every eligible player who has not passed', () => {
    const s0 = scenario({ players: 4, hands: { 0: ['bramble'] } });
    const s = ok(act(s0, 'p0', { type: 'play', card: held(s0, 'p0', 'bramble').uid }));
    const pass = { type: 'pass', promptId: s.prompt!.id };
    expect(timeoutActions(s)).toEqual([
      { player: 'p1', action: pass },
      { player: 'p2', action: pass },
      { player: 'p3', action: pass },
    ]);
    const passed = ok(act(s, 'p2', { type: 'pass' }));
    expect(timeoutActions(passed)).toEqual([
      { player: 'p1', action: pass },
      { player: 'p3', action: pass },
    ]);
  });

  it('declines an optional choice and picks an option of a required one, the same each time', () => {
    const s0 = scenario({
      players: 2,
      hands: { 0: ['rascal', 'moonsong'] },
      stables: { 1: ['foal-2', 'lost-horseshoe'] },
      discard: ['bramble', 'cinder', 'lumen'],
      playsLeft: 2,
    });
    const rascal = ok(act(ok(act(s0, 'p0', { type: 'play', card: held(s0, 'p0', 'rascal').uid })), 'p1', { type: 'pass' }));
    expect(rascal.prompt).toMatchObject({ kind: 'choose', purpose: 'rascal', optional: true });
    expect(timeoutActions(rascal)).toEqual([
      { player: 'p0', action: { type: 'choose', choice: null, promptId: rascal.prompt!.id } },
    ]);

    const s1 = ok(act(rascal, 'p0', { type: 'choose', choice: null }));
    const moonsong = ok(act(ok(act(s1, 'p0', { type: 'play', card: held(s1, 'p0', 'moonsong').uid })), 'p1', { type: 'pass' }));
    expect(moonsong.prompt).toMatchObject({ kind: 'choose', purpose: 'moonsong', optional: false });
    const before = JSON.stringify(moonsong);
    const [first] = timeoutActions(moonsong);
    expect(JSON.stringify(moonsong)).toBe(before);
    expect(timeoutActions(moonsong)).toEqual([first]);
    expect(first.player).toBe('p0');
    expect(legalActions(moonsong, 'p0')).toContainEqual(first.action);
  });

  it('discards the right number of different cards from hand, the same each time', () => {
    const s = ok(act(scenario({ players: 2, hands: { 0: Array<CardDefId>(10).fill('cinder') } }), 'p0', { type: 'draw' }));
    expect(s.prompt).toMatchObject({ kind: 'discard', count: 4 });
    const before = JSON.stringify(s);
    const [{ player, action }] = timeoutActions(s);
    expect(JSON.stringify(s)).toBe(before);
    expect(timeoutActions(s)).toEqual([{ player, action }]);
    expect(player).toBe('p0');
    const cards = (action as Extract<Action, { type: 'discard' }>).cards;
    expect(cards).toHaveLength(4);
    expect(new Set(cards).size).toBe(4);
    expect(apply(s, 'p0', action).ok).toBe(true);
  });

  it('mixes the prompt id into its random picks, so they do not repeat the engine\'s next random value', () => {
    const s = ok(act(scenario({ players: 2, hands: { 0: Array<CardDefId>(10).fill('cinder') } }), 'p0', { type: 'draw' }));
    expect(s.prompt).toMatchObject({ kind: 'discard', count: 4 });
    // The same state and rng under different prompt ids.
    const picks = new Set<string>();
    for (let id = 1; id <= 20; id++) {
      const t: GameState = { ...s, prompt: { ...s.prompt!, id } };
      const [{ action }] = timeoutActions(t);
      expect(timeoutActions(t)).toEqual([{ player: 'p0', action }]);
      expect(apply(t, 'p0', action).ok).toBe(true);
      picks.add(JSON.stringify((action as Extract<Action, { type: 'discard' }>).cards));
    }
    expect(picks.size).toBeGreaterThan(1);
  });

  it('is empty when nothing is waiting', () => {
    const s = scenario({ players: 2 });
    expect(timeoutActions({ ...s, prompt: null })).toEqual([]);
  });

  it('timeouts always produce legal actions', () => {
    const wrong: string[] = [];
    const kinds = new Set<string>();
    /** Every prompt's timeout actions are legal and, applied in order, all accepted. */
    const check = (s: GameState, seed: number) => {
      if (s.winners) return;
      const moves = timeoutActions(s);
      if (moves.length === 0) wrong.push(`seed ${seed}: no timeout for ${s.prompt?.kind}`);
      kinds.add(s.prompt!.kind);
      let t = s;
      for (const { player, action } of moves) {
        if (action.type !== 'discard' && !legalActions(t, player).some((a) => JSON.stringify(a) === JSON.stringify(action)))
          wrong.push(`seed ${seed}: ${player} ${JSON.stringify(action)} is not in legalActions`);
        const r = apply(t, player, action);
        if (!r.ok) {
          wrong.push(`seed ${seed}: ${player} ${JSON.stringify(action)} rejected: ${r.error}`);
          return;
        }
        t = r.state;
      }
    };
    for (let seed = 1; seed <= 60; seed++) {
      const { start } = playBotGame({
        seed,
        players: 2 + (seed % 5),
        timeoutChance: 0.35,
        onStep: ({ after }) => check(after, seed),
      });
      check(start.state, seed);
    }
    expect(wrong).toEqual([]);
    expect([...kinds].sort()).toEqual(['action', 'choose', 'discard', 'respond']);
  });
});
