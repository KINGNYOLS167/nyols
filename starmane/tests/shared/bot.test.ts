import { describe, expect, it } from 'vitest';
import { botDecide } from '../../src/shared/bot';
import type { CardDefId } from '../../src/shared/cards';
import { apply, type Action, type ApplyResult } from '../../src/shared/engine';
import { makeRng } from '../../src/shared/rng';
import type { CardRef, GameState, Target } from '../../src/shared/types';
import { BOT_GAMES, playBotGame, scenario } from './helpers';

type Intent = Action extends infer A ? (A extends unknown ? Omit<A, 'promptId'> : never) : never;

const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;
/** The first card with this def in the player's hand. */
const held = (s: GameState, id: string, def: CardDefId): CardRef => player(s, id).hand.find((c) => c.def === def)!;
/** The first card with this def in the player's Stable. */
const placed = (s: GameState, id: string, def: CardDefId): CardRef => player(s, id).stable.find((c) => c.def === def)!;

const act = (s: GameState, playerId: string, intent: Intent): ApplyResult =>
  apply(s, playerId, { ...intent, promptId: s.prompt?.id ?? -1 } as Action);

/** Applies each move in order; all must be accepted. */
function moves(s: GameState, ...list: [string, Intent][]): GameState {
  for (const [playerId, intent] of list) {
    const r = act(s, playerId, intent);
    if (!r.ok) throw new Error(`rejected: ${r.error}`);
    s = r.state;
  }
  return s;
}

const decide = (s: GameState, id: string): Action | null => botDecide(s, id, makeRng(7));
/** The intent as an action answering the current prompt. */
const expected = (s: GameState, intent: Intent): Action => ({ ...intent, promptId: s.prompt!.id }) as Action;
const play = (card: CardRef, target?: Target): Intent =>
  target ? { type: 'play', card: card.uid, target } : { type: 'play', card: card.uid };
const respond = (card: CardRef): Intent => ({ type: 'respond', card: card.uid });
const pass: Intent = { type: 'pass' };

/** Six unicorns: one short of the 7 needed with 2 to 5 players. */
const SIX: CardDefId[] = ['foal-1', 'bramble', 'cinder', 'tidewhisk', 'dunemist', 'pebble'];

describe('botDecide on its own turn', () => {
  it('plays a unicorn before other cards', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['wishing-well', 'starfall', 'bramble'] },
      stables: { 1: ['foal-2', 'cinder'] },
    });
    expect(decide(s, 'p0')).toEqual(expected(s, play(held(s, 'p0', 'bramble'))));
  });

  it('bot targets the leader with starfall', () => {
    // p1 leads, two unicorns short of 7; p2 has 3. Starfall goes for the leader's most valuable unicorn, its mythic.
    const s = scenario({
      players: 3,
      hands: { 0: ['starfall'] },
      stables: { 1: ['foal-2', 'pebble', 'lumen', 'cinder', 'bramble'], 2: ['foal-3', 'moonsong', 'dunemist'] },
    });
    const starfall = held(s, 'p0', 'starfall');
    expect(decide(s, 'p0')).toEqual(expected(s, play(starfall, { card: placed(s, 'p1', 'lumen').uid })));

    // A leader under Starlit Shield can't lose a unicorn to Starfall, so the next one in line does.
    const shielded = scenario({
      players: 3,
      hands: { 0: ['starfall'] },
      stables: {
        1: ['foal-2', 'pebble', 'lumen', 'cinder', 'bramble', 'starlit-shield'],
        2: ['foal-3', 'moonsong', 'dunemist', 'tidewhisk', 'frostfern'],
      },
    });
    expect(decide(shielded, 'p0')).toEqual(
      expected(shielded, play(held(shielded, 'p0', 'starfall'), { card: placed(shielded, 'p2', 'moonsong').uid })),
    );
  });

  it('steals the leader\'s most valuable unicorn with lasso of light', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['lasso-of-light'] },
      stables: { 1: ['foal-2', 'thornback', 'pebble'], 2: ['foal-3', 'cinder'] },
    });
    expect(decide(s, 'p0')).toEqual(
      expected(s, play(held(s, 'p0', 'lasso-of-light'), { card: placed(s, 'p1', 'thornback').uid })),
    );
  });

  it('plays the unicorn that wins over anything else', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['starfall', 'frostfern'] },
      stables: { 0: SIX, 2: ['foal-3', 'bramble', 'cinder', 'tidewhisk', 'dunemist', 'lumen'] },
    });
    expect(decide(s, 'p0')).toEqual(expected(s, play(held(s, 'p0', 'frostfern'))));
  });

  it('puts curses on the leader, skipping one who already has that curse when it does not add up', () => {
    const stables: Record<number, CardDefId[]> = { 1: ['foal-2'], 2: ['foal-3', 'bramble', 'cinder'] };
    const fog = scenario({ players: 3, hands: { 0: ['fog-of-doubt'] }, stables });
    expect(decide(fog, 'p0')).toEqual(expected(fog, play(held(fog, 'p0', 'fog-of-doubt'), { player: 'p2' })));

    const lost = scenario({
      players: 3,
      hands: { 0: ['lost-horseshoe'] },
      stables: { ...stables, 2: [...stables[2], 'lost-horseshoe'] },
    });
    expect(decide(lost, 'p0')).toEqual(expected(lost, play(held(lost, 'p0', 'lost-horseshoe'), { player: 'p1' })));
  });

  it('draws when it holds nothing worth playing', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['hold-your-horses', 'final-word', 'moonlit-swap'], 1: ['pebble'] },
    });
    expect(decide(s, 'p0')).toEqual(expected(s, { type: 'draw' }));
  });

  it('sends a curse in its own Stable back to its hand with gust of wind', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['gust-of-wind'] },
      stables: { 0: ['foal-1', 'withering-ivy'], 1: ['foal-2', 'cinder'] },
    });
    expect(decide(s, 'p0')).toEqual(
      expected(s, play(held(s, 'p0', 'gust-of-wind'), { card: placed(s, 'p0', 'withering-ivy').uid })),
    );
  });
});

describe('botDecide in a response window', () => {
  it('bot cancels a card that would make an opponent win', () => {
    const winning = (hand1: CardDefId[]) => {
      const s = scenario({ players: 3, hands: { 0: ['frostfern'], 1: hand1 }, stables: { 0: SIX } });
      return moves(s, ['p0', play(held(s, 'p0', 'frostfern'))]);
    };
    // Hold Your Horses first; Final Word is kept for exactly this.
    const both = winning(['final-word', 'hold-your-horses']);
    expect(decide(both, 'p1')).toEqual(expected(both, respond(held(both, 'p1', 'hold-your-horses'))));
    const onlyFinal = winning(['final-word', 'pebble']);
    expect(decide(onlyFinal, 'p1')).toEqual(expected(onlyFinal, respond(held(onlyFinal, 'p1', 'final-word'))));

    // The same unicorn far from a win is let through.
    const s = scenario({ players: 3, hands: { 0: ['frostfern'], 1: ['hold-your-horses'] } });
    const calm = moves(s, ['p0', play(held(s, 'p0', 'frostfern'))]);
    expect(decide(calm, 'p1')).toEqual(expected(calm, pass));
  });

  it('cancels a lasso of light that would steal an opponent the win', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['lasso-of-light'], 1: ['hold-your-horses'] },
      stables: { 0: SIX, 2: ['foal-3', 'cinder'] },
    });
    const w = moves(s, ['p0', play(held(s, 'p0', 'lasso-of-light'), { card: placed(s, 'p2', 'cinder').uid })]);
    expect(decide(w, 'p1')).toEqual(expected(w, respond(held(w, 'p1', 'hold-your-horses'))));
  });

  it('cancels a card aimed at it or its cards, and any mythic, but not with Final Word', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['starfall', 'lumen', 'bog-chains'], 1: ['hold-your-horses'], 2: ['hold-your-horses'] },
      stables: { 1: ['foal-2', 'cinder'] },
      playsLeft: 3,
    });
    const atP1 = moves(s, ['p0', play(held(s, 'p0', 'starfall'), { card: placed(s, 'p1', 'cinder').uid })]);
    expect(decide(atP1, 'p1')).toEqual(expected(atP1, respond(held(atP1, 'p1', 'hold-your-horses'))));
    expect(decide(atP1, 'p2')).toEqual(expected(atP1, pass));

    const curse = moves(s, ['p0', play(held(s, 'p0', 'bog-chains'), { player: 'p2' })]);
    expect(decide(curse, 'p1')).toEqual(expected(curse, pass));
    expect(decide(curse, 'p2')).toEqual(expected(curse, respond(held(curse, 'p2', 'hold-your-horses'))));

    const mythic = moves(s, ['p0', play(held(s, 'p0', 'lumen'))]);
    expect(decide(mythic, 'p1')).toEqual(expected(mythic, respond(held(mythic, 'p1', 'hold-your-horses'))));

    const fw = scenario({
      players: 3,
      hands: { 0: ['starfall'], 1: ['final-word'] },
      stables: { 1: ['foal-2', 'cinder'] },
    });
    const kept = moves(fw, ['p0', play(held(fw, 'p0', 'starfall'), { card: placed(fw, 'p1', 'cinder').uid })]);
    expect(decide(kept, 'p1')).toEqual(expected(kept, pass));
  });

  it('answers a cancel aimed at its own card', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble', 'hold-your-horses'], 1: ['hold-your-horses'] } });
    const cancelled = moves(
      s,
      ['p0', play(held(s, 'p0', 'bramble'))],
      ['p1', respond(held(s, 'p1', 'hold-your-horses'))],
    );
    expect(cancelled.prompt).toMatchObject({ kind: 'respond', eligible: ['p0', 'p2'] });
    expect(decide(cancelled, 'p0')).toEqual(expected(cancelled, respond(held(cancelled, 'p0', 'hold-your-horses'))));
    expect(decide(cancelled, 'p2')).toEqual(expected(cancelled, pass));

    // Final Word answers only when the card it saves wins the game.
    const plain = scenario({ players: 3, hands: { 0: ['bramble', 'final-word'], 1: ['hold-your-horses'] } });
    const p1 = moves(
      plain,
      ['p0', play(held(plain, 'p0', 'bramble'))],
      ['p1', respond(held(plain, 'p1', 'hold-your-horses'))],
    );
    expect(decide(p1, 'p0')).toEqual(expected(p1, pass));
    const win = scenario({
      players: 3,
      hands: { 0: ['frostfern', 'final-word'], 1: ['hold-your-horses'] },
      stables: { 0: SIX },
    });
    const saved = moves(
      win,
      ['p0', play(held(win, 'p0', 'frostfern'))],
      ['p1', respond(held(win, 'p1', 'hold-your-horses'))],
    );
    expect(decide(saved, 'p0')).toEqual(expected(saved, respond(held(saved, 'p0', 'final-word'))));

    // After its own cancel is answered, the bot cancels again.
    const again = scenario({
      players: 3,
      hands: { 0: ['frostfern', 'hold-your-horses'], 1: ['hold-your-horses', 'hold-your-horses'] },
      stables: { 0: SIX },
    });
    const [first, second] = player(again, 'p1').hand;
    const countered = moves(
      again,
      ['p0', play(held(again, 'p0', 'frostfern'))],
      ['p1', respond(first)],
      ['p0', respond(held(again, 'p0', 'hold-your-horses'))],
    );
    expect(decide(countered, 'p1')).toEqual(expected(countered, respond(second)));
  });

  it('lets a gust of wind take a curse off it', () => {
    const s = scenario({
      players: 2,
      hands: { 0: ['gust-of-wind'], 1: ['hold-your-horses'] },
      stables: { 1: ['foal-2', 'withering-ivy'] },
    });
    const gust = moves(s, ['p0', play(held(s, 'p0', 'gust-of-wind'), { card: placed(s, 'p1', 'withering-ivy').uid })]);
    expect(decide(gust, 'p1')).toEqual(expected(gust, pass));
  });

  it('returns null when the prompt is not for it or it has already passed', () => {
    const s = scenario({ players: 3, hands: { 0: ['bramble'], 1: ['hold-your-horses'] } });
    expect(decide(s, 'p1')).toBeNull();
    const w = moves(s, ['p0', play(held(s, 'p0', 'bramble'))], ['p1', pass]);
    expect(decide(w, 'p1')).toBeNull();
    expect(decide(w, 'p0')).toBeNull();
    expect(decide(w, 'p2')).toEqual(expected(w, pass));
  });
});

describe('botDecide choices and discards', () => {
  it('takes the most valuable unicorn from the discard with moonsong', () => {
    const s = scenario({ players: 2, hands: { 0: ['moonsong'] }, discard: ['bramble', 'lumen', 'cinder'] });
    const c = moves(s, ['p0', play(held(s, 'p0', 'moonsong'))], ['p1', pass]);
    expect(c.prompt).toMatchObject({ kind: 'choose', purpose: 'moonsong' });
    const lumen = c.discard.find((x) => x.def === 'lumen')!;
    expect(decide(c, 'p0')).toEqual(expected(c, { type: 'choose', choice: { card: lumen.uid } }));
  });

  it('destroys a curse on itself or the leader\'s blessing with rascal, never its own blessing', () => {
    const rascal = (stables: Record<number, CardDefId[]>) => {
      const s = scenario({ players: 3, hands: { 0: ['rascal'] }, stables });
      return moves(s, ['p0', play(held(s, 'p0', 'rascal'))], ['p1', pass], ['p2', pass]);
    };
    const own = rascal({ 0: ['foal-1', 'twin-gallop', 'lost-horseshoe'], 1: ['foal-2', 'starlit-shield'] });
    expect(decide(own, 'p0')).toEqual(
      expected(own, { type: 'choose', choice: { card: placed(own, 'p0', 'lost-horseshoe').uid } }),
    );
    const leader = rascal({
      1: ['foal-2', 'bramble', 'cinder', 'starlit-shield'],
      2: ['foal-3', 'golden-horseshoe'],
    });
    expect(decide(leader, 'p0')).toEqual(
      expected(leader, { type: 'choose', choice: { card: placed(leader, 'p1', 'starlit-shield').uid } }),
    );
    const nothing = rascal({ 0: ['foal-1', 'twin-gallop'], 1: ['foal-2', 'withering-ivy'] });
    expect(decide(nothing, 'p0')).toEqual(expected(nothing, { type: 'choose', choice: null }));
  });

  it('moves its worst curse onto the leader with whisperwing', () => {
    const s = scenario({
      players: 3,
      stables: { 0: ['foal-1', 'whisperwing', 'bog-chains', 'fog-of-doubt'], 2: ['foal-3', 'bramble', 'cinder'] },
      at: 'startTurn',
    });
    expect(s.prompt).toMatchObject({ kind: 'choose', purpose: 'whisperwing' });
    expect(decide(s, 'p0')).toEqual(
      expected(s, { type: 'choose', choice: { card: placed(s, 'p0', 'fog-of-doubt').uid, player: 'p2' } }),
    );
  });

  it('takes from the leader with duchess gilda', () => {
    const s = scenario({
      players: 3,
      hands: { 0: ['duchess-gilda'], 1: ['pebble', 'cinder'], 2: ['bramble'] },
      stables: { 2: ['foal-3', 'bramble', 'cinder'] },
    });
    const c = moves(s, ['p0', play(held(s, 'p0', 'duchess-gilda'))], ['p1', pass], ['p2', pass]);
    expect(c.prompt).toMatchObject({ kind: 'choose', purpose: 'duchess' });
    expect(decide(c, 'p0')).toEqual(expected(c, { type: 'choose', choice: { player: 'p2' } }));
  });

  it('discards its least useful cards and keeps instants longest', () => {
    const s = scenario({
      players: 2,
      hands: {
        0: [
          'hold-your-horses',
          'wishing-well',
          'bramble',
          'final-word',
          'butterfingers',
          'lumen',
          'moonlit-swap',
          'starfall',
          'cleansing-rain',
        ],
      },
    });
    const d = moves(s, ['p0', { type: 'draw' }]);
    expect(d.prompt).toMatchObject({ kind: 'discard', count: 3 });
    const a = decide(d, 'p0') as Extract<Action, { type: 'discard' }>;
    expect(a).toMatchObject({ type: 'discard', promptId: d.prompt!.id });
    const uid = (def: CardDefId) => held(d, 'p0', def).uid;
    expect([...a.cards].sort()).toEqual([uid('cleansing-rain'), uid('moonlit-swap'), uid('butterfingers')].sort());

    const cancels = scenario({
      players: 2,
      hands: {
        0: ['hold-your-horses', 'final-word', 'lumen', 'hold-your-horses', 'bramble', 'hold-your-horses', 'final-word', 'hold-your-horses'],
      },
    });
    const e = moves(cancels, ['p0', { type: 'draw' }]);
    expect(e.prompt).toMatchObject({ kind: 'discard', count: 2 });
    const b = decide(e, 'p0') as Extract<Action, { type: 'discard' }>;
    const kept = player(e, 'p0').hand.filter((c) => !b.cards.includes(c.uid)).map((c) => c.def);
    expect(kept.sort()).toEqual(
      ['final-word', 'final-word', 'hold-your-horses', 'hold-your-horses', 'hold-your-horses', 'hold-your-horses', 'lumen'].sort(),
    );
  });
});

describe('fair play', () => {
  it('bots decide only from what their seat can see', { timeout: 20_000 }, () => {
    const differences: string[] = [];
    let decisions = 0;
    for (const { seed, players } of BOT_GAMES.slice(0, 30)) {
      playBotGame({
        seed,
        players,
        onStep({ before, player }) {
          // Shuffle every card the bot cannot see among the other hands and the deck; its decision must not change.
          const scrambled = structuredClone(before);
          const others = scrambled.players.filter((p) => p.id !== player);
          const hidden = makeRng(seed).shuffle([...others.flatMap((p) => p.hand), ...scrambled.deck]);
          for (const p of others) p.hand = hidden.splice(0, p.hand.length);
          scrambled.deck = hidden;
          const a = botDecide(before, player, makeRng(seed));
          const b = botDecide(scrambled, player, makeRng(seed));
          decisions++;
          if (JSON.stringify(a) !== JSON.stringify(b))
            differences.push(`seed ${seed}: ${player} ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
        },
      });
    }
    expect(differences.slice(0, 10)).toEqual([]);
    expect(decisions).toBeGreaterThan(1000);
  });
});
