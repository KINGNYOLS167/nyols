export type CardKind = 'foal' | 'unicorn' | 'mythic' | 'spell' | 'blessing' | 'curse' | 'instant';

export type CardDefId =
  | 'bramble'
  | 'cinder'
  | 'tidewhisk'
  | 'dunemist'
  | 'pebble'
  | 'frostfern'
  | 'lumen'
  | 'thornback'
  | 'whisperwing'
  | 'duchess-gilda'
  | 'moonsong'
  | 'rascal'
  | 'starfall'
  | 'lasso-of-light'
  | 'wishing-well'
  | 'gust-of-wind'
  | 'moonlit-swap'
  | 'second-dawn'
  | 'cleansing-rain'
  | 'butterfingers'
  | 'hold-your-horses'
  | 'final-word'
  | 'golden-horseshoe'
  | 'twin-gallop'
  | 'starlit-shield'
  | 'bog-chains'
  | 'withering-ivy'
  | 'lost-horseshoe'
  | 'fog-of-doubt'
  | 'foal-1'
  | 'foal-2'
  | 'foal-3'
  | 'foal-4'
  | 'foal-5'
  | 'foal-6';

export type CardTarget =
  | 'other-unicorn-destroyable'
  | 'other-unicorn'
  | 'any-stable-card'
  | 'other-player'
  | 'other-player-with-cards'
  | 'discard-unicorn'
  | 'self-has-curse';

export interface CardDef {
  id: CardDefId;
  name: string;
  kind: CardKind;
  text: string;
  copies: number;
  target?: CardTarget;
  character?: string;
}

const defs: CardDef[] = [
  { id: 'bramble', name: 'Bramble', kind: 'unicorn', text: 'A unicorn with no ability.', copies: 3, character: 'bramble' },
  { id: 'cinder', name: 'Cinder', kind: 'unicorn', text: 'A unicorn with no ability.', copies: 3, character: 'cinder' },
  { id: 'tidewhisk', name: 'Tidewhisk', kind: 'unicorn', text: 'A unicorn with no ability.', copies: 3, character: 'tidewhisk' },
  { id: 'dunemist', name: 'Dunemist', kind: 'unicorn', text: 'A unicorn with no ability.', copies: 3, character: 'dunemist' },
  { id: 'pebble', name: 'Pebble', kind: 'unicorn', text: 'A unicorn with no ability.', copies: 3, character: 'pebble' },
  { id: 'frostfern', name: 'Frostfern', kind: 'unicorn', text: 'A unicorn with no ability.', copies: 3, character: 'frostfern' },
  { id: 'lumen', name: 'Lumen', kind: 'mythic', text: 'When Lumen enters your Stable, draw 2 cards.', copies: 1, character: 'lumen' },
  { id: 'thornback', name: 'Thornback', kind: 'mythic', text: "Thornback can't be destroyed.", copies: 1, character: 'thornback' },
  { id: 'whisperwing', name: 'Whisperwing', kind: 'mythic', text: "At the start of your turn, you may move a Curse from your Stable to another player's Stable.", copies: 1, character: 'whisperwing' },
  { id: 'duchess-gilda', name: 'Duchess Gilda', kind: 'mythic', text: "When Duchess Gilda enters your Stable, take a random card from another player's hand.", copies: 1, character: 'duchess-gilda' },
  { id: 'moonsong', name: 'Moonsong', kind: 'mythic', text: 'When Moonsong enters your Stable, take a unicorn card from the discard pile into your hand.', copies: 1, character: 'moonsong' },
  { id: 'rascal', name: 'Rascal', kind: 'mythic', text: 'When Rascal enters your Stable, you may destroy a Blessing or Curse in any Stable.', copies: 1, character: 'rascal' },
  { id: 'starfall', name: 'Starfall', kind: 'spell', text: "Destroy a unicorn in another player's Stable.", copies: 3, target: 'other-unicorn-destroyable' },
  { id: 'lasso-of-light', name: 'Lasso of Light', kind: 'spell', text: "Steal a unicorn from another player's Stable.", copies: 2, target: 'other-unicorn' },
  { id: 'wishing-well', name: 'Wishing Well', kind: 'spell', text: 'Draw 2 cards.', copies: 3 },
  { id: 'gust-of-wind', name: 'Gust of Wind', kind: 'spell', text: 'Return any card in any Stable to the hand of the player whose Stable it is in. A Foal returns to the Cradle.', copies: 2, target: 'any-stable-card' },
  { id: 'moonlit-swap', name: 'Moonlit Swap', kind: 'spell', text: 'Trade hands with another player.', copies: 1, target: 'other-player' },
  { id: 'second-dawn', name: 'Second Dawn', kind: 'spell', text: 'Take a unicorn card from the discard pile into your hand.', copies: 2, target: 'discard-unicorn' },
  { id: 'cleansing-rain', name: 'Cleansing Rain', kind: 'spell', text: 'Discard every Curse in your Stable.', copies: 2, target: 'self-has-curse' },
  { id: 'butterfingers', name: 'Butterfingers', kind: 'spell', text: 'Each other player discards a random card.', copies: 1, target: 'other-player-with-cards' },
  { id: 'hold-your-horses', name: 'Hold Your Horses', kind: 'instant', text: 'Cancel the card just played. Can be cancelled.', copies: 10 },
  { id: 'final-word', name: 'Final Word', kind: 'instant', text: "Cancel the card just played. Can't be cancelled.", copies: 2 },
  { id: 'golden-horseshoe', name: 'Golden Horseshoe', kind: 'blessing', text: 'At the start of your turn, draw an extra card.', copies: 2 },
  { id: 'twin-gallop', name: 'Twin Gallop', kind: 'blessing', text: 'You may play two cards during your action.', copies: 2 },
  { id: 'starlit-shield', name: 'Starlit Shield', kind: 'blessing', text: "Your unicorns can't be destroyed.", copies: 2 },
  { id: 'bog-chains', name: 'Bog Chains', kind: 'curse', text: "You can't play Instant cards.", copies: 2, target: 'other-player' },
  { id: 'withering-ivy', name: 'Withering Ivy', kind: 'curse', text: 'At the start of your turn, discard a random card.', copies: 2, target: 'other-player' },
  { id: 'lost-horseshoe', name: 'Lost Horseshoe', kind: 'curse', text: 'Your hand limit is 4.', copies: 2, target: 'other-player' },
  { id: 'fog-of-doubt', name: 'Fog of Doubt', kind: 'curse', text: 'You need one more unicorn to win.', copies: 1, target: 'other-player' },
  { id: 'foal-1', name: 'Foal 1', kind: 'foal', text: 'A Foal. When it leaves play it returns to the Cradle.', copies: 0, character: 'foal-1' },
  { id: 'foal-2', name: 'Foal 2', kind: 'foal', text: 'A Foal. When it leaves play it returns to the Cradle.', copies: 0, character: 'foal-2' },
  { id: 'foal-3', name: 'Foal 3', kind: 'foal', text: 'A Foal. When it leaves play it returns to the Cradle.', copies: 0, character: 'foal-3' },
  { id: 'foal-4', name: 'Foal 4', kind: 'foal', text: 'A Foal. When it leaves play it returns to the Cradle.', copies: 0, character: 'foal-4' },
  { id: 'foal-5', name: 'Foal 5', kind: 'foal', text: 'A Foal. When it leaves play it returns to the Cradle.', copies: 0, character: 'foal-5' },
  { id: 'foal-6', name: 'Foal 6', kind: 'foal', text: 'A Foal. When it leaves play it returns to the Cradle.', copies: 0, character: 'foal-6' },
];

export const CARDS = Object.fromEntries(defs.map((d) => [d.id, d])) as Record<CardDefId, CardDef>;

/** The 65-card draw deck, expanded by copies. Foals are not in it. */
export const DECK_LIST: CardDefId[] = defs.flatMap((d) => Array<CardDefId>(d.copies).fill(d.id));

export const FOALS: CardDefId[] = ['foal-1', 'foal-2', 'foal-3', 'foal-4', 'foal-5', 'foal-6'];

export function isUnicornKind(k: CardKind): boolean {
  return k === 'foal' || k === 'unicorn' || k === 'mythic';
}
