# Starmane — design

Date: 2026-12-18. Status: approved in conversation ("Go with your design"). Items marked **(builder's call)** were decided by Claude while writing this up, not by the owner.

## Intent

An online card game that friends play together, with the play style of Unstable Unicorns (collect unicorns in your Stable, wreck other players' Stables, cancel each other's plays), presented as a premium, cinematic 3D fantasy world in the browser. The owner's brief (their section 22) asks for AAA-level polish: a floating magical kingdom, a carved wood-and-gold table, real 3D cards that rise into a cinematic close-up when played, a distinct animation for every card category, characterful animated 3D unicorns, emotes, a cinematic victory, graphics presets, and authoritative online multiplayer.

"A very good game that can be played together" is the bar: it must be fun and correct first, beautiful second, and never let visuals break play.

## Goals

- 2–6 players online, joining a room with a short code. Bots can fill empty seats.
- Complete, correct rules with an authoritative server. Clients only render confirmed events. Hands stay private.
- 3D world, table, cards and unicorns as described in the brief, with a distinct presentation per card category.
- Cinematic card-play sequence (the brief's 12 steps), with a setting to shorten or turn it off.
- Graphics presets Low / Medium / High / Ultra, auto-recommended per device; reduced-motion support.
- Emotes and quick reactions, separate from rules.
- Cinematic victory with match statistics, rematch and back-to-lobby.
- Screenshots of main menu, lobby, gameplay, card presentation, unicorn summoning and victory, reviewed and refined.

## Non-goals (for now)

- Accounts, saved profiles, matchmaking with strangers, spectators, persistence across server restarts.
- Sound and music (not in the brief; can be added later).
- Phone-portrait layout. Desktop and landscape tablets are the target; phones get the Low preset and should work but are not tuned.

## Anti-goals (failure even if it "works")

- Any copy of Unstable Unicorns' name, card names, card text, characters, art or look. Mechanics only. The owner asked for "exactly like the real one"; Claude declined that part, and the brief's own section A asks for a distinct identity.
- Animations deciding game outcomes, or clients disagreeing about the state.
- Effects that make card text hard to read, or that drop a capable desktop well below 60 FPS.
- A flat-card tabletop with a 3D background pasted behind it.

## Constraints

- Browser, WebGL 2. Three.js + React Three Fiber + Drei (owner's choice). Postprocessing via `@react-three/postprocessing`.
- No external art assets exist. Unicorns, environment and card art are built in code (procedural geometry, shaders, canvas-drawn textures). Characters will be stylized, not film-quality fur.
- claude.ai artifact pages cannot keep hands private (their live channel broadcasts everything), so online play needs a real Node server. Vercel cannot host a long-lived WebSocket server. The game is built host-agnostic: one Node process serves the built client and the WebSocket on one port, deployable to any Node host (Render, Fly.io, Railway and similar). Which host is the owner's decision, needed only at deploy time.
- Code lives in its own folder, `starmane/`, in the owner's skills repo.

## Approaches considered

1. **Host-browser authority over a claude.ai page's live channel.** No server to run, but every message reaches every player, so hands cannot be private, and the game ends if the host leaves. Fails section K. Rejected.
2. **Dedicated Node server with a shared rules engine (chosen).** One TypeScript rules engine used by the server (authority) and tests; the server sends each player a filtered view and event stream. Needs a Node host, but meets every requirement and is testable locally with several browsers.
3. **A game-server framework (Colyseus, boardgame.io).** Faster lobbies, but their state-sync models fight the "events drive presentation, private info filtered per player" design, and add a dependency to learn and work around. A plain `ws` server is small. Rejected **(builder's call)**.

## The game: rules

Name: **Starmane** (working title). Tone: a dusk-lit sky kingdom; warm, whimsical, premium.

### Components

- **Cradle**: 6 Foals, one per seat, kept outside the deck.
- **Deck**: 65 cards (list below). **Discard pile.**
- Each player: **hand** (private) and **Stable** (public): unicorns, Blessings and Curses.

### Setup

Shuffle the deck. Each player gets a Foal in their Stable and 5 cards. A random player goes first.

### Turn

1. **Start of turn**: resolve start-of-turn effects in the active player's Stable (Blessings, Curses, Mythic unicorns), in the order they entered.
2. **Draw** 1 card.
3. **Action**: play 1 card from hand (2 with Twin Gallop), or draw 1 card instead.
4. **End of turn**: discard down to the hand limit (7 unless changed), choosing which.

### Card types

| Type | Where it goes | Notes |
|---|---|---|
| Foal | own Stable | Counts as a unicorn. When it leaves play it returns to the Cradle, not the discard. |
| Unicorn | own Stable | No ability. |
| Mythic unicorn | own Stable | Has an ability. |
| Spell | resolves, then discard | One-time effect. |
| Blessing | own Stable | Ongoing help. |
| Curse | another player's Stable | Ongoing harm. |
| Instant | response only | Played into a response window. |

A Spell, Curse or Blessing can only be played if it has a legal target or outcome (no dead plays). A Mythic unicorn can always be played; if its ability has nothing to act on, the ability does nothing. With Twin Gallop, the second card is played after the first has fully resolved; "draw instead" is only allowed before any card is played that action.

### Responses (the cancel chain)

When a player plays any non-Instant card, a **response window** opens for every other player (7 s). A player may play **Hold Your Horses** (cancel) or **Final Word** (cancel that cannot itself be cancelled). After each response the window reopens for everyone except the player who just responded, timer reset. The window closes when every eligible player has passed or the timer runs out. Final Word closes the window immediately.

Resolution, top of the chain down: the top response is effective; each response cancels the item beneath it if it is effective; an item cancelled by an effective response is not effective. The original card resolves only if it is not cancelled. Every cancelled card and every response goes to the discard pile.

### Winning

7 unicorns in your Stable with 2–3 players, 6 with 4–5 players, 5 with six players; Fog of Doubt adds one for its holder. Win is checked after each effect finishes resolving; the game ends as soon as a check passes, after the current resolution completes. When the deck is empty, the discard pile is shuffled into a new deck. If both are empty when a draw is needed, the game ends and the player with the most unicorns wins (ties share the win).

### Timers (online fairness)

- Turn: 75 s, then the server draws for the player (if they had not acted) and ends the turn, discarding at random if needed.
- Choices (targets, discards): 30 s, then a random legal choice.
- Disconnected players keep their seat; their timers run, so a game never stalls.

### Card list (65 in deck + 6 Foals) **(builder's call: names, effects, counts)**

Foals (Cradle, 6): one per seat, each with its own mane style and seat colour.

Unicorns, no ability (6 characters × 3 copies = 18):
- **Bramble**: stocky woodland unicorn, branching horn, leafy mane.
- **Cinder**: slender ember unicorn, flame mane, obsidian horn.
- **Tidewhisk**: sea unicorn, fin-like mane, spiral shell horn.
- **Dunemist**: long-legged desert unicorn, scarf and gold bangles.
- **Pebble**: round, stone-grey, mossy spots, stubby horn.
- **Frostfern**: icy unicorn, crystal horn, frosted fringe.

Mythic unicorns (6 × 1 = 6):
- **Lumen** (glowing starlight body): when Lumen enters your Stable, draw 2 cards.
- **Thornback** (armoured, spiked): Thornback can't be destroyed.
- **Whisperwing** (winged): at the start of your turn, you may move a Curse from your Stable to another player's Stable.
- **Duchess Gilda** (golden crown, regal): when she enters your Stable, take a random card from another player's hand.
- **Moonsong** (night-blue, lyre-shaped horn): when Moonsong enters your Stable, take a unicorn card from the discard pile into your hand.
- **Rascal** (patchwork trickster with a bandana): when Rascal enters your Stable, you may destroy a Blessing or Curse in any Stable.

Spells (16):
- **Starfall** ×3: destroy a unicorn in another player's Stable.
- **Lasso of Light** ×2: steal a unicorn from another player's Stable.
- **Wishing Well** ×3: draw 2 cards.
- **Gust of Wind** ×2: return any card in any Stable to the hand of the player whose Stable it is in (a Foal returns to the Cradle).
- **Moonlit Swap** ×1: trade hands with another player.
- **Second Dawn** ×2: take a unicorn card from the discard pile into your hand.
- **Cleansing Rain** ×2: discard every Curse in your Stable.
- **Butterfingers** ×1: each other player discards a random card.

Instants (12):
- **Hold Your Horses** ×10: cancel the card just played. Can be cancelled.
- **Final Word** ×2: cancel the card just played. Can't be cancelled.

Blessings (6):
- **Golden Horseshoe** ×2: at the start of your turn, draw an extra card.
- **Twin Gallop** ×2: you may play two cards during your action.
- **Starlit Shield** ×2: your unicorns can't be destroyed.

Curses (7):
- **Bog Chains** ×2: you can't play Instant cards.
- **Withering Ivy** ×2: at the start of your turn, discard a random card.
- **Lost Horseshoe** ×2: your hand limit is 4.
- **Fog of Doubt** ×1: you need one more unicorn to win.

## Architecture

```
starmane/
  src/shared/   rules engine (pure TS): cards, state, actions, events, per-player views
  src/server/   Node ws server: rooms, timers, bots, authority, static file serving
  src/client/   React + R3F app: screens, 3D world, presentation queue, settings
  tests/        vitest (engine, server); e2e/ Playwright (multi-browser play + screenshots)
```

- **Engine**: `apply(state, action, rng) -> { state, events }`. Pure and deterministic given a seeded RNG. Actions are validated; illegal actions are rejected with a reason. Pending decisions (targets, discards, responses) live in state as a `prompt` addressed to a player.
- **Views**: `viewFor(state, playerId)` hides other hands (counts only) and the deck order. Events are filtered the same way (a drawn card's identity goes only to the drawer).
- **Server**: rooms keyed by a 4-letter code; seats with name, avatar and colour; host starts, adds bots, offers rematch. Owns all timers. Sends `{seq, events, view}` per player after each accepted action. Reconnect with a seat token: full view, no replay.
- **Client**: holds the latest confirmed view. A presentation queue plays events in order as timelines (GSAP for camera, cards and UI; per-frame procedural animation for unicorns). If the queue lags (tab hidden, backlog over a few events), it skips to the latest view. Input is only accepted for the prompt the latest view addresses to this player.
- **Emotes**: relayed by the server, rate-limited, never touch game state.

## Presentation

- **World**: floating island at dusk; crystal spires and a small castle; waterfalls spilling off the edges; drifting clouds; distant floating islands (instanced); motes of light (GPU particles); glowing crystals. Procedural, no downloaded textures or HDRIs; lighting from Drei Lightformer environment.
- **Table**: carved walnut with a gold rim and gemstones, sitting in an open-air pavilion. Each seat's Stable is a raised dais with its seat gem colour (ruby, sapphire, emerald, amethyst, topaz, rose quartz) and a matching banner.
- **Cards**: extruded rounded-rectangle meshes with real thickness and bevel; front and back faces drawn to high-resolution canvas textures (art, name, type, effect text); gold-foil frames; holographic shader on Mythic unicorns and Final Word.
- **Card play**: the brief's 12 steps (separate from hand, neighbours part, rise, camera move, turn to face, scale up, light, art focus, name-and-effect panel, ability, return). Depth of field only during the close-up.
- **Per category**: Unicorn (portal opens, unicorn leaps out and trots to its Stable), Spell (a visual matching its real effect: a falling star, a lasso of light, a gust, and so on), Blessing (golden ring rises around the Stable), Curse (dark-green thorny burst, banner dims, notice explains the consequence), Instant (pause, spotlight on the responder, response card slams in, chain shown as stacked cards).
- **Unicorns**: each character built from its own shapes and proportions with unique accessories; idle, entrance, reaction (hit, stolen, cancelled) and victory animations.
- **Victory**: input stops on the server's game-over event; camera flies to the winner's Stable; unicorns light up and rear; star-burst; name and final Stable; stats (turns, cards played, unicorns destroyed and stolen, cancels); Rematch and Lobby buttons.
- **UI look** **(builder's call)**: type set in Fraunces (display, card names) and Alegreya Sans (UI, card text), self-hosted; dusk palette (deep teal sky, apricot horizon, walnut, gold, seat gems); layered glass panels used sparingly.
- **Settings**: graphics preset (auto-recommended from GPU and a short frame-time probe; Ultra never forced), cinematic camera (full / short / off), reduced motion (follows the OS setting by default), particle density.

## Delivery stages

1. Rules engine with tests, server, bots, and a playable online game on a plain 3D table.
2. 3D cards and the cinematic card presentation, per-category effects.
3. Unicorn character library and animations.
4. World, table finish, victory, menus, settings, performance presets; screenshot review and refinement.

## Left to the builder

Exact animation timings, shader details, particle counts per preset, bot strategy (should play sensibly: target leaders, cancel big plays), the deploy host (owner decides at deploy time).
