import type { CardDefId } from './cards';

export type Uid = string;
export interface CardRef {
  uid: Uid;
  def: CardDefId;
}

export interface PlayerState {
  id: string;
  name: string;
  seat: number;
  hand: CardRef[];
  /** Entry order: unicorns, blessings and curses. */
  stable: CardRef[];
}

export type Target = { player?: string; card?: Uid };

export type ChoosePurpose = 'duchess' | 'moonsong' | 'rascal' | 'whisperwing';

export type Prompt = { id: number } & (
  | { kind: 'action'; player: string; canDraw: boolean; canEnd: boolean }
  | { kind: 'respond'; eligible: string[]; passed: string[] }
  | { kind: 'choose'; player: string; purpose: ChoosePurpose; options: Target[]; optional: boolean }
  | { kind: 'discard'; player: string; count: number }
);

export interface ChainItem {
  card: CardRef;
  player: string;
  target?: Target;
}

/**
 * One unit of pending engine work, run front-first by the engine. Serializable.
 * Each kind has exactly one handler in engine.ts; adding a kind here requires adding its handler.
 */
export type Step =
  /** Start of turn: effects, win check, draw 1, action prompt. */
  | { t: 'startTurn' }
  | { t: 'draw'; player: string; n: number }
  | { t: 'actionPrompt' }
  /** The response window closed: settle the cancels, discard the responses, then resolve or discard the original. */
  | { t: 'resolveChain' }
  /** A played card that was not cancelled takes effect: it enters a Stable or, as a spell, resolves into the discard. */
  | { t: 'resolveCard'; item: ChainItem }
  /** After a played card resolved (play already counted): another action if plays are left, else end of turn. */
  | { t: 'afterPlay' }
  /** End of turn: discard down to the hand limit, then pass the turn. */
  | { t: 'endTurn' }
  | { t: 'passTurn' }
  | { t: 'checkWin' };

export interface PlayerStats {
  cardsPlayed: number;
  unicornsSummoned: number;
  destroyed: number;
  stolen: number;
  cancels: number;
}

export interface GameState {
  players: PlayerState[];
  deck: CardRef[];
  discard: CardRef[];
  cradle: CardRef[];
  turn: { player: string; number: number; playsLeft: number; played: number };
  prompt: Prompt | null;
  chain: ChainItem[] | null;
  steps: Step[];
  winners: string[] | null;
  stats: Record<string, PlayerStats>;
  rng: number;
  nextPromptId: number;
  eventSeq: number;
}
