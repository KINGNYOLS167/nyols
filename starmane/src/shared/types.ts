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

/** Open shape; Task 3 narrows it to a union of concrete steps. */
export type Step = { t: string } & Record<string, unknown>;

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
