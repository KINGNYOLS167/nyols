import type { CardDefId } from './cards';
import type { ChainItem, GameState, Uid } from './types';

/** The Instants that can answer a card: each cancels the item beneath it in the chain. */
export function isCancel(def: CardDefId): boolean {
  return def === 'hold-your-horses' || def === 'final-word';
}

/**
 * Whether each chain item takes effect, worked out from the top down: the top item is effective,
 * and an item is not effective when the cancel above it is.
 */
export function chainEffective(chain: ChainItem[]): boolean[] {
  const effective: boolean[] = [];
  for (let i = chain.length - 1; i >= 0; i--) {
    const above = chain[i + 1];
    effective[i] = !(above && isCancel(above.card.def) && effective[i + 1]);
  }
  return effective;
}

/** The uids the chain removes, in chain order: every item that is not effective, and every response. */
export function resolveCancels(chain: ChainItem[]): Set<Uid> {
  const effective = chainEffective(chain);
  return new Set(chain.filter((_, i) => i > 0 || !effective[i]).map((item) => item.card.uid));
}

/** The players who may answer a card just played or responded by `actor`: everyone else not under Bog Chains. */
export function responders(state: GameState, actor: string): string[] {
  return state.players
    .filter((p) => p.id !== actor && !p.stable.some((c) => c.def === 'bog-chains'))
    .map((p) => p.id);
}
