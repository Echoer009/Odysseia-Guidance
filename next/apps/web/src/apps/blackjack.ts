import { eq, sql } from "drizzle-orm";
import {
  beijingDate,
  blackjackDailyStats,
  blackjackGames,
  createSettingsRepo,
  lockUser,
  postBalance,
  readBalance,
  type Db,
  type DbTx,
} from "@bg/db";
import type { DiscordAuth } from "../discord.ts";
import { HttpError, json, readJson, type WebApp } from "../http.ts";
import {
  dealerPlay,
  doubleDown,
  handScore,
  settlement,
  startGame,
  toDict,
  type BlackjackGame,
} from "./blackjack-engine.ts";

const CONFIG_KEY = "economy.blackjack.config";
/** 旧 blackjack_config.DEALER_BET_THRESHOLDS，配置覆盖缺省时用它 */
const DEFAULT_DEALER_THRESHOLDS = { low: 100, high: 1000 };

interface BlackjackConfig {
  dealer_bet_thresholds?: { low: number; high: number };
}

export interface BlackjackDeps {
  db: Db;
  auth: DiscordAuth;
  random?: () => number;
}

function fromRow(row: {
  userId: string;
  betAmount: number;
  gameState: unknown;
  deck: unknown;
  playerHand: unknown;
  dealerHand: unknown;
}): BlackjackGame {
  return {
    userId: row.userId,
    betAmount: row.betAmount,
    gameState: row.gameState as string,
    deck: row.deck as string[],
    playerHand: row.playerHand as string[],
    dealerHand: row.dealerHand as string[],
  };
}

async function loadGame(tx: DbTx, userId: string): Promise<BlackjackGame | undefined> {
  const [row] = await tx
    .select()
    .from(blackjackGames)
    .where(eq(blackjackGames.userId, userId))
    .limit(1);
  return row ? fromRow(row) : undefined;
}

async function saveGame(tx: DbTx, game: BlackjackGame): Promise<void> {
  await tx
    .insert(blackjackGames)
    .values({
      userId: game.userId,
      betAmount: game.betAmount,
      gameState: game.gameState,
      deck: game.deck,
      playerHand: game.playerHand,
      dealerHand: game.dealerHand,
    })
    .onConflictDoUpdate({
      target: blackjackGames.userId,
      set: {
        betAmount: game.betAmount,
        gameState: game.gameState,
        deck: game.deck,
        playerHand: game.playerHand,
        dealerHand: game.dealerHand,
      },
    });
}

async function deleteGame(tx: DbTx, userId: string): Promise<void> {
  await tx.delete(blackjackGames).where(eq(blackjackGames.userId, userId));
}

/** 旧 _record_game_result：AI 净盈利 = 赌注 - 派彩，玩家赢钱时记为负。 */
async function recordNetWinLoss(
  tx: DbTx,
  now: Date,
  betAmount: number,
  payout: number,
): Promise<void> {
  const netWinLoss = betAmount - payout;
  await tx
    .insert(blackjackDailyStats)
    .values({ statDate: beijingDate(now), netWinLoss })
    .onConflictDoUpdate({
      target: blackjackDailyStats.statDate,
      set: { netWinLoss: sql`${blackjackDailyStats.netWinLoss} + ${netWinLoss}` },
    });
}

export function createBlackjackApp(deps: BlackjackDeps): WebApp {
  const random = deps.random ?? Math.random;
  const settings = createSettingsRepo(deps.db);

  return {
    name: "blackjack",
    port: 8000,
    routes: [
      deps.auth.tokenRoute,
      {
        method: "GET",
        path: "/api/user",
        async handler(req) {
          const user = await deps.auth.user(req);
          const balance = await readBalance(deps.db, user.id);
          const config = await settings.getOverride<BlackjackConfig>(CONFIG_KEY);
          return json({
            user_id: user.id,
            balance,
            dealer_thresholds:
              config?.dealer_bet_thresholds ?? DEFAULT_DEALER_THRESHOLDS,
          });
        },
      },
      {
        method: "POST",
        path: "/api/game/start",
        async handler(req) {
          const user = await deps.auth.user(req);
          const { amount } = await readJson<{ amount?: unknown }>(req);
          if (typeof amount !== "number" || !Number.isInteger(amount)) {
            throw new HttpError(422, "Bet amount must be an integer");
          }
          if (amount <= 0) throw new HttpError(400, "Bet amount must be positive");

          const now = new Date();
          const { game, newBalance } = await deps.db.transaction(async (tx) => {
            await lockUser(tx, user.id);
            // 旧代码开局时直接丢弃未完成牌局，赌注不退也不计入日报
            await deleteGame(tx, user.id);

            if ((await readBalance(tx, user.id)) < amount) {
              throw new HttpError(402, "Insufficient funds");
            }
            let balance = (
              await postBalance(tx, user.id, -amount, "21点游戏下注", now)
            ).balance;

            const game = startGame(user.id, amount, random);
            await saveGame(tx, game);

            if (game.gameState.startsWith("finished")) {
              const { payout, reason } = settlement(game);
              if (payout > 0) {
                balance = (await postBalance(tx, user.id, payout, reason, now)).balance;
              }
              await deleteGame(tx, user.id);
              await recordNetWinLoss(tx, now, game.betAmount, payout);
            }
            return { game, newBalance: balance };
          });

          return json({ success: true, game: toDict(game), new_balance: newBalance });
        },
      },
      {
        method: "POST",
        path: "/api/game/forfeit",
        async handler(req) {
          const user = await deps.auth.user(req);
          const now = new Date();
          const forfeited = await deps.db.transaction(async (tx) => {
            await lockUser(tx, user.id);
            const game = await loadGame(tx, user.id);
            if (!game) return false;
            await deleteGame(tx, user.id);
            await recordNetWinLoss(tx, now, game.betAmount, 0);
            return true;
          });

          return json({
            success: true,
            message: forfeited
              ? "Game forfeited successfully."
              : "No active game to forfeit.",
          });
        },
      },
      {
        method: "POST",
        path: "/api/game/double",
        async handler(req) {
          const user = await deps.auth.user(req);
          const now = new Date();
          const { game, newBalance } = await deps.db.transaction(async (tx) => {
            await lockUser(tx, user.id);
            const game = await loadGame(tx, user.id);
            if (!game) {
              throw new HttpError(400, "No active game to double down on.");
            }
            if (game.playerHand.length !== 2) {
              throw new HttpError(
                409,
                "You can only double down on your initial two cards.",
              );
            }
            if (game.gameState !== "player_turn") {
              throw new HttpError(400, "It's not your turn to double down.");
            }

            const doubleAmount = game.betAmount;
            if ((await readBalance(tx, user.id)) < doubleAmount) {
              throw new HttpError(402, "Insufficient funds to double down.");
            }
            let balance = (
              await postBalance(tx, user.id, -doubleAmount, "21点游戏双倍下注", now)
            ).balance;

            doubleDown(game, doubleAmount);
            const { payout, reason } = settlement(game);
            if (payout > 0) {
              balance = (await postBalance(tx, user.id, payout, reason, now)).balance;
            }
            await deleteGame(tx, user.id);
            await recordNetWinLoss(tx, now, game.betAmount, payout);
            return { game, newBalance: balance };
          });

          return json({ success: true, game: toDict(game), new_balance: newBalance });
        },
      },
      {
        method: "POST",
        path: "/api/game/hit",
        async handler(req) {
          const user = await deps.auth.user(req);
          const now = new Date();
          const { game, newBalance } = await deps.db.transaction(async (tx) => {
            await lockUser(tx, user.id);
            const game = await loadGame(tx, user.id);
            if (!game || game.gameState !== "player_turn") {
              throw new HttpError(400, "It's not your turn to hit.");
            }

            game.playerHand.push(game.deck.pop()!);
            if (handScore(game.playerHand) > 21) {
              game.gameState = "finished_loss";
              await deleteGame(tx, user.id);
              await recordNetWinLoss(tx, now, game.betAmount, 0);
              return { game, newBalance: await readBalance(tx, user.id) };
            }
            await saveGame(tx, game);
            return { game, newBalance: null };
          });

          return json(
            newBalance === null
              ? { success: true, game: toDict(game) }
              : { success: true, game: toDict(game), new_balance: newBalance },
          );
        },
      },
      {
        method: "POST",
        path: "/api/game/stand",
        async handler(req) {
          const user = await deps.auth.user(req);
          const now = new Date();
          const { game, newBalance } = await deps.db.transaction(async (tx) => {
            await lockUser(tx, user.id);
            const game = await loadGame(tx, user.id);
            if (!game) throw new HttpError(400, "No active game found.");
            if (game.gameState !== "player_turn") {
              throw new HttpError(400, "It's not your turn to stand.");
            }

            dealerPlay(game);
            const { payout, reason } = settlement(game);
            let balance = await readBalance(tx, user.id);
            if (payout > 0) {
              balance = (await postBalance(tx, user.id, payout, reason, now)).balance;
            }
            await deleteGame(tx, user.id);
            await recordNetWinLoss(tx, now, game.betAmount, payout);
            return { game, newBalance: balance };
          });

          return json({ success: true, game: toDict(game), new_balance: newBalance });
        },
      },
    ],
  };
}
