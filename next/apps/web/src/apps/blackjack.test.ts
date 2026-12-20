import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asc, eq } from "drizzle-orm";
import {
  balances,
  beijingDate,
  blackjackDailyStats,
  blackjackGames,
  closeTestDb,
  configOverrides,
  createTestDb,
  transactions,
  type Db,
} from "@bg/db";
import type { DiscordAuth } from "../discord.ts";
import { createFetchHandler, json, type WebApp } from "../http.ts";
import { createBlackjackApp } from "./blackjack.ts";
import { createDeck } from "./blackjack-engine.ts";

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await closeTestDb(db);
});

const auth: DiscordAuth = {
  tokenRoute: {
    method: "POST",
    path: "/api/token",
    handler: () => json({ access_token: "token" }),
  },
  async user(req) {
    return {
      id: (req.headers.get("authorization") ?? "").replace("Bearer ", ""),
      username: "tester",
      globalName: null,
      avatar: null,
    };
  },
  async nickname() {
    return "tester";
  },
};

interface GameBody {
  success: boolean;
  game: {
    user_id: string;
    bet_amount: number;
    game_state: string;
    player_hand: string[];
    dealer_hand: string[];
    player_score: number;
    dealer_score: number;
  };
  new_balance?: number;
  message?: string;
}

function send(
  app: WebApp,
  path: string,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<Response> {
  const handler = createFetchHandler(app, "/tmp/brain-girl-dist");
  return handler(
    new Request(`http://localhost${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${init.token ?? "u1"}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
}

/**
 * 反向构造 Fisher-Yates 的随机序列：给出想要的整副牌，让注入的 random
 * 恰好洗出它。测试据此固定开局四张牌，而不依赖真实随机。
 */
function riggedDeck(dealt: string[]): () => number {
  const desired = createDeck().filter((card) => !dealt.includes(card));
  desired.push(...dealt.slice().reverse());
  const deck = createDeck();
  const values: number[] = [];
  for (let i = desired.length - 1; i >= 1; i -= 1) {
    const card = desired[i]!;
    const k = deck.indexOf(card);
    values.push((k + 0.5) / (i + 1));
    const swapped = deck[i]!;
    deck[i] = deck[k]!;
    deck[k] = swapped;
  }
  let cursor = 0;
  return () => values[cursor++]!;
}

function appWith(random: () => number): WebApp {
  return createBlackjackApp({ db, auth, random });
}

async function grant(userId: string, amount: number): Promise<void> {
  await db.insert(balances).values({ userId, balance: amount });
}

async function balanceOf(userId: string): Promise<number> {
  const [row] = await db
    .select({ balance: balances.balance })
    .from(balances)
    .where(eq(balances.userId, userId));
  return row?.balance ?? 0;
}

async function seedGame(game: {
  betAmount: number;
  playerHand: string[];
  dealerHand: string[];
  deck: string[];
  gameState?: string;
}): Promise<void> {
  await db.insert(blackjackGames).values({
    userId: "u1",
    betAmount: game.betAmount,
    gameState: game.gameState ?? "player_turn",
    deck: game.deck,
    playerHand: game.playerHand,
    dealerHand: game.dealerHand,
  });
}

async function ledger(): Promise<{ amount: number; reason: string }[]> {
  const rows = await db
    .select({ amount: transactions.amount, reason: transactions.reason })
    .from(transactions)
    .orderBy(asc(transactions.id));
  return rows;
}

async function todayNet(): Promise<number> {
  const [row] = await db
    .select()
    .from(blackjackDailyStats)
    .where(eq(blackjackDailyStats.statDate, beijingDate(new Date())));
  return row?.netWinLoss ?? 0;
}

describe("GET /api/user", () => {
  it("returns the balance and the dealer thresholds from the config override", async () => {
    await grant("u1", 1234);
    await db.insert(configOverrides).values({
      key: "economy.blackjack.config",
      value: { dealer_bet_thresholds: { low: 200, high: 2000 } },
    });

    const res = await send(appWith(Math.random), "/api/user");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user_id: "u1",
      balance: 1234,
      dealer_thresholds: { low: 200, high: 2000 },
    });
  });

  it("falls back to the file defaults without an override", async () => {
    const res = await send(appWith(Math.random), "/api/user");

    expect(await res.json()).toEqual({
      user_id: "u1",
      balance: 0,
      dealer_thresholds: { low: 100, high: 1000 },
    });
  });
});

describe("POST /api/game/start", () => {
  it("deducts the bet, persists the game and hides the dealer's second card", async () => {
    await grant("u1", 500);
    const app = appWith(riggedDeck(["SpadeK", "SpadeQ", "SpadeJ", "Spade10"]));

    const res = await send(app, "/api/game/start", { method: "POST", body: { amount: 100 } });

    expect(res.status).toBe(200);
    const body = (await res.json()) as GameBody;
    expect(body).toEqual({
      success: true,
      game: {
        user_id: "u1",
        bet_amount: 100,
        game_state: "player_turn",
        player_hand: ["SpadeK", "SpadeQ"],
        dealer_hand: ["SpadeJ", "Hidden"],
        player_score: 20,
        dealer_score: 10,
      },
      new_balance: 400,
    });
    expect(await balanceOf("u1")).toBe(400);
    expect(await ledger()).toEqual([{ amount: -100, reason: "21点游戏下注" }]);

    const [row] = await db.select().from(blackjackGames);
    expect(row!.betAmount).toBe(100);
    expect(row!.gameState).toBe("player_turn");
    expect(row!.playerHand).toEqual(["SpadeK", "SpadeQ"]);
    expect(row!.dealerHand).toEqual(["SpadeJ", "Spade10"]);
    expect((row!.deck as string[]).length).toBe(48);
  });

  it("settles an opening blackjack at 3:2 immediately", async () => {
    await grant("u1", 500);
    const app = appWith(riggedDeck(["ClubA", "SpadeK", "SpadeQ", "SpadeJ"]));

    const res = await send(app, "/api/game/start", { method: "POST", body: { amount: 100 } });

    const body = (await res.json()) as GameBody;
    expect(body.game.game_state).toBe("finished_blackjack");
    expect(body.game.player_score).toBe(21);
    expect(body.game.dealer_hand).toEqual(["SpadeQ", "SpadeJ"]);
    expect(body.new_balance).toBe(650);
    expect(await balanceOf("u1")).toBe(650);
    expect(await ledger()).toEqual([
      { amount: -100, reason: "21点游戏下注" },
      { amount: 250, reason: "21点游戏Blackjack获胜" },
    ]);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await todayNet()).toBe(-150);
  });

  it("refunds the bet on an opening push", async () => {
    await grant("u1", 500);
    const app = appWith(riggedDeck(["ClubA", "SpadeK", "DiamondA", "HeartQ"]));

    const res = await send(app, "/api/game/start", { method: "POST", body: { amount: 100 } });

    const body = (await res.json()) as GameBody;
    expect(body.game.game_state).toBe("finished_push");
    expect(body.game.dealer_score).toBe(21);
    expect(body.new_balance).toBe(500);
    expect(await ledger()).toEqual([
      { amount: -100, reason: "21点游戏下注" },
      { amount: 100, reason: "21点游戏平局" },
    ]);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await todayNet()).toBe(0);
  });

  it("rejects a non-positive bet", async () => {
    await grant("u1", 500);

    const res = await send(appWith(Math.random), "/api/game/start", {
      method: "POST",
      body: { amount: 0 },
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "Bet amount must be positive" });
    expect(await balanceOf("u1")).toBe(500);
  });

  it("rejects a bet above the balance and leaves no game behind", async () => {
    await grant("u1", 50);

    const res = await send(appWith(Math.random), "/api/game/start", {
      method: "POST",
      body: { amount: 100 },
    });

    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ detail: "Insufficient funds" });
    expect(await balanceOf("u1")).toBe(50);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await ledger()).toEqual([]);
  });

  it("discards the previous active game without refunding it", async () => {
    await grant("u1", 500);
    await seedGame({
      betAmount: 50,
      playerHand: ["Heart2", "Club3"],
      dealerHand: ["Diamond4", "Spade5"],
      deck: ["Club6"],
    });

    const res = await send(
      appWith(riggedDeck(["SpadeK", "SpadeQ", "SpadeJ", "Spade10"])),
      "/api/game/start",
      { method: "POST", body: { amount: 100 } },
    );

    expect(res.status).toBe(200);
    expect(await balanceOf("u1")).toBe(400);
    expect(await ledger()).toEqual([{ amount: -100, reason: "21点游戏下注" }]);
    expect(await db.select().from(blackjackDailyStats)).toEqual([]);
    const [row] = await db.select().from(blackjackGames);
    expect(row!.betAmount).toBe(100);
    expect(row!.playerHand).toEqual(["SpadeK", "SpadeQ"]);
  });
});

describe("POST /api/game/hit", () => {
  it("deletes the game and pays nothing when the player busts", async () => {
    await grant("u1", 900);
    await seedGame({
      betAmount: 100,
      playerHand: ["Heart10", "Club9"],
      dealerHand: ["Spade10", "Diamond7"],
      deck: ["Club2", "Spade5"],
    });

    const res = await send(appWith(Math.random), "/api/game/hit", { method: "POST" });

    expect(res.status).toBe(200);
    const body = (await res.json()) as GameBody;
    expect(body.game.game_state).toBe("finished_loss");
    expect(body.game.player_hand).toEqual(["Heart10", "Club9", "Spade5"]);
    expect(body.game.dealer_hand).toEqual(["Spade10", "Diamond7"]);
    expect(body.game.player_score).toBe(24);
    expect(body.new_balance).toBe(900);
    expect(await balanceOf("u1")).toBe(900);
    expect(await ledger()).toEqual([]);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await todayNet()).toBe(100);
  });

  it("keeps the game and the dealer's hole card hidden below 21", async () => {
    await seedGame({
      betAmount: 100,
      playerHand: ["Heart10", "Club9"],
      dealerHand: ["Spade10", "Diamond7"],
      deck: ["HeartA"],
    });

    const res = await send(appWith(Math.random), "/api/game/hit", { method: "POST" });

    const body = (await res.json()) as GameBody;
    expect(body.game.game_state).toBe("player_turn");
    expect(body.game.player_score).toBe(20);
    expect(body.game.dealer_hand).toEqual(["Spade10", "Hidden"]);
    expect(body.new_balance).toBeUndefined();
    const [row] = await db.select().from(blackjackGames);
    expect(row!.playerHand).toEqual(["Heart10", "Club9", "HeartA"]);
  });

  it("rejects a hit without an active game", async () => {
    const res = await send(appWith(Math.random), "/api/game/hit", { method: "POST" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "It's not your turn to hit." });
  });
});

describe("POST /api/game/stand", () => {
  it("plays the dealer hand and pays twice the bet on a win", async () => {
    await grant("u1", 900);
    await seedGame({
      betAmount: 100,
      playerHand: ["HeartK", "ClubQ"],
      dealerHand: ["Spade10", "Diamond6"],
      deck: ["Club2"],
    });

    const res = await send(appWith(Math.random), "/api/game/stand", { method: "POST" });

    expect(res.status).toBe(200);
    const body = (await res.json()) as GameBody;
    expect(body.game.game_state).toBe("finished_win");
    expect(body.game.dealer_hand).toEqual(["Spade10", "Diamond6", "Club2"]);
    expect(body.game.dealer_score).toBe(18);
    expect(body.new_balance).toBe(1100);
    expect(await balanceOf("u1")).toBe(1100);
    expect(await ledger()).toEqual([{ amount: 200, reason: "21点游戏获胜" }]);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await todayNet()).toBe(-100);
  });

  it("takes the bet when the dealer is closer to 21", async () => {
    await grant("u1", 900);
    await seedGame({
      betAmount: 100,
      playerHand: ["Heart10", "Club8"],
      dealerHand: ["Spade10", "DiamondK"],
      deck: ["Club5"],
    });

    const res = await send(appWith(Math.random), "/api/game/stand", { method: "POST" });

    const body = (await res.json()) as GameBody;
    expect(body.game.game_state).toBe("finished_loss");
    expect(body.game.dealer_score).toBe(20);
    expect(body.new_balance).toBe(900);
    expect(await ledger()).toEqual([]);
    expect(await todayNet()).toBe(100);
  });

  it("rejects a stand without an active game", async () => {
    const res = await send(appWith(Math.random), "/api/game/stand", { method: "POST" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "No active game found." });
  });
});

describe("POST /api/game/double", () => {
  it("deducts a second bet and settles after one card", async () => {
    await grant("u1", 1000);
    await seedGame({
      betAmount: 100,
      playerHand: ["Heart5", "Club6"],
      dealerHand: ["Spade10", "Diamond7"],
      deck: ["Heart10"],
    });

    const res = await send(appWith(Math.random), "/api/game/double", { method: "POST" });

    expect(res.status).toBe(200);
    const body = (await res.json()) as GameBody;
    expect(body.game.bet_amount).toBe(200);
    expect(body.game.player_hand).toEqual(["Heart5", "Club6", "Heart10"]);
    expect(body.game.player_score).toBe(21);
    expect(body.game.game_state).toBe("finished_win");
    expect(body.new_balance).toBe(1300);
    expect(await ledger()).toEqual([
      { amount: -100, reason: "21点游戏双倍下注" },
      { amount: 400, reason: "21点游戏获胜" },
    ]);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await todayNet()).toBe(-200);
  });

  it("refuses the second bet when the balance is short", async () => {
    await grant("u1", 50);
    await seedGame({
      betAmount: 100,
      playerHand: ["Heart5", "Club6"],
      dealerHand: ["Spade10", "Diamond7"],
      deck: ["Heart10"],
    });

    const res = await send(appWith(Math.random), "/api/game/double", { method: "POST" });

    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ detail: "Insufficient funds to double down." });
    expect(await balanceOf("u1")).toBe(50);
    expect(await ledger()).toEqual([]);
    const [row] = await db.select().from(blackjackGames);
    expect(row!.betAmount).toBe(100);
    expect(row!.gameState).toBe("player_turn");
  });

  it("only allows doubling on the initial two cards", async () => {
    await grant("u1", 500);
    await seedGame({
      betAmount: 100,
      playerHand: ["Heart5", "Club6", "Spade2"],
      dealerHand: ["Spade10", "Diamond7"],
      deck: ["Heart10"],
    });

    const res = await send(appWith(Math.random), "/api/game/double", { method: "POST" });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      detail: "You can only double down on your initial two cards.",
    });
    expect(await ledger()).toEqual([]);
  });
});

describe("POST /api/game/forfeit", () => {
  it("drops the game without refunding and records the bet as house profit", async () => {
    await grant("u1", 900);
    await seedGame({
      betAmount: 100,
      playerHand: ["HeartK", "ClubQ"],
      dealerHand: ["Spade10", "Diamond6"],
      deck: ["Club2"],
    });

    const res = await send(appWith(Math.random), "/api/game/forfeit", { method: "POST" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      message: "Game forfeited successfully.",
    });
    expect(await balanceOf("u1")).toBe(900);
    expect(await ledger()).toEqual([]);
    expect(await db.select().from(blackjackGames)).toEqual([]);
    expect(await todayNet()).toBe(100);
  });

  it("succeeds when there is no active game", async () => {
    const res = await send(appWith(Math.random), "/api/game/forfeit", { method: "POST" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      message: "No active game to forfeit.",
    });
    expect(await db.select().from(blackjackDailyStats)).toEqual([]);
  });
});
