import { describe, expect, test } from "bun:test";
import type {
  ChannelRef,
  ChatGateRepo,
  CooldownPolicy,
  CooldownRepo,
  EffectiveChannelConfig,
} from "@bg/core";
import { decide, type GateFacts, type GatePorts } from "./gate.ts";

const NOW = new Date("2026-12-03T00:00:00.000Z");

const TEXT_CHANNEL: ChannelRef = {
  id: "channel-1",
  name: "general",
  kind: "text",
  nsfw: false,
};
const THREAD_CHANNEL: ChannelRef = {
  id: "thread-1",
  name: "帖子",
  kind: "thread",
  parentId: "forum-1",
  categoryId: "category-1",
  nsfw: false,
};

interface FakeState {
  chatEnabled: boolean;
  channelConfig: EffectiveChannelConfig;
  ownerCooldown?: CooldownPolicy;
  ownerBlocked: boolean;
  globalBlacklist: boolean;
  guildBlacklist: boolean;
  cooldownAllowed: boolean;
}

interface Harness {
  ports: GatePorts;
  calls: string[];
  state: FakeState;
  acquired: CooldownPolicy[];
}

function makeHarness(overrides: Partial<FakeState> = {}): Harness {
  const state: FakeState = {
    chatEnabled: true,
    channelConfig: { chatEnabled: true, cooldown: { seconds: 60 } },
    ownerCooldown: undefined,
    ownerBlocked: false,
    globalBlacklist: false,
    guildBlacklist: false,
    cooldownAllowed: true,
    ...overrides,
  };
  const calls: string[] = [];
  const acquired: CooldownPolicy[] = [];

  const gate: ChatGateRepo = {
    async isChatGloballyEnabled() {
      calls.push("isChatGloballyEnabled");
      return state.chatEnabled;
    },
    async getEffectiveChannelConfig() {
      calls.push("getEffectiveChannelConfig");
      return state.channelConfig;
    },
    async getThreadOwnerCooldown() {
      calls.push("getThreadOwnerCooldown");
      return state.ownerCooldown;
    },
    async ownerBlocksThreadReplies() {
      calls.push("ownerBlocksThreadReplies");
      return state.ownerBlocked;
    },
    async isGloballyBlacklisted() {
      calls.push("isGloballyBlacklisted");
      return state.globalBlacklist;
    },
    async isBlacklisted() {
      calls.push("isBlacklisted");
      return state.guildBlacklist;
    },
  };

  const cooldowns: CooldownRepo = {
    async tryAcquire(_userId, _channelId, policy) {
      calls.push("tryAcquire");
      acquired.push(policy);
      return state.cooldownAllowed;
    },
  };

  return {
    ports: { gate, cooldowns, guildAllowlist: [] },
    calls,
    state,
    acquired,
  };
}

function baseFacts(overrides: Partial<GateFacts> = {}): GateFacts {
  return {
    guildId: "guild-1",
    authorId: "user-1",
    authorIsBot: false,
    isDM: false,
    mentionedBot: true,
    channel: TEXT_CHANNEL,
    ...overrides,
  };
}

describe("decide 拒绝分支", () => {
  const cases: Array<{
    name: string;
    facts?: Partial<GateFacts>;
    state?: Partial<FakeState>;
    allowlist?: string[];
    reason: string;
  }> = [
    {
      name: "忽略 bot 作者",
      facts: { authorIsBot: true },
      reason: "bot_author",
    },
    { name: "私信不回复", facts: { isDM: true }, reason: "dm" },
    {
      name: "未被 @ 不回复",
      facts: { mentionedBot: false },
      reason: "not_mentioned",
    },
    {
      name: "服务器不在 allowlist",
      facts: { guildId: "guild-2" },
      allowlist: ["guild-1"],
      reason: "guild_not_allowed",
    },
    {
      name: "非私信但没有服务器上下文",
      facts: { guildId: undefined },
      reason: "no_guild",
    },
    {
      name: "帖主禁止回复其帖子",
      facts: { channel: THREAD_CHANNEL, threadOwnerId: "owner-1" },
      state: { ownerBlocked: true },
      reason: "thread_owner_blocked",
    },
    {
      name: "全局黑名单",
      state: { globalBlacklist: true },
      reason: "globally_blacklisted",
    },
    {
      name: "服务器聊天总开关关闭",
      state: { chatEnabled: false },
      reason: "guild_chat_disabled",
    },
    {
      name: "频道禁用且帖主没有个人冷却",
      state: { channelConfig: { chatEnabled: false, cooldown: { seconds: 60 } } },
      reason: "channel_disabled",
    },
    {
      name: "冷却未放行",
      state: { cooldownAllowed: false },
      reason: "cooldown",
    },
    {
      name: "服务器黑名单（冷却已记录之后）",
      state: { guildBlacklist: true },
      reason: "guild_blacklisted",
    },
  ];

  for (const item of cases) {
    test(item.name, async () => {
      const harness = makeHarness(item.state);
      const decision = await decide(
        baseFacts(item.facts),
        {
          ...harness.ports,
          guildAllowlist: item.allowlist ?? [],
        },
        NOW,
      );

      expect(decision).toEqual({ respond: false, reason: item.reason });
    });
  }
});

describe("decide 放行分支", () => {
  test("普通频道通过并返回频道冷却", async () => {
    const harness = makeHarness({
      channelConfig: { chatEnabled: true, cooldown: { seconds: 42 } },
    });
    const decision = await decide(baseFacts(), harness.ports, NOW);

    expect(decision).toEqual({
      respond: true,
      cooldown: { seconds: 42 },
    });
    expect(harness.acquired).toEqual([{ seconds: 42 }]);
  });

  test("allowlist 包含服务器时放行", async () => {
    const harness = makeHarness();
    const decision = await decide(baseFacts(), {
      ...harness.ports,
      guildAllowlist: ["other", "guild-1"],
    }, NOW);

    expect(decision.respond).toBe(true);
  });
});

describe("帖主通行许可与冷却优先级", () => {
  test("频道禁用但帖主设置了个人冷却 → 放行", async () => {
    const harness = makeHarness({
      channelConfig: { chatEnabled: false, cooldown: { seconds: 60 } },
      ownerCooldown: { seconds: 10 },
    });
    const decision = await decide(
      baseFacts({ channel: THREAD_CHANNEL, threadOwnerId: "owner-1" }),
      harness.ports,
      NOW,
    );

    expect(decision).toEqual({
      respond: true,
      cooldown: { seconds: 10 },
    });
  });

  test("帖子内帖主个人冷却优先于频道冷却", async () => {
    const harness = makeHarness({
      channelConfig: { chatEnabled: true, cooldown: { seconds: 60 } },
      ownerCooldown: { durationSeconds: 30, limit: 2 },
    });
    const decision = await decide(
      baseFacts({ channel: THREAD_CHANNEL, threadOwnerId: "owner-1" }),
      harness.ports,
      NOW,
    );

    expect(decision.respond).toBe(true);
    expect(harness.acquired).toEqual([{ durationSeconds: 30, limit: 2 }]);
  });

  test("非帖子不使用帖主冷却", async () => {
    const harness = makeHarness({
      channelConfig: { chatEnabled: true, cooldown: { seconds: 60 } },
      ownerCooldown: { seconds: 10 },
    });
    await decide(baseFacts(), harness.ports, NOW);

    expect(harness.acquired).toEqual([{ seconds: 60 }]);
  });
});

test("冷却记录发生在服务器黑名单检查之前", async () => {
  const harness = makeHarness({ guildBlacklist: true });
  const decision = await decide(baseFacts(), harness.ports, NOW);

  expect(decision).toEqual({ respond: false, reason: "guild_blacklisted" });
  expect(harness.acquired).toHaveLength(1);
  expect(harness.calls.at(-2)).toBe("tryAcquire");
  expect(harness.calls.at(-1)).toBe("isBlacklisted");
});

test("冷却未放行时不再查服务器黑名单", async () => {
  const harness = makeHarness({ cooldownAllowed: false });
  await decide(baseFacts(), harness.ports, NOW);

  expect(harness.calls).not.toContain("isBlacklisted");
});
