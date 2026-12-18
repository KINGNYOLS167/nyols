/** The messages a client and the server exchange. The server decides everything; clients send intents. */
import type { Action } from './engine';
import type { GameEvent } from './events';
import type { PlayerView } from './view';

/** Quick reactions, relayed to the room. They never touch the game. */
export type Emote = 'shocked' | 'laughing' | 'impressed' | 'celebrating' | 'disappointed';

export const EMOTES: readonly Emote[] = ['shocked', 'laughing', 'impressed', 'celebrating', 'disappointed'];

/** A room's seats as everyone in it sees them, in seat order. */
export type LobbyView = {
  code: string;
  host: string;
  phase: 'lobby' | 'playing' | 'over';
  seats: { id: string; name: string; avatar: number; isBot: boolean; connected: boolean }[];
};

export type ClientMsg =
  | { t: 'create'; name: string; avatar: number }
  | { t: 'join'; code: string; name: string; avatar: number }
  | { t: 'rejoin'; code: string; token: string }
  | { t: 'addBot' }
  | { t: 'removeSeat'; seat: number }
  | { t: 'start' }
  | { t: 'rematch' }
  | { t: 'toLobby' }
  | { t: 'act'; action: Action }
  | { t: 'emote'; emote: Emote }
  | { t: 'leave' };

/**
 * `joined` carries the seat token, sent only to its own player. `game` follows every accepted change: that
 * change's events as the player may see them, their view, and when the current prompt's timer fires (ms epoch).
 */
export type ServerMsg =
  | { t: 'joined'; code: string; token: string; you: string }
  | { t: 'lobby'; lobby: LobbyView }
  | { t: 'game'; events: GameEvent[]; view: PlayerView; deadline: number | null }
  | { t: 'emote'; player: string; emote: Emote }
  | { t: 'error'; message: string };
