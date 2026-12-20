import { expect, test } from "bun:test";
import type { ChatGateRepo, CooldownRepo } from "@bg/core";
import { decide, type GateFacts, type GatePorts } from "./gate.ts";

function makePorts(muted: boolean) {
  const calls: string[] = [];
  const gate: ChatGateRepo = {
    async isChatGloballyEnabled() {
      return true;
    },
    async getEffectiveChannelConfig() {
      return { chatEnabled: true, cooldown: {} };
    },
    async getThreadOwnerCooldown() {
      return undefined;
    },
    async ownerBlocksThreadReplies() {
      return false;
    },
    async isGloballyBlacklisted() {
      return false;
    },
    async isBlacklisted() {
      return false;
    },
  };
  const cooldowns: CooldownRepo = {
    async tryAcquire() {
      calls.push("tryAcquire");
      return true;
    },
  };
  const ports: GatePorts = {
    gate,
    cooldowns,
    guildAllowlist: [],
    mutes: {
      async isChannelMuted() {
        calls.push("isChannelMuted");
        return muted;
      },
    },
  };
  return { ports, calls };
}

function facts(overrides: Partial<GateFacts> = {}): GateFacts {
  return {
    guildId: "g1",
    authorId: "u1",
    authorIsBot: false,
    isDM: false,
    mentionedBot: true,
    channel: { id: "c1", name: "闲聊", kind: "text", nsfw: false },
    ...overrides,
  };
}

const NOW = new Date("2026-12-07T00:00:00Z");

test("禁言频道在记录冷却前直接跳过", async () => {
  const { ports, calls } = makePorts(true);
  const decision = await decide(facts(), ports, NOW);

  expect(decision).toEqual({ respond: false, reason: "channel_muted" });
  expect(calls).toEqual(["isChannelMuted"]);
});

test("帖子不受父频道禁言影响", async () => {
  const { ports, calls } = makePorts(true);
  const decision = await decide(
    facts({
      channel: {
        id: "thread-1",
        name: "帖子",
        kind: "thread",
        parentId: "c1",
        nsfw: false,
      },
    }),
    ports,
    NOW,
  );

  expect(decision.respond).toBe(true);
  expect(calls).toEqual(["tryAcquire"]);
});
