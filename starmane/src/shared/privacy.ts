import type { GameEvent } from './events';

/**
 * The event as `viewer` may see it (null = spectator). Hidden cards are removed unless the
 * viewer took part: `drew.cards` goes to the drawer, `tookRandom.card` to both players.
 * Returns a new object; the input is never changed. Every other event is public.
 */
export function filterEvent(e: GameEvent, viewer: string | null): GameEvent {
  if (e.type === 'drew') {
    if (viewer === e.player) return { ...e };
    const { cards: _hidden, ...rest } = e;
    return rest;
  }
  if (e.type === 'tookRandom') {
    if (viewer === e.from || viewer === e.to) return { ...e };
    const { card: _hidden, ...rest } = e;
    return rest;
  }
  return { ...e };
}
