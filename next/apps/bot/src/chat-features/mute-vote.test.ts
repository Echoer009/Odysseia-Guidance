import { describe, expect, test } from "bun:test";
import { Events, type Client, type MessageComponentInteraction } from "discord.js";
import { createMuteVote, MUTE_VOTE_CONFIG } from "./mute-vote.ts";

function makeRepo(muted = false) {
  const mutedChannels: { channelId: string; minutes: number }[] = [];
  return {
    mutedChannels,
    repo: {
      async isChannelMuted() {
        return muted;
      },
      async muteChannel(channelId: string, minutes: number) {
        mutedChannels.push({ channelId, minutes });
      },
    },
  };
}

function makeInteraction(options: { unrestricted?: boolean; thread?: boolean } = {}) {
  const replies: { content?: string; embeds?: unknown[]; ephemeral?: boolean }[] = [];
  const interaction = {
    channelId: options.unrestricted ? "exempt" : "channel-1",
    channel: { isThread: () => options.thread ?? false },
    user: { toString: () => "<@user-1>" },
    async reply(payload: { content?: string; embeds?: unknown[]; ephemeral?: boolean }) {
      replies.push(payload);
    },
    async fetchReply() {
      return { id: "vote-1" };
    },
  };
  return { interaction: interaction as unknown as MessageComponentInteraction, replies };
}

describe("mute vote", () => {
  test("豁免频道拒绝发起投票", async () => {
    const { repo, mutedChannels } = makeRepo();
    const feature = createMuteVote({ repo, unrestrictedChannelIds: ["exempt"] });
    const { interaction, replies } = makeInteraction({ unrestricted: true });

    await feature.commands![0]!.execute(interaction as never);

    expect(replies[0]!.content).toContain("豁免权");
    expect(mutedChannels).toEqual([]);
  });

  test("帖子里不能发起投票", async () => {
    const { repo } = makeRepo();
    const feature = createMuteVote({ repo, unrestrictedChannelIds: [] });
    const { interaction, replies } = makeInteraction({ thread: true });

    await feature.commands![0]!.execute(interaction as never);

    expect(replies[0]!.content).toContain("豁免权");
  });

  test("已被禁言的频道拒绝重复发起", async () => {
    const { repo } = makeRepo(true);
    const feature = createMuteVote({ repo, unrestrictedChannelIds: [] });
    const { interaction, replies } = makeInteraction();

    await feature.commands![0]!.execute(interaction as never);

    expect(replies[0]!.content).toContain("已经在这个频道闭嘴了");
  });

  test("✅ 达到阈值后写入 muted_channels 并发送旧文案", async () => {
    const { repo, mutedChannels } = makeRepo();
    const sent: string[] = [];
    const handlers = new Map<string, (...args: never[]) => Promise<void>>();
    const client = {
      user: { id: "bot-1" },
      on(event: string, handler: (...args: never[]) => Promise<void>) {
        handlers.set(event, handler);
      },
      channels: {
        async fetch() {
          return {
            isTextBased: () => true,
            isDMBased: () => false,
            messages: {
              async fetch() {
                return {
                  reactions: {
                    cache: new Map([["✅", { emoji: { name: "✅" }, count: 5 }]]),
                  },
                };
              },
            },
            async send(text: string) {
              sent.push(text);
            },
          };
        },
      },
    };
    const feature = createMuteVote({ repo, unrestrictedChannelIds: [] });
    const { interaction } = makeInteraction();

    await feature.commands![0]!.execute(interaction as never);
    await feature.onReady!(client as unknown as Client);
    const handler = handlers.get(Events.MessageReactionAdd)!;
    await handler(
      { message: { id: "vote-1" }, emoji: { name: "✅" } } as never,
      { id: "user-2" } as never,
    );

    expect(mutedChannels).toEqual([
      { channelId: "channel-1", minutes: MUTE_VOTE_CONFIG.MUTE_DURATION_MINUTES },
    ]);
    expect(sent[0]).toContain("30 分钟后再理你们");
  });
});
