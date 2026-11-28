import { bagTotal, type DevCard, type ResourceBag } from './types';
import { publicPoints, totalPoints, type GameState, type PlayerState } from './rules';

export interface PlayerView {
  id: number;
  resourceCount: number;
  devCardCount: number;
  knightsPlayed: number;
  roadsLeft: number;
  settlementsLeft: number;
  citiesLeft: number;
  publicPoints: number;
  /** Only present for the viewing player (or everyone once the game is over). */
  resources?: ResourceBag;
  devCards?: DevCard[];
  newDevCards?: DevCard[];
  totalPoints?: number;
}

export type GameView = Omit<GameState, 'players' | 'devDeck' | 'rng' | 'diceDeck' | 'bank'> & {
  players: PlayerView[];
  /** Null while the game is set to keep the bank's card counts hidden. */
  bank: ResourceBag | null;
  devDeckCount: number | null;
  viewer: number | null;
};

export interface ViewOptions {
  /** Keep the number of cards left in the bank and the development deck secret until the game ends. */
  hideBank?: boolean;
}

/**
 * What one player is allowed to see: their own hand, and only card counts for
 * everyone else. Pass null for a spectator. Never send a full GameState to a
 * browser.
 */
export function viewFor(state: GameState, viewer: number | null, options: ViewOptions = {}): GameView {
  const { players, devDeck, rng: _rng, diceDeck: _diceDeck, bank, ...shared } = state;
  const hideBank = options.hideBank === true && state.phase !== 'gameOver';
  const reveal = (p: PlayerState) => p.id === viewer || state.phase === 'gameOver';
  return {
    ...shared,
    viewer,
    bank: hideBank ? null : bank,
    devDeckCount: hideBank ? null : devDeck.length,
    players: players.map((p) => ({
      id: p.id,
      resourceCount: bagTotal(p.resources),
      devCardCount: p.devCards.length + p.newDevCards.length,
      knightsPlayed: p.knightsPlayed,
      roadsLeft: p.roadsLeft,
      settlementsLeft: p.settlementsLeft,
      citiesLeft: p.citiesLeft,
      publicPoints: publicPoints(state, p.id),
      ...(reveal(p)
        ? {
            resources: { ...p.resources },
            devCards: [...p.devCards],
            newDevCards: [...p.newDevCards],
            totalPoints: totalPoints(state, p.id),
          }
        : {}),
    })),
  };
}
