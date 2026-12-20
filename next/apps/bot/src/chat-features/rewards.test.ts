import { describe, expect, test } from "bun:test";
import type { AnyThreadChannel, Message } from "discord.js";
import type { EconomyService } from "@bg/economy";
import { createRewards } from "./rewards.ts";

interface MessageFields {
  authorId?: string;
  bot?: boolean;
  guild?: boolean;
}

function makeMessage(fields: MessageFields = {}): Message {
  const message = {
    author: { id: fields.authorId ?? "u1", bot: fields.bot ?? false },
    inGuild: () => fields.guild ?? true,
  };
  return message as unknown as Message;
}

interface ThreadFields {
  guildId?: string;
  parentName?: string;
  ownerId?: string | null;
  botUserId?: string;
}

function makeThread(fields: ThreadFields = {}): AnyThreadChannel {
  const thread = {
    guildId: fields.guildId ?? "g1",
    ownerId: fields.ownerId === undefined ? "owner-1" : fields.ownerId,
    parent: { name: fields.parentName ?? "公告" },
    client: { user: { id: fields.botUserId ?? "bot-1" } },
  };
  return thread as unknown as AnyThreadChannel;
}

function makeEconomy() {
  const dailyCalls: { userId: string; now: Date }[] = [];
  const forumCalls: { userId: string; channelName: string; now: Date }[] = [];
  const economy: Pick<EconomyService, "rewards"> = {
    rewards: {
      async dailyMessage(userId, now) {
        dailyCalls.push({ userId, now });
        return true;
      },
      async forumPost(userId, channelName, now) {
        forumCalls.push({ userId, channelName, now });
        return 200;
      },
    },
  };
  return { economy, dailyCalls, forumCalls };
}

describe("每日发言奖励", () => {
  test("非 bot 的服务器消息按作者与当前时间发奖", async () => {
    const { economy, dailyCalls } = makeEconomy();
    const rewards = createRewards({ economy, guildIds: [] });

    await rewards.feature.onMessage!(makeMessage());

    expect(dailyCalls).toHaveLength(1);
    expect(dailyCalls[0]!.userId).toBe("u1");
    expect(dailyCalls[0]!.now).toBeInstanceOf(Date);
  });

  test("bot 消息与私信都不发奖", async () => {
    const { economy, dailyCalls } = makeEconomy();
    const rewards = createRewards({ economy, guildIds: [] });

    await rewards.feature.onMessage!(makeMessage({ bot: true }));
    await rewards.feature.onMessage!(makeMessage({ guild: false }));

    expect(dailyCalls).toEqual([]);
  });
});

describe("发帖奖励", () => {
  test("白名单服务器的新帖奖励帖主，频道名进入流水原因", async () => {
    const { economy, forumCalls } = makeEconomy();
    const rewards = createRewards({
      economy,
      guildIds: ["g1"],
    });

    await rewards.onThreadCreate(makeThread());

    expect(forumCalls).toHaveLength(1);
    expect(forumCalls[0]!.userId).toBe("owner-1");
    expect(forumCalls[0]!.channelName).toBe("公告");
    expect(forumCalls[0]!.now).toBeInstanceOf(Date);
  });

  test("非白名单服务器、无帖主与 bot 自己的帖子都不发", async () => {
    const { economy, forumCalls } = makeEconomy();
    const rewards = createRewards({
      economy,
      guildIds: ["g1"],
    });

    await rewards.onThreadCreate(makeThread({ guildId: "g2" }));
    await rewards.onThreadCreate(makeThread({ ownerId: null }));
    await rewards.onThreadCreate(makeThread({ ownerId: "bot-1" }));

    expect(forumCalls).toEqual([]);
  });
});
