/** 旧 blackjack_service 的纯逻辑：牌组、计分、庄家补牌、结算。牌名沿用旧格式（无空格）。 */

export const SUITS = ["Club", "Diamond", "Heart", "Spade"] as const;
export const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"] as const;

export interface BlackjackGame {
  userId: string;
  betAmount: number;
  gameState: string;
  deck: string[];
  playerHand: string[];
  dealerHand: string[];
}

export interface GameView {
  user_id: string;
  bet_amount: number;
  game_state: string;
  player_hand: string[];
  dealer_hand: string[];
  player_score: number;
  dealer_score: number;
}

export function createDeck(): string[] {
  return SUITS.flatMap((suit) => RANKS.map((rank) => `${suit}${rank}`));
}

export function shuffleDeck(deck: string[], random: () => number): void {
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const swapped = deck[i]!;
    deck[i] = deck[j]!;
    deck[j] = swapped;
  }
}

function deal(deck: string[]): string {
  return deck.pop()!;
}

export function cardValue(card: string): number {
  if (card.endsWith("10")) return 10;
  const rank = card.at(-1)!;
  if (rank === "J" || rank === "Q" || rank === "K") return 10;
  if (rank === "A") return 11;
  return Number(rank);
}

export function handScore(hand: readonly string[]): number {
  let score = 0;
  let aceCount = 0;
  for (const card of hand) {
    if (card === "Hidden") continue;
    score += cardValue(card);
    if (card.includes("A")) aceCount += 1;
  }
  while (score > 21 && aceCount > 0) {
    score -= 10;
    aceCount -= 1;
  }
  return score;
}

export function isSoftHand(hand: readonly string[]): boolean {
  let hardScore = 0;
  let aceCount = 0;
  for (const card of hand) {
    if (card.includes("A")) aceCount += 1;
    else if (card !== "Hidden") hardScore += cardValue(card);
  }
  return aceCount > 0 && handScore(hand) > hardScore + aceCount;
}

/** 玩家回合只亮庄家第一张，第二张用 "Hidden" 占位。 */
export function toDict(game: BlackjackGame): GameView {
  const isPlayerTurn = game.gameState === "player_turn";
  return {
    user_id: game.userId,
    bet_amount: game.betAmount,
    game_state: game.gameState,
    player_hand: game.playerHand,
    dealer_hand: isPlayerTurn ? [game.dealerHand[0]!, "Hidden"] : game.dealerHand,
    player_score: handScore(game.playerHand),
    dealer_score: handScore(isPlayerTurn ? [game.dealerHand[0]!] : game.dealerHand),
  };
}

export function startGame(userId: string, betAmount: number, random: () => number): BlackjackGame {
  const deck = createDeck();
  shuffleDeck(deck, random);

  const playerHand = [deal(deck), deal(deck)];
  const dealerHand = [deal(deck), deal(deck)];
  const playerScore = handScore(playerHand);
  const dealerScore = handScore(dealerHand);

  let gameState = "player_turn";
  if (playerScore === 21) {
    gameState = dealerScore === 21 ? "finished_push" : "finished_blackjack";
  } else if (dealerScore === 21) {
    gameState = "finished_loss";
  }

  return { userId, betAmount, gameState, deck, playerHand, dealerHand };
}

/** 庄家补牌到 17 点（软 17 继续要牌）并结算。 */
export function dealerPlay(game: BlackjackGame): BlackjackGame {
  game.gameState = "dealer_turn";
  let dealerScore = handScore(game.dealerHand);
  while (dealerScore < 17 || (dealerScore === 17 && isSoftHand(game.dealerHand))) {
    game.dealerHand.push(deal(game.deck));
    dealerScore = handScore(game.dealerHand);
  }
  const playerScore = handScore(game.playerHand);
  if (dealerScore > 21 || playerScore > dealerScore) game.gameState = "finished_win";
  else if (dealerScore > playerScore) game.gameState = "finished_loss";
  else game.gameState = "finished_push";
  return game;
}

/** 双倍：下注翻倍、只补一张牌，然后庄家行动（爆牌则不补）。 */
export function doubleDown(game: BlackjackGame, doubleAmount: number): BlackjackGame {
  game.betAmount += doubleAmount;
  game.playerHand.push(deal(game.deck));
  if (handScore(game.playerHand) > 21) {
    game.gameState = "finished_loss";
    return game;
  }
  return dealerPlay(game);
}

/** 旧 route 里的派彩映射：win 2 倍、黑杰克 3:2、平局退本金、输为 0。 */
export function settlement(game: BlackjackGame): { payout: number; reason: string } {
  switch (game.gameState) {
    case "finished_win":
      return { payout: game.betAmount * 2, reason: "21点游戏获胜" };
    case "finished_blackjack":
      return { payout: Math.trunc(game.betAmount * 2.5), reason: "21点游戏Blackjack获胜" };
    case "finished_push":
      return { payout: game.betAmount, reason: "21点游戏平局" };
    default:
      return { payout: 0, reason: "21点游戏结算" };
  }
}
