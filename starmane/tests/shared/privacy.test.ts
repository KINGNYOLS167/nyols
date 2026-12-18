import { describe, expect, it } from 'vitest';
import { apply, type Action } from '../../src/shared/engine';
import type { GameEvent } from '../../src/shared/events';
import { filterEvent } from '../../src/shared/privacy';
import type { CardRef, GameState } from '../../src/shared/types';
import { viewFor } from '../../src/shared/view';
import { scenario } from './helpers';

const cA: CardRef = { uid: 'c1', def: 'pebble' };
const cB: CardRef = { uid: 'c2', def: 'cinder' };

describe('filterEvent', () => {
  const drew: GameEvent = { seq: 1, type: 'drew', player: 'a', count: 2, cards: [cA, cB] };
  const took: GameEvent = { seq: 2, type: 'tookRandom', from: 'a', to: 'b', card: cA };

  it('drew cards visible only to the drawer', () => {
    expect(filterEvent(drew, 'a')).toEqual(drew);
    for (const viewer of ['b', 'c', null]) {
      const f = filterEvent(drew, viewer);
      expect(f).toEqual({ seq: 1, type: 'drew', player: 'a', count: 2 });
      expect(f).not.toHaveProperty('cards');
    }
  });

  it('tookRandom card visible only to the two players', () => {
    expect(filterEvent(took, 'a')).toEqual(took);
    expect(filterEvent(took, 'b')).toEqual(took);
    const f = filterEvent(took, 'c');
    expect(f).toEqual({ seq: 2, type: 'tookRandom', from: 'a', to: 'b' });
    expect(f).not.toHaveProperty('card');
  });

  it('spectator (null) sees no hidden cards', () => {
    expect(JSON.stringify(filterEvent(drew, null))).not.toContain('c1');
    expect(JSON.stringify(filterEvent(took, null))).not.toContain('c1');
  });

  it('never mutates the input and leaves public events equal', () => {
    const before = JSON.stringify([drew, took]);
    filterEvent(drew, 'c');
    filterEvent(took, 'c');
    expect(JSON.stringify([drew, took])).toBe(before);
    const pub: GameEvent = { seq: 3, type: 'cardPlayed', player: 'a', card: cA };
    expect(filterEvent(pub, 'c')).toEqual(pub);
    const noCards: GameEvent = { seq: 4, type: 'drew', player: 'a', count: 1 };
    expect(filterEvent(noCards, 'c')).toEqual(noCards);
  });

  it('a scripted Duchess Gilda and Wishing Well leak no hand uid to the third player', () => {
    let s: GameState = scenario({
      players: 3,
      hands: { 0: ['duchess-gilda', 'wishing-well'], 1: ['bramble', 'frostfern'], 2: ['cinder'] },
      deck: ['pebble', 'tidewhisk', 'dunemist'],
      playsLeft: 2,
    });
    const uid = (id: string, def: string) => s.players.find((p) => p.id === id)!.hand.find((c) => c.def === def)!.uid;
    const all: GameEvent[] = [];
    const leaks: string[] = [];
    const step = (who: string, intent: object) => {
      const r = apply(s, who, { ...intent, promptId: s.prompt?.id ?? -1 } as Action);
      if (!r.ok) throw new Error(r.error);
      s = r.state;
      all.push(...r.events);
      const hidden = [...s.players[0].hand, ...s.players[1].hand].map((c) => c.uid);
      for (const e of r.events) {
        const json = JSON.stringify(filterEvent(e, 'p2'));
        for (const h of hidden) if (json.includes(`"${h}"`)) leaks.push(`${e.type}:${h}`);
      }
    };
    step('p0', { type: 'play', card: uid('p0', 'duchess-gilda') });
    step('p1', { type: 'pass' });
    step('p2', { type: 'pass' });
    step('p0', { type: 'choose', choice: { player: 'p1' } });
    step('p0', { type: 'play', card: uid('p0', 'wishing-well') });
    step('p1', { type: 'pass' });
    step('p2', { type: 'pass' });

    // The script really produced the hidden-card events, and p0 does see them.
    const took = all.find((e) => e.type === 'tookRandom');
    const drewEv = all.find((e) => e.type === 'drew');
    expect(took && 'card' in took && took.card).toBeTruthy();
    expect(drewEv && 'cards' in drewEv && drewEv.cards).toBeTruthy();
    expect(filterEvent(drewEv!, 'p0')).toEqual(drewEv);
    expect(leaks).toEqual([]);
  });
});

describe('viewFor after the game ends', () => {
  it('reports no chain once there are winners', () => {
    const s = scenario({ players: 2, hands: { 0: ['wishing-well'] } });
    s.chain = [{ card: { uid: 'x1', def: 'wishing-well' }, player: 'p0' }];
    expect(viewFor(s, 'p0').chain).not.toBeNull();
    s.winners = ['p0'];
    expect(viewFor(s, 'p0').chain).toBeNull();
    expect(viewFor(s, null).chain).toBeNull();
  });
});
