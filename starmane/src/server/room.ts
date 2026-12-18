/**
 * One game room: its seats and lobby, the running game, its timers and bots, and what each player is sent.
 * The only place the engine runs for real players. All timing goes through the injected Clock.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { botDecide } from '../shared/bot';
import { apply, createGame, type Action } from '../shared/engine';
import type { GameEvent } from '../shared/events';
import { promptTimeLimitMs, timeoutActions } from '../shared/legal';
import { filterEvent } from '../shared/privacy';
import { EMOTES, type ClientMsg, type Emote, type LobbyView, type ServerMsg } from '../shared/protocol';
import { makeRng, type Rng, type RngState } from '../shared/rng';
import type { GameState, Prompt } from '../shared/types';
import { viewFor } from '../shared/view';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** 128 random bits from the OS: a game seed nobody can guess or work out from anything they are sent. */
export function randomGameSeed(): RngState {
  const bytes = randomBytes(16);
  return [bytes.readUInt32LE(0), bytes.readUInt32LE(4), bytes.readUInt32LE(8), bytes.readUInt32LE(12)];
}

export interface RoomOptions {
  /** Called once the room has had no human connected for 5 minutes and has stopped its timers. */
  onDelete?: () => void;
  /** Seeds each game, rematches included. Default randomGameSeed. */
  gameSeed?: () => RngState;
}

const MAX_SEATS = 6;
const NAME_MAX = 16;
const AVATARS = 6;
const BOT_DELAY_MIN_MS = 700;
const BOT_DELAY_MAX_MS = 1400;
const EMOTE_GAP_MS = 1000;
const EMPTY_ROOM_MS = 5 * 60_000;
/** Six names, so one is always free: a room holds at most five seats besides the host's. */
const BOT_NAMES = ['Clover', 'Juniper', 'Saffron', 'Willow', 'Hazel', 'Rowan'];
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

const ONLY_HOST = 'Only the host can do that';
const LOBBY_ONLY = 'Seats can only change in the lobby';
const NOT_OVER = 'The game is not over yet';

type Send = (m: ServerMsg) => void;

interface Seat {
  id: string;
  name: string;
  avatar: number;
  isBot: boolean;
  /** A human's secret for rejoining their seat; null for bots. Sent only to that human. */
  token: string | null;
  /** How to reach a connected human; null while they are away, and always for bots. */
  send: Send | null;
  /** When their last emote was relayed. */
  lastEmote: number;
}

/** Trimmed, control characters removed, at most 16 characters; `fallback` when nothing is left. */
function cleanName(raw: unknown, fallback: string): string {
  const name = typeof raw === 'string' ? raw.replace(/\p{Cc}/gu, '').trim() : '';
  return Array.from(name).slice(0, NAME_MAX).join('').trim() || fallback;
}

/** A whole number from 0 to 5. */
function cleanAvatar(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : 0;
  return Math.min(AVATARS - 1, Math.max(0, n));
}

/** The players `prompt` still waits on. */
function waitingOn(prompt: Prompt): string[] {
  return prompt.kind === 'respond' ? prompt.eligible.filter((id) => !prompt.passed.includes(id)) : [prompt.player];
}

export class Room {
  readonly code: string;
  private readonly clock: Clock;
  /** Times the bots and breaks their ties. Never seeds a game: what players see of it would give the seed away. */
  private readonly rng: Rng;
  private readonly onDelete: () => void;
  private readonly gameSeed: () => RngState;
  private readonly seats: Seat[] = [];
  private host = '';
  private phase: LobbyView['phase'] = 'lobby';
  /** The current game, kept after it ends so its final view can be sent. */
  private game: GameState | null = null;
  /** The timer of the current prompt: one per prompt id. */
  private promptTimer: { promptId: number; deadline: number; handle: unknown } | null = null;
  /** Each bot's pending move, by bot id. */
  private readonly botTimers = new Map<string, { promptId: number; handle: unknown }>();
  private deleteTimer: { handle: unknown } | null = null;

  /** `seed` seeds the room rng (bot timing and tie-breaks); games are seeded by `options.gameSeed`. */
  constructor(code: string, clock: Clock, seed: number, options: RoomOptions = {}) {
    this.code = code;
    this.clock = clock;
    this.rng = makeRng(seed);
    this.onDelete = options.onDelete ?? (() => {});
    this.gameSeed = options.gameSeed ?? randomGameSeed;
  }

  /**
   * Seats a player (create, join) or reconnects one to their seat (rejoin), and sends them `joined`, the
   * lobby and, during or after a game, its current view. Returns their id, or null after sending an error.
   */
  connect(send: Send, msg: ClientMsg): string | null {
    const refuse = (message: string): null => {
      send({ t: 'error', message });
      return null;
    };
    let seat: Seat | undefined;
    if (msg.t === 'rejoin') {
      seat = typeof msg.token === 'string' ? this.seats.find((s) => s.token === msg.token) : undefined;
      if (!seat) return refuse('That seat is no longer in this room');
    } else if (msg.t === 'create' || msg.t === 'join') {
      if (this.phase !== 'lobby') return refuse('Game already started');
      if (this.seats.length >= MAX_SEATS) return refuse('This room is full');
      seat = this.addSeat({
        name: cleanName(msg.name, `Player ${this.seats.length + 1}`),
        avatar: cleanAvatar(msg.avatar),
        isBot: false,
        token: randomBytes(16).toString('hex'),
      });
    } else {
      return refuse('Unknown message');
    }

    seat.send = send;
    this.cancelDelete();
    if (!this.seat(this.host)?.send) this.host = seat.id;
    send({ t: 'joined', code: this.code, token: seat.token!, you: seat.id });
    this.sendLobby();
    if (this.game) send(this.gameMsg(seat.id, []));
    return seat.id;
  }

  /** A message from a connected player. A refusal goes back to them alone as an `error`. */
  handle(playerId: string, msg: ClientMsg): void {
    const seat = this.seat(playerId);
    if (!seat?.send) return;
    const error = this.perform(seat, msg);
    if (error) seat.send({ t: 'error', message: error });
  }

  /** The player's connection closed. Their seat stays theirs to rejoin; during a game their timers keep running. */
  disconnect(playerId: string): void {
    const seat = this.seat(playerId);
    if (!seat?.send) return;
    this.passHost(seat);
    seat.send = null;
    this.afterDeparture();
  }

  private perform(seat: Seat, msg: ClientMsg): string | undefined {
    switch (msg.t) {
      case 'addBot':
        return this.addBot(seat);
      case 'removeSeat':
        return this.removeSeat(seat, msg.seat);
      case 'start':
        if (seat.id !== this.host) return ONLY_HOST;
        if (this.phase !== 'lobby') return 'The game has already started';
        return this.newGame();
      case 'rematch':
        if (seat.id !== this.host) return ONLY_HOST;
        if (this.phase !== 'over') return NOT_OVER;
        return this.newGame();
      case 'toLobby':
        if (seat.id !== this.host) return ONLY_HOST;
        if (this.phase !== 'over') return NOT_OVER;
        this.stopTimers();
        this.game = null;
        this.phase = 'lobby';
        this.sendLobby();
        return undefined;
      case 'act':
        return this.play(seat.id, msg.action);
      case 'emote':
        return this.emote(seat, msg.emote);
      case 'leave':
        return this.leave(seat);
      default:
        return 'Unknown message';
    }
  }

  // ---- Seats

  private seat(id: string): Seat | undefined {
    return this.seats.find((s) => s.id === id);
  }

  private addSeat(fields: Pick<Seat, 'name' | 'avatar' | 'isBot' | 'token'>): Seat {
    let id: string;
    do id = Array.from({ length: 6 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join('');
    while (this.seat(id));
    const seat: Seat = { ...fields, id, send: null, lastEmote: -Infinity };
    this.seats.push(seat);
    return seat;
  }

  private addBot(by: Seat): string | undefined {
    if (by.id !== this.host) return ONLY_HOST;
    if (this.phase !== 'lobby') return LOBBY_ONLY;
    if (this.seats.length >= MAX_SEATS) return 'This room is full';
    const names = new Set(this.seats.map((s) => s.name));
    const name = BOT_NAMES.map((n) => `${n} (bot)`).find((n) => !names.has(n))!;
    const avatars = new Set(this.seats.map((s) => s.avatar));
    const avatar = Array.from({ length: AVATARS }, (_, i) => i).find((a) => !avatars.has(a)) ?? 0;
    this.addSeat({ name, avatar, isBot: true, token: null });
    this.sendLobby();
    return undefined;
  }

  /** The host clears a bot's seat, or a disconnected player's. */
  private removeSeat(by: Seat, index: unknown): string | undefined {
    if (by.id !== this.host) return ONLY_HOST;
    if (this.phase !== 'lobby') return LOBBY_ONLY;
    const seat = typeof index === 'number' ? this.seats[index] : undefined;
    if (!seat) return 'No such seat';
    if (seat.send) return 'Only bots and disconnected players can be removed';
    this.seats.splice(this.seats.indexOf(seat), 1);
    this.sendLobby();
    return undefined;
  }

  /** Outside a game, leaving frees the seat. During one it only disconnects: the seat and its timers stay. */
  private leave(seat: Seat): undefined {
    if (this.phase === 'playing') {
      this.disconnect(seat.id);
      return undefined;
    }
    this.passHost(seat);
    seat.send = null;
    this.seats.splice(this.seats.indexOf(seat), 1);
    this.afterDeparture();
    return undefined;
  }

  /** If `seat` is the host, host passes to the next connected human after it in seat order, if there is one. */
  private passHost(seat: Seat): void {
    if (seat.id !== this.host) return;
    const i = this.seats.indexOf(seat);
    const next = [...this.seats.slice(i + 1), ...this.seats.slice(0, i)].find((s) => s.send);
    if (next) this.host = next.id;
  }

  private afterDeparture(): void {
    this.sendLobby();
    if (!this.seats.some((s) => s.send)) this.scheduleDelete();
  }

  // ---- Messages

  private lobby(): LobbyView {
    return {
      code: this.code,
      host: this.host,
      phase: this.phase,
      seats: this.seats.map((s) => ({
        id: s.id,
        name: s.name,
        avatar: s.avatar,
        isBot: s.isBot,
        connected: s.isBot || s.send !== null,
      })),
    };
  }

  private broadcast(m: ServerMsg): void {
    for (const s of this.seats) s.send?.(m);
  }

  private sendLobby(): void {
    this.broadcast({ t: 'lobby', lobby: this.lobby() });
  }

  /** The game as `playerId` may see it, with `events` filtered for them. */
  private gameMsg(playerId: string, events: GameEvent[]): ServerMsg {
    return {
      t: 'game',
      events: events.map((e) => filterEvent(e, playerId)),
      view: viewFor(this.game!, playerId),
      deadline: this.promptTimer?.deadline ?? null,
    };
  }

  private emote(seat: Seat, emote: Emote): string | undefined {
    if (!EMOTES.includes(emote)) return 'Unknown emote';
    const now = this.clock.now();
    // Extra emotes are dropped without a word.
    if (now - seat.lastEmote < EMOTE_GAP_MS) return undefined;
    seat.lastEmote = now;
    this.broadcast({ t: 'emote', player: seat.id, emote });
    return undefined;
  }

  // ---- The game

  private newGame(): string | undefined {
    if (this.seats.length < 2) return 'You need at least 2 players to start';
    this.stopTimers();
    const players = this.seats.map((s) => ({ id: s.id, name: s.name }));
    const { state, events } = createGame(players, this.gameSeed());
    this.phase = 'playing';
    this.sendLobby();
    this.advance(state, events);
    return undefined;
  }

  /** Applies a player's action; the engine's reason if it is refused. */
  private play(playerId: string, action: Action): string | undefined {
    if (this.phase !== 'playing' || !this.game) return 'No game in progress';
    const r = apply(this.game, playerId, action);
    if (!r.ok) return r.error;
    this.advance(r.state, r.events);
    return undefined;
  }

  /**
   * Takes on an accepted change: a new prompt id restarts the prompt timer (a pass keeps the id, so the timer
   * runs on), each connected human is sent their part, and the bots the prompt waits on are scheduled.
   */
  private advance(state: GameState, events: GameEvent[]): void {
    this.game = state;
    if (state.winners) {
      this.phase = 'over';
      this.stopTimers();
    } else if (state.prompt?.id !== this.promptTimer?.promptId) {
      this.startPromptTimer(state.prompt);
    }
    for (const s of this.seats) s.send?.(this.gameMsg(s.id, events));
    if (state.winners) this.sendLobby();
    else this.wakeBots(state.prompt);
  }

  private startPromptTimer(prompt: Prompt | null): void {
    if (this.promptTimer) this.clock.clearTimeout(this.promptTimer.handle);
    this.promptTimer = null;
    if (!prompt) return;
    const ms = promptTimeLimitMs(prompt);
    const handle = this.clock.setTimeout(() => this.timeOut(prompt.id), ms);
    this.promptTimer = { promptId: prompt.id, deadline: this.clock.now() + ms, handle };
  }

  /** The prompt's time ran out: apply its timeout actions in order and send the result as one change. */
  private timeOut(promptId: number): void {
    this.promptTimer = null;
    let state = this.game;
    if (this.phase !== 'playing' || !state || state.prompt?.id !== promptId) return;
    const events: GameEvent[] = [];
    for (const { player, action } of timeoutActions(state)) {
      const r = apply(state, player, action);
      if (!r.ok) break;
      state = r.state;
      events.push(...r.events);
    }
    this.advance(state, events);
  }

  /** Drops bot moves meant for an earlier prompt, then gives each bot `prompt` waits on a move 700–1400 ms away. */
  private wakeBots(prompt: Prompt | null): void {
    for (const [id, t] of this.botTimers)
      if (t.promptId !== prompt?.id) {
        this.clock.clearTimeout(t.handle);
        this.botTimers.delete(id);
      }
    if (!prompt) return;
    for (const id of waitingOn(prompt)) {
      if (!this.seat(id)?.isBot || this.botTimers.has(id)) continue;
      const ms = BOT_DELAY_MIN_MS + this.rng.int(BOT_DELAY_MAX_MS - BOT_DELAY_MIN_MS + 1);
      const handle = this.clock.setTimeout(() => this.botMove(id, prompt.id), ms);
      this.botTimers.set(id, { promptId: prompt.id, handle });
    }
  }

  private botMove(id: string, promptId: number): void {
    this.botTimers.delete(id);
    // Never act on a prompt other than the one the move was scheduled for.
    if (this.phase !== 'playing' || !this.game || this.game.prompt?.id !== promptId) return;
    const action = botDecide(this.game, id, this.rng);
    if (action) this.play(id, action);
  }

  private stopTimers(): void {
    this.startPromptTimer(null);
    for (const t of this.botTimers.values()) this.clock.clearTimeout(t.handle);
    this.botTimers.clear();
  }

  // ---- Deletion

  private scheduleDelete(): void {
    if (this.deleteTimer) return;
    const handle = this.clock.setTimeout(() => {
      this.deleteTimer = null;
      this.stopTimers();
      this.onDelete();
    }, EMPTY_ROOM_MS);
    this.deleteTimer = { handle };
  }

  private cancelDelete(): void {
    if (!this.deleteTimer) return;
    this.clock.clearTimeout(this.deleteTimer.handle);
    this.deleteTimer = null;
  }
}
