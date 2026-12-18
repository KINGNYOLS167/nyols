import { describe, expect, it } from 'vitest';
import type { Clock } from '../../src/server/room';
import { RoomManager, type Conn } from '../../src/server/rooms';
import { CARDS } from '../../src/shared/cards';
import type { Action } from '../../src/shared/engine';
import type { ClientMsg, Emote, LobbyView, ServerMsg } from '../../src/shared/protocol';
import { makeRng, type RngState } from '../../src/shared/rng';
import type { CardRef } from '../../src/shared/types';
import type { PlayerView } from '../../src/shared/view';

/** A clock that moves only when told to, firing due timers earliest first (ties in the order they were set). */
class FakeClock implements Clock {
  private t = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();

  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers.delete(h as number);
  }
  get pending(): number {
    return this.timers.size;
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry;
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
    }
    this.t = end;
  }
}

type Msg<T extends ServerMsg['t']> = Extract<ServerMsg, { t: T }>;

let connCount = 0;

/** A connection that records each message it is sent and when. */
class TestConn implements Conn {
  readonly id = `conn${++connCount}`;
  readonly log: { at: number; m: ServerMsg }[] = [];
  private readonly clock: FakeClock;
  constructor(clock: FakeClock) {
    this.clock = clock;
  }
  send(m: ServerMsg): void {
    this.log.push({ at: this.clock.now(), m });
  }
  all<T extends ServerMsg['t']>(t: T): Msg<T>[] {
    return this.log.map((e) => e.m).filter((m): m is Msg<T> => m.t === t);
  }
  last<T extends ServerMsg['t']>(t: T): Msg<T> {
    const all = this.all(t);
    if (all.length === 0) throw new Error(`no ${t} message`);
    return all[all.length - 1];
  }
}

/** A seated player: their connection and what `joined` told them. */
interface Player {
  conn: TestConn;
  id: string;
  token: string;
  code: string;
}

/** A fixed sequence of game seeds, so tests replay the same games. */
const seedSequence = (from: number) => {
  let n = 0;
  return (): RngState => makeRng(from * 1000 + ++n).state();
};

/**
 * A room manager on a fake clock whose rooms all use room seed `seed`. Games are seeded by `game`, by default
 * a fixed sequence; pass null for the manager's own default.
 */
function setup(seed = 1, game: (() => RngState) | null = seedSequence(seed)) {
  const clock = new FakeClock();
  const rooms = new RoomManager(clock, game ? { room: () => seed, game } : { room: () => seed });
  const conn = (): TestConn => new TestConn(clock);
  const send = (c: TestConn, m: ClientMsg): void => rooms.handle(c, m);
  /** Sends a create, join or rejoin, which must seat the player. */
  const enter = (c: TestConn, m: ClientMsg): Player => {
    send(c, m);
    const j = c.last('joined');
    return { conn: c, id: j.you, token: j.token, code: j.code };
  };
  const create = (name = 'Ann'): Player => enter(conn(), { t: 'create', name, avatar: 0 });
  const join = (code: string, name = 'Ben'): Player => enter(conn(), { t: 'join', code, name, avatar: 1 });
  const rejoin = (p: Player): Player => enter(conn(), { t: 'rejoin', code: p.code, token: p.token });
  return { clock, rooms, conn, send, enter, create, join, rejoin };
}

type Game = ReturnType<typeof setup> & { seats: Player[] };

/** A started game: `humans` players (the first is host) then `bots` bots, in seat order. */
function started(seed: number, humans = 2, bots = 0, game?: () => RngState): Game {
  const g = setup(seed, game);
  const seats = [g.create('Ann')];
  for (let i = 1; i < humans; i++) seats.push(g.join(seats[0].code, `P${i}`));
  for (let i = 0; i < bots; i++) g.send(seats[0].conn, { t: 'addBot' });
  g.send(seats[0].conn, { t: 'start' });
  return { ...g, seats };
}

const lobby = (p: Player): LobbyView => p.conn.last('lobby').lobby;
const view = (p: Player): PlayerView => p.conn.last('game').view;
const seatOf = (v: PlayerView, id: string) => v.players.find((p) => p.id === id)!;
/** The humans with the player whose turn it is first. */
const byTurn = (seats: Player[]): Player[] => {
  const mover = seats.find((s) => view(s).prompt?.forYou)!;
  return [mover, ...seats.filter((s) => s !== mover)];
};
type Intent = Action extends infer A ? (A extends unknown ? Omit<A, 'promptId'> : never) : never;
/** Sends `intent` for the prompt in the player's latest view. */
const act = (g: Game, p: Player, intent: Intent): void =>
  g.send(p.conn, { t: 'act', action: { ...intent, promptId: view(p).prompt!.id } as Action });
/** Lets the timers and bots play until the game is over. */
function playOut(g: Game): void {
  for (let i = 0; i < 2000 && lobby(g.seats[0]).phase !== 'over'; i++) g.clock.advance(60_000);
  expect(lobby(g.seats[0]).phase).toBe('over');
}
/** Every card uid anywhere in `x`. */
function uidsIn(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const v of x) uidsIn(v, out);
  else if (typeof x === 'object' && x !== null)
    for (const [k, v] of Object.entries(x)) {
      if (k === 'uid' && typeof v === 'string') out.add(v);
      else uidsIn(v, out);
    }
  return out;
}

describe('lobby', () => {
  it('create then join gives both players the lobby with two seats', () => {
    const g = setup();
    const ann = g.create('Ann');
    expect(ann.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
    expect(ann.token).toMatch(/^[0-9a-f]{32}$/);
    expect(lobby(ann)).toEqual({
      code: ann.code,
      host: ann.id,
      phase: 'lobby',
      seats: [{ id: ann.id, name: 'Ann', avatar: 0, isBot: false, connected: true }],
    });

    // The code is trimmed and upper-cased.
    const ben = g.join(`  ${ann.code.toLowerCase()} `, 'Ben');
    expect(ben.code).toBe(ann.code);
    expect(ben.id).not.toBe(ann.id);
    const expected: LobbyView = {
      code: ann.code,
      host: ann.id,
      phase: 'lobby',
      seats: [
        { id: ann.id, name: 'Ann', avatar: 0, isBot: false, connected: true },
        { id: ben.id, name: 'Ben', avatar: 1, isBot: false, connected: true },
      ],
    };
    expect(lobby(ann)).toEqual(expected);
    expect(lobby(ben)).toEqual(expected);
    expect(ben.conn.log.map((e) => e.m.t)).toEqual(['joined', 'lobby']);
  });

  it('names are trimmed, cleaned and 1 to 16 characters; avatars are clamped', () => {
    const g = setup();
    const ann = g.enter(g.conn(), { t: 'create', name: '  An\u0007n\n ', avatar: 9 });
    g.enter(g.conn(), { t: 'join', code: ann.code, name: 'Abcdefghijklmnopqrstu', avatar: -2 });
    g.enter(g.conn(), { t: 'join', code: ann.code, name: ' \t ', avatar: 2.7 });
    expect(lobby(ann).seats.map((s) => [s.name, s.avatar])).toEqual([
      ['Ann', 5],
      ['Abcdefghijklmnop', 0],
      ['Player 3', 2],
    ]);
  });

  it('unknown codes and full rooms are refused', () => {
    const g = setup();
    const lost = g.conn();
    // I, L and O are never in a code.
    g.send(lost, { t: 'join', code: 'LOIL', name: 'Cal', avatar: 0 });
    expect(lost.log.map((e) => e.m)).toEqual([{ t: 'error', message: 'No room with that code' }]);

    const ann = g.create();
    for (let i = 0; i < 5; i++) g.send(ann.conn, { t: 'addBot' });
    expect(lobby(ann).seats).toHaveLength(6);
    g.send(ann.conn, { t: 'addBot' });
    expect(ann.conn.last('error').message).toBe('This room is full');
    const late = g.conn();
    g.send(late, { t: 'join', code: ann.code, name: 'Cal', avatar: 0 });
    expect(late.log.map((e) => e.m)).toEqual([{ t: 'error', message: 'This room is full' }]);
  });

  it('only the host adds and removes bots, which get friendly, unique names', () => {
    const g = setup();
    const ann = g.create('Ann');
    const ben = g.join(ann.code, 'Ben');
    g.send(ben.conn, { t: 'addBot' });
    expect(ben.conn.last('error').message).toBe('Only the host can do that');

    g.send(ann.conn, { t: 'addBot' });
    g.send(ann.conn, { t: 'addBot' });
    const seats = lobby(ben).seats;
    expect(seats.map((s) => [s.isBot, s.connected])).toEqual([
      [false, true],
      [false, true],
      [true, true],
      [true, true],
    ]);
    const bots = seats.slice(2).map((s) => s.name);
    for (const name of bots) expect(name).toMatch(/^[A-Z][a-z]+ \(bot\)$/);
    expect(bots[0]).not.toBe(bots[1]);

    g.send(ben.conn, { t: 'removeSeat', seat: 2 });
    expect(ben.conn.last('error').message).toBe('Only the host can do that');
    g.send(ann.conn, { t: 'removeSeat', seat: 1 });
    expect(ann.conn.last('error').message).toBe('Only bots and disconnected players can be removed');
    g.send(ann.conn, { t: 'removeSeat', seat: 2 });
    expect(lobby(ben).seats.map((s) => s.name)).toEqual(['Ann', 'Ben', bots[1]]);

    // A disconnected player's seat can be cleared too; their token then opens nothing.
    g.rooms.close(ben.conn);
    g.send(ann.conn, { t: 'removeSeat', seat: 1 });
    expect(lobby(ann).seats.map((s) => s.name)).toEqual(['Ann', bots[1]]);
    const back = g.conn();
    g.send(back, { t: 'rejoin', code: ben.code, token: ben.token });
    expect(back.log.map((e) => e.m)).toEqual([{ t: 'error', message: 'That seat is no longer in this room' }]);
  });

  it('only the host can start; start needs two seats', () => {
    const g = setup();
    const ann = g.create();
    g.send(ann.conn, { t: 'start' });
    expect(ann.conn.last('error').message).toBe('You need at least 2 players to start');

    const ben = g.join(ann.code);
    g.send(ben.conn, { t: 'start' });
    expect(ben.conn.last('error').message).toBe('Only the host can do that');
    expect(lobby(ben).phase).toBe('lobby');
    expect(ben.conn.all('game')).toEqual([]);

    g.send(ann.conn, { t: 'start' });
    expect(lobby(ben).phase).toBe('playing');
    expect(view(ann).you).toBe(ann.id);
    expect(view(ben).you).toBe(ben.id);
    expect(view(ben).players.map((p) => p.id)).toEqual([ann.id, ben.id]);
    expect(ben.conn.last('game').deadline).toBe(75_000);
  });

  it('join after start is refused', () => {
    const g = started(1);
    const [ann] = g.seats;
    const cal = g.conn();
    g.send(cal, { t: 'join', code: ann.code, name: 'Cal', avatar: 0 });
    expect(cal.log.map((e) => e.m)).toEqual([{ t: 'error', message: 'Game already started' }]);
    expect(lobby(ann).seats).toHaveLength(2);
  });

  it('leaving the lobby frees the seat; leaving a game keeps it', () => {
    const g = setup();
    const ann = g.create('Ann');
    const ben = g.join(ann.code, 'Ben');
    const cal = g.join(ann.code, 'Cal');
    g.send(cal.conn, { t: 'leave' });
    expect(lobby(ann).seats.map((s) => s.id)).toEqual([ann.id, ben.id]);
    const calBack = g.conn();
    g.send(calBack, { t: 'rejoin', code: cal.code, token: cal.token });
    expect(calBack.all('error')).toEqual([{ t: 'error', message: 'That seat is no longer in this room' }]);

    g.send(ann.conn, { t: 'start' });
    g.send(ben.conn, { t: 'leave' });
    expect(lobby(ann).seats.map((s) => [s.id, s.connected])).toEqual([
      [ann.id, true],
      [ben.id, false],
    ]);
    // The connection is no longer in the room, but the seat can be taken back.
    g.send(ben.conn, { t: 'emote', emote: 'shocked' });
    expect(ben.conn.last('error').message).toBe('You are not in a room');
    const benBack = g.rejoin(ben);
    expect(benBack.id).toBe(ben.id);
    expect(benBack.conn.last('game').view.you).toBe(ben.id);
  });
});

describe('game', () => {
  it('each player receives only their own hand', () => {
    const g = started(1);
    const [ann, ben] = g.seats;
    g.clock.advance(75_000); // the first turn times out, so both players have drawn
    const a = view(ann);
    const b = view(ben);
    expect(a.hand.length).toBeGreaterThanOrEqual(6);
    expect(seatOf(a, ben.id).handCount).toBe(b.hand.length);
    expect(seatOf(b, ann.id).handCount).toBe(a.hand.length);

    const seenByBen = uidsIn(ben.conn.log);
    for (const c of a.hand) expect(seenByBen.has(c.uid)).toBe(false);
    const seenByAnn = uidsIn(ann.conn.log);
    for (const c of b.hand) expect(seenByAnn.has(c.uid)).toBe(false);
    // A draw names its cards to the drawer only.
    const draws = (p: Player, who: string) =>
      p.conn.all('game').flatMap((m) => m.events.filter((e) => e.type === 'drew' && e.player === who));
    expect(draws(ben, ann.id).length).toBeGreaterThan(0);
    for (const e of draws(ben, ann.id)) expect(e).not.toHaveProperty('cards');
    for (const e of draws(ann, ann.id)) expect(e).toHaveProperty('cards');
  });

  it("a player's token is never sent to another player", () => {
    const g = started(1, 2, 1);
    const [ann, ben] = g.seats;
    g.send(ann.conn, { t: 'emote', emote: 'laughing' });
    g.clock.advance(200_000);
    g.rooms.close(ben.conn);
    const benBack = g.rejoin(ben);
    g.clock.advance(100_000);

    const toAnn = JSON.stringify(ann.conn.log);
    const toBen = JSON.stringify([...ben.conn.log, ...benBack.conn.log]);
    expect(toAnn).toContain(ann.token);
    expect(toBen).toContain(ben.token);
    expect(toAnn).not.toContain(ben.token);
    expect(toBen).not.toContain(ann.token);
  });

  it('turn times out after 75000 ms with a draw', () => {
    const g = started(1);
    const [mover, other] = byTurn(g.seats);
    expect(mover.conn.last('game').deadline).toBe(75_000);
    const hand = view(mover).hand.length;
    const sent = other.conn.log.length;
    g.clock.advance(74_999);
    expect(other.conn.log.length).toBe(sent);

    g.clock.advance(1);
    const msg = other.conn.last('game');
    expect(msg.events.map((e) => e.type)).toEqual(['drew', 'turnEnded', 'turnStarted', 'drew']);
    expect(msg.events[0]).toEqual({ seq: expect.any(Number), type: 'drew', player: mover.id, count: 1 });
    expect(view(mover).hand).toHaveLength(hand + 1);
    expect(msg.view.prompt).toMatchObject({ kind: 'action', player: other.id, forYou: true });
    expect(msg.deadline).toBe(150_000);
  });

  it('response window closes after 7000 ms', () => {
    // The first seed where the first player holds a plain unicorn, which needs no target.
    for (let seed = 1; seed < 50; seed++) {
      const g = started(seed, 3);
      const [mover, quick, slow] = byTurn(g.seats);
      const unicorn = view(mover).hand.find((c) => CARDS[c.def].kind === 'unicorn');
      if (!unicorn) continue;

      g.clock.advance(1_000);
      act(g, mover, { type: 'play', card: unicorn.uid });
      const opened = slow.conn.last('game');
      expect(opened.view.prompt).toMatchObject({ kind: 'respond', forYou: true });
      expect(opened.deadline).toBe(8_000);

      // A pass keeps the window, and its timer, running for the others.
      g.clock.advance(3_000);
      act(g, quick, { type: 'pass' });
      expect(slow.conn.last('game')).toMatchObject({ events: [{ type: 'passed', player: quick.id }], deadline: 8_000 });
      const sent = slow.conn.log.length;
      g.clock.advance(3_999);
      expect(slow.conn.log.length).toBe(sent);

      g.clock.advance(1);
      const closed = slow.conn.last('game');
      expect(closed.events.slice(0, 3)).toMatchObject([
        { type: 'passed', player: slow.id },
        { type: 'chainResolved', original: unicorn.uid, cancelled: [] },
        { type: 'enteredStable', player: mover.id, card: unicorn },
      ]);
      expect(seatOf(closed.view, mover.id).stable).toContainEqual(unicorn);
      return;
    }
    throw new Error('no seed in 1..49 gives the first player a plain unicorn');
  });

  it('stale or double actions are rejected once', () => {
    const g = started(1);
    const [mover, other] = byTurn(g.seats);
    const draw: ClientMsg = { t: 'act', action: { type: 'draw', promptId: view(mover).prompt!.id } };
    const games = mover.conn.all('game').length;
    g.send(mover.conn, draw);
    g.send(mover.conn, draw);
    expect(mover.conn.all('game')).toHaveLength(games + 1);
    expect(mover.conn.all('error')).toEqual([{ t: 'error', message: 'That prompt is no longer open' }]);
    expect(other.conn.all('error')).toEqual([]);
    // One draw at the start of the turn and one for the action: nothing applied twice.
    expect(seatOf(view(other), mover.id).handCount).toBe(7);
    expect(view(other).prompt).toMatchObject({ kind: 'action', player: other.id });
  });

  it("a disconnected player's turn times out and on rejoin they get the current view", () => {
    const g = started(1);
    const [away, here] = byTurn(g.seats);
    g.rooms.close(away.conn);
    expect(seatOf(view(here), away.id)).toBeDefined();
    expect(lobby(here).seats.find((s) => s.id === away.id)!.connected).toBe(false);
    const sentAway = away.conn.log.length;

    g.clock.advance(75_000); // away's turn times out
    expect(view(here).prompt).toMatchObject({ kind: 'action', player: here.id });
    g.clock.advance(75_000); // and so does here's, so it is away's turn again
    expect(view(here).prompt).toMatchObject({ kind: 'action', player: away.id });
    expect(away.conn.log.length).toBe(sentAway);

    g.clock.advance(5_000);
    const back = g.conn();
    g.send(back, { t: 'rejoin', code: ` ${away.code.toLowerCase()}`, token: away.token });
    expect(back.log.map((e) => e.m.t)).toEqual(['joined', 'lobby', 'game']);
    expect(back.last('joined')).toEqual({ t: 'joined', code: away.code, token: away.token, you: away.id });
    expect(lobby(here).seats.find((s) => s.id === away.id)!.connected).toBe(true);
    const msg = back.last('game');
    expect(msg.events).toEqual([]);
    expect(msg.deadline).toBe(225_000);
    expect(msg.view).toMatchObject({ you: away.id, turn: view(here).turn, deckCount: view(here).deckCount });
    expect(msg.view.prompt).toMatchObject({ kind: 'action', player: away.id, forYou: true });
    expect(msg.view.hand).toHaveLength(8);

    // They can act at once.
    g.send(back, { t: 'act', action: { type: 'draw', promptId: msg.view.prompt!.id } });
    expect(back.all('error')).toEqual([]);
    expect(back.last('game').events[0]).toMatchObject({ type: 'drew', player: away.id, count: 1 });
    // Nine cards: down to the hand limit of 7.
    expect(back.last('game').view.prompt).toMatchObject({ kind: 'discard', player: away.id, count: 2 });
  });

  it('a rejoin from a new connection takes over the seat', () => {
    const g = started(1);
    const [ann, ben] = g.seats;
    const annBack = g.rejoin(ann);
    const sent = ann.conn.log.length;
    // The old connection closing late does not disconnect the seat.
    g.rooms.close(ann.conn);
    expect(lobby(ben).seats[0].connected).toBe(true);
    g.clock.advance(75_000);
    expect(ann.conn.log.length).toBe(sent);
    expect(annBack.conn.all('game').length).toBeGreaterThan(1);
  });

  it('host leaving passes host to the next connected human', () => {
    const g = setup();
    const ann = g.create('Ann');
    const ben = g.join(ann.code, 'Ben');
    const cal = g.join(ann.code, 'Cal');
    expect(lobby(cal).host).toBe(ann.id);

    // Ben is next in seat order but disconnected, so host goes to Cal.
    g.rooms.close(ben.conn);
    g.send(ann.conn, { t: 'leave' });
    expect(lobby(cal)).toMatchObject({
      host: cal.id,
      seats: [
        { id: ben.id, connected: false },
        { id: cal.id, connected: true },
      ],
    });

    // Ben comes back; Cal stays host and starts the game.
    const benBack = g.rejoin(ben);
    expect(lobby(benBack).host).toBe(cal.id);
    g.send(cal.conn, { t: 'start' });
    expect(lobby(benBack).phase).toBe('playing');

    // The host disconnecting mid-game passes host too, and the game goes on.
    g.rooms.close(cal.conn);
    expect(lobby(benBack)).toMatchObject({ host: ben.id, phase: 'playing' });
    const games = benBack.conn.all('game').length;
    g.clock.advance(75_000);
    expect(benBack.conn.all('game').length).toBeGreaterThan(games);

    // Ann's connection left the room and can start another.
    g.send(ann.conn, { t: 'create', name: 'Ann', avatar: 0 });
    expect(ann.conn.last('lobby').lobby.host).toBe(ann.conn.last('joined').you);
  });

  it('emotes are relayed to everyone and rate limited', () => {
    const g = setup();
    const ann = g.create('Ann');
    const ben = g.join(ann.code, 'Ben');
    g.send(ann.conn, { t: 'emote', emote: 'laughing' });
    const laugh = { t: 'emote', player: ann.id, emote: 'laughing' };
    expect(ann.conn.all('emote')).toEqual([laugh]);
    expect(ben.conn.all('emote')).toEqual([laugh]);

    g.clock.advance(999);
    g.send(ann.conn, { t: 'emote', emote: 'shocked' }); // dropped: within a second of Ann's last
    g.send(ben.conn, { t: 'emote', emote: 'impressed' }); // Ben has his own limit
    g.clock.advance(1);
    g.send(ann.conn, { t: 'emote', emote: 'celebrating' });
    const seen = [
      [ann.id, 'laughing'],
      [ben.id, 'impressed'],
      [ann.id, 'celebrating'],
    ];
    expect(ann.conn.all('emote').map((m) => [m.player, m.emote])).toEqual(seen);
    expect(ben.conn.all('emote').map((m) => [m.player, m.emote])).toEqual(seen);
    expect([...ann.conn.all('error'), ...ben.conn.all('error')]).toEqual([]);

    g.clock.advance(1_000);
    g.send(ann.conn, { t: 'emote', emote: 'smirking' as Emote });
    expect(ann.conn.last('error').message).toBe('Unknown emote');
    expect(ben.conn.all('emote')).toHaveLength(3);
  });
});

describe('bots and timers', () => {
  it('bots take their turns and the game finishes with no humans acting', () => {
    const g = started(3, 1, 2);
    const [ann] = g.seats;
    const bots = lobby(ann).seats.slice(1).map((s) => s.id);
    playOut(g);
    const last = ann.conn.last('game');
    expect(last.events.at(-1)).toMatchObject({ type: 'gameOver' });
    expect(last.view.winners!.length).toBeGreaterThan(0);
    expect(last.deadline).toBeNull();
    for (const bot of bots) expect(last.view.stats[bot].cardsPlayed).toBeGreaterThan(0);
    expect(ann.conn.all('error')).toEqual([]);
    // Nothing is left running once the game is over.
    const sent = ann.conn.log.length;
    g.clock.advance(600_000);
    expect(ann.conn.log.length).toBe(sent);
  });

  it('bots act 700 to 1400 ms after a prompt waits on them', () => {
    const g = started(5, 1, 3);
    const [ann] = g.seats;
    const bots = lobby(ann).seats.slice(1).map((s) => s.id);
    playOut(g);
    const games = ann.conn.log.filter((e): e is { at: number; m: Msg<'game'> } => e.m.t === 'game');
    let checked = 0;
    for (let i = 1; i + 1 < games.length; i++) {
      const p = games[i].m.view.prompt;
      // Each prompt that just opened and waits on a bot: the first bot to act does so in time, never sooner,
      // so no move scheduled for an earlier prompt lands on it. Ann never acts, and her timers are 7 s or more.
      if (!p || p.id === games[i - 1].m.view.prompt?.id) continue;
      const waiting = p.kind === 'respond' ? p.eligible.filter((id) => !p.passed.includes(id)) : [p.player];
      if (!waiting.some((id) => bots.includes(id))) continue;
      const delay = games[i + 1].at - games[i].at;
      expect(delay).toBeGreaterThanOrEqual(700);
      expect(delay).toBeLessThanOrEqual(1400);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('rematch returns everyone to a new game with the same seats', () => {
    const seeds = seedSequence(7);
    let games = 0;
    const g = started(7, 2, 1, () => (games++, seeds()));
    const [ann, ben] = g.seats;
    g.send(ann.conn, { t: 'rematch' });
    expect(ann.conn.last('error').message).toBe('The game is not over yet');
    playOut(g);
    const seats = lobby(ben).seats;
    const finalHand = view(ben).hand;

    g.send(ben.conn, { t: 'rematch' });
    expect(ben.conn.last('error').message).toBe('Only the host can do that');
    g.send(ann.conn, { t: 'rematch' });
    expect(lobby(ben)).toMatchObject({ phase: 'playing', seats });
    const msg = ben.conn.last('game');
    expect(msg.view.winners).toBeNull();
    expect(msg.view.turn.number).toBe(1);
    expect(msg.view.players.map((p) => p.id)).toEqual(seats.map((s) => s.id));
    for (const p of msg.view.players) expect(p.stable).toHaveLength(1);
    expect(msg.view.hand).not.toEqual(finalHand);
    expect(msg.deadline).toBe(g.clock.now() + 75_000);
    // A fresh seed for the new game.
    expect(games).toBe(2);
  });

  it("each game's seed is independent of the room rng", () => {
    /** Ann's opening hand in a 2-player game. */
    const deal = (g: ReturnType<typeof setup>): CardRef[] => {
      const ann = g.create();
      g.join(ann.code);
      g.send(ann.conn, { t: 'start' });
      return view(ann).hand;
    };
    const a: RngState = [11, 22, 33, 44];
    const b: RngState = [11, 22, 33, 45];
    // The deal follows the game seed alone, whatever the room rng.
    expect(deal(setup(1, () => a))).toEqual(deal(setup(2, () => a)));
    expect(deal(setup(1, () => a))).not.toEqual(deal(setup(1, () => b)));

    // By default the seed comes from the OS: two rooms with the same room rng deal differently.
    const g = setup(1, null);
    expect(deal(g)).not.toEqual(deal(g));
  });

  it('back to the lobby after a game keeps the seats', () => {
    const g = started(9, 1, 1);
    const [ann] = g.seats;
    g.send(ann.conn, { t: 'toLobby' });
    expect(ann.conn.last('error').message).toBe('The game is not over yet');
    playOut(g);
    const seats = lobby(ann).seats;
    g.send(ann.conn, { t: 'toLobby' });
    expect(lobby(ann)).toMatchObject({ phase: 'lobby', seats });
    g.send(ann.conn, { t: 'start' });
    expect(lobby(ann).phase).toBe('playing');
    expect(view(ann).turn.number).toBe(1);
  });

  it('the room is deleted 5 minutes after the last human disconnects, with all its timers', () => {
    const g = started(1, 1, 1);
    const [ann] = g.seats;
    g.rooms.close(ann.conn);
    g.clock.advance(299_999);
    // Still there, and the game kept going on its timers; coming back cancels the deletion.
    const back = g.rejoin(ann);
    expect(back.conn.last('game').view.turn.number).toBeGreaterThan(1);
    g.rooms.close(back.conn);
    g.clock.advance(299_999);
    expect(g.clock.pending).toBeGreaterThan(0);
    g.clock.advance(1);
    expect(g.clock.pending).toBe(0);
    const late = g.conn();
    g.send(late, { t: 'rejoin', code: ann.code, token: ann.token });
    expect(late.log.map((e) => e.m)).toEqual([{ t: 'error', message: 'No room with that code' }]);
  });
});
