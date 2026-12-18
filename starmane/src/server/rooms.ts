/** Every room, keyed by its code, and which room and seat each connection speaks for. */
import { randomInt } from 'node:crypto';
import type { ClientMsg, ServerMsg } from '../shared/protocol';
import { Room, systemClock, type Clock } from './room';

/** One client connection, as the transport (a WebSocket in production) presents it. */
export interface Conn {
  id: string;
  send(m: ServerMsg): void;
}

const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';

const normalizeCode = (code: unknown): string => (typeof code === 'string' ? code.trim().toUpperCase() : '');

export class RoomManager {
  private readonly clock: Clock;
  private readonly seed: () => number;
  private readonly rooms = new Map<string, Room>();
  /** Each connection's room and player id. */
  private readonly conns = new Map<string, { room: Room; player: string }>();

  /** `seed` gives each new room the seed of its rng. */
  constructor(clock: Clock = systemClock, seed: () => number = () => randomInt(2 ** 32)) {
    this.clock = clock;
    this.seed = seed;
  }

  handle(conn: Conn, msg: ClientMsg): void {
    const fail = (message: string): void => conn.send({ t: 'error', message });
    if (typeof msg !== 'object' || msg === null || typeof msg.t !== 'string') return fail('Unknown message');
    const at = this.conns.get(conn.id);

    if (msg.t === 'create' || msg.t === 'join' || msg.t === 'rejoin') {
      if (at) return fail('You are already in a room');
      const room = msg.t === 'create' ? this.newRoom() : this.rooms.get(normalizeCode(msg.code));
      if (!room) return fail('No room with that code');
      const player = room.connect((m) => conn.send(m), msg);
      if (player === null) return;
      // A rejoin from a new connection takes the seat over: the old connection no longer speaks for it.
      for (const [id, c] of this.conns) if (c.room === room && c.player === player) this.conns.delete(id);
      this.conns.set(conn.id, { room, player });
      return;
    }

    if (!at) return fail('You are not in a room');
    at.room.handle(at.player, msg);
    if (msg.t === 'leave') this.conns.delete(conn.id);
  }

  /** The connection closed: its player is disconnected and keeps their seat. */
  close(conn: Conn): void {
    const at = this.conns.get(conn.id);
    if (!at) return;
    this.conns.delete(conn.id);
    at.room.disconnect(at.player);
  }

  private newRoom(): Room {
    let code: string;
    do code = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (this.rooms.has(code));
    const room = new Room(code, this.clock, this.seed(), () => this.rooms.delete(code));
    this.rooms.set(code, room);
    return room;
  }
}
