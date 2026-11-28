import { RESOURCES, bankRatio, isOpenOffer, type Action, type GameState, type ResourceBag } from '@hexsettle/engine';

/** "2 wood and 1 ore" */
function listBag(bag: ResourceBag): string {
  const parts = RESOURCES.filter((r) => bag[r] > 0).map((r) => `${bag[r]} ${r}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? 'nothing');
}

/**
 * Public log lines for an action. Nothing here may reveal a hidden card: say
 * that something was stolen or bought, never what it was.
 */
export function describe(before: GameState, after: GameState, action: Action, name: (seat: number) => string): string[] {
  const who = name(action.player);
  const lines: string[] = [];
  switch (action.type) {
    case 'placeSettlement':
      lines.push(`${who} built a settlement`);
      break;
    case 'placeRoad':
      lines.push(`${who} built a road`);
      break;
    case 'takeBackSettlement':
      lines.push(`${who} picked the settlement back up to move it`);
      break;
    case 'buildCity':
      lines.push(`${who} upgraded to a city`);
      break;
    case 'rollDice': {
      const [a, b] = after.dice!;
      lines.push(`${who} rolled ${a + b}`);
      break;
    }
    case 'discard':
      lines.push(`${who} discarded ${before.pendingDiscards[action.player]} cards`);
      break;
    case 'moveRobber':
      lines.push(
        action.victim === undefined
          ? `${who} moved the robber`
          : `${who} moved the robber and stole a card from ${name(action.victim)}`,
      );
      break;
    case 'buyDevCard':
      lines.push(`${who} bought a development card`);
      break;
    case 'playKnight':
      lines.push(`${who} played a knight`);
      break;
    case 'playRoadBuilding':
      lines.push(`${who} played road building`);
      break;
    case 'playYearOfPlenty':
      lines.push(`${who} took ${action.resources.join(' and ')} from the bank`);
      break;
    case 'playMonopoly': {
      const gained =
        after.players[action.player].resources[action.resource] -
        before.players[action.player].resources[action.resource];
      lines.push(`${who} claimed all the ${action.resource} (${gained} cards)`);
      break;
    }
    case 'bankTrade':
      lines.push(`${who} traded ${bankRatio(before, action.player, action.give)} ${action.give} for 1 ${action.want}`);
      break;
    case 'offerTrade': {
      const trade = after.trade!;
      const to = trade.to ? ` to ${trade.to.map(name).join(', ')}` : '';
      const side = (bag: ResourceBag) => (RESOURCES.some((r) => bag[r] > 0) ? listBag(bag) : 'anything');
      lines.push(`${who} offers ${side(trade.give)} for ${side(trade.want)}${to}`);
      break;
    }
    case 'counterTrade': {
      const terms = after.trade!.counters[action.player];
      lines.push(`${who} ${isOpenOffer(after.trade!) ? 'answers' : 'counters'}, offering ${listBag(terms.want)} for ${listBag(terms.give)}`);
      break;
    }
    case 'confirmTrade': {
      const trade = before.trade!.counters[action.with] ?? before.trade!;
      lines.push(`${who} traded ${listBag(trade.give)} for ${listBag(trade.want)} with ${name(action.with)}`);
      break;
    }
    default:
      break;
  }

  if (after.longestRoad.owner !== before.longestRoad.owner) {
    lines.push(
      after.longestRoad.owner === null
        ? 'Nobody holds the longest road now'
        : `${name(after.longestRoad.owner)} now has the longest road`,
    );
  }
  if (after.largestArmy.owner !== before.largestArmy.owner && after.largestArmy.owner !== null) {
    lines.push(`${name(after.largestArmy.owner)} now has the largest army`);
  }
  if (after.winner !== null && before.winner === null) lines.push(`${name(after.winner)} wins the game!`);
  return lines;
}
