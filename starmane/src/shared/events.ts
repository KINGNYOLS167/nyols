import type { CardRef, Target, Uid } from './types';

export type GameEvent = { seq: number } & (
  | { type: 'gameStarted'; players: string[]; first: string }
  | { type: 'turnStarted'; player: string; turn: number }
  | { type: 'drew'; player: string; count: number; cards?: CardRef[] }
  | { type: 'deckReshuffled' }
  | { type: 'cardPlayed'; player: string; card: CardRef; target?: Target }
  | { type: 'windowOpened'; eligible: string[] }
  | { type: 'responded'; player: string; card: CardRef }
  | { type: 'passed'; player: string }
  | { type: 'chainResolved'; original: Uid; cancelled: Uid[] }
  | { type: 'enteredStable'; player: string; card: CardRef; how: 'played' | 'stolen' | 'moved' }
  | { type: 'destroyed'; owner: string; card: CardRef }
  | { type: 'stolen'; from: string; to: string; card: CardRef }
  | { type: 'returned'; owner: string; card: CardRef }
  | { type: 'discarded'; player: string; card: CardRef; random: boolean }
  | { type: 'tookRandom'; from: string; to: string; card?: CardRef }
  | { type: 'tookFromDiscard'; player: string; card: CardRef }
  | { type: 'handsSwapped'; a: string; b: string }
  | { type: 'curseMoved'; from: string; to: string; card: CardRef }
  | { type: 'spellResolved'; player: string; card: CardRef }
  | { type: 'turnEnded'; player: string }
  | { type: 'gameOver'; winners: string[]; reason: 'unicorns' | 'deck-empty' }
);
