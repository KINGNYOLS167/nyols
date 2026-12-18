import type { CardDefId } from './cards';
import type { RngState } from './rng';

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
  /** One start-of-turn effect of a card in the player's Stable; skipped if the card has left it. */
  | { t: 'startEffect'; player: string; card: CardRef }
  | { t: 'draw'; player: string; n: number }
  | { t: 'actionPrompt' }
  /** The response window closed: settle the cancels, discard the responses, then resolve or discard the original. */
  | { t: 'resolveChain' }
  /**
   * The played card on the chain was not cancelled and takes effect. A spell's effect runs while it stays on
   * the chain; any other card enters a Stable, leaving the chain, and then uses its enter ability.
   */
  | { t: 'resolveCard' }
  /** The resolving spell's effect has finished: it leaves the chain for the discard. */
  | { t: 'finishSpell' }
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
  rng: RngState;
  nextPromptId: number;
  eventSeq: number;
}
