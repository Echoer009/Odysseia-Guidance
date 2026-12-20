import { describe, expect, test } from "bun:test";
import type { APIEmbed, Client, Message, MessageComponentInteraction } from "discord.js";
import type { ContentFilterRepo } from "@bg/db";
import { createContentFilter } from "./content-filter.ts";

interface SendRecord {
  userId: string;
  payload: { embeds: APIEmbed[]; components?: unknown[] };
}

function makeRepo(active: string[]) {
  const ignored: string[][] = [];
  const repo: ContentFilterRepo = {
    async getActiveKeywords() {
      return active;
    },
    async listWithStatus() {
      return [];
    },
    async addKeyword() {
      return true;
    },
    async removeKeyword() {
      return true;
    },
    async ignoreKeywords(keywords) {
      ignored.push(keywords);
    },
    async unignoreKeyword() {},
    async recordWarning() {},
    async banUser() {},
    async deleteRecentBlocks() {
      return 0;
    },
    async clearMemberTurns() {},
  };
  return { repo, ignored };
}

function makeClient() {
  const sent: SendRecord[] = [];
  const client = {
    users: {
      async fetch(userId: string) {
        return {
          id: userId,
          async send(payload: SendRecord["payload"]) {
            sent.push({ userId, payload });
            return { id: `alert-${sent.length}` };
          },
        };
      },
    },
  };
  return { client: client as unknown as Client, sent };
}

function makeMessage(content: string) {
  return {
    id: "message-1",
    content,
    inGuild: () => true,
    guildId: "g1",
    guild: { id: "g1", name: "测试服" },
    channel: {
      id: "channel-1",
      name: "闲聊",
      mention: "<#channel-1>",
      messages: { async fetch() {} },
    },
    author: {
      id: "user-1",
      username: "user",
      displayName: "小明",
      bot: false,
      avatar: null,
    },
    createdAt: new Date("2026-12-07T00:00:00Z"),
    url: "https://discord.com/channels/1/2/3",
  } as unknown as Message;
}

describe("content filter", () => {
  test("用户消息命中时私信开发者，来源为用户输入", async () => {
    const { repo } = makeRepo(["敏感", "做爱"]);
    const { client, sent } = makeClient();
    const filter = createContentFilter({
      repo,
      client,
      developerIds: ["dev-1"],
    });

    await filter.checkUserMessage(makeMessage("这里有敏感情节"));

    expect(sent).toHaveLength(1);
    expect(sent[0]!.userId).toBe("dev-1");
    const embed = sent[0]!.payload.embeds[0]!;
    expect(embed.description).toContain("用户输入");
    expect(embed.fields?.find((field) => field.name.includes("命中关键词"))?.value).toBe(
      "`敏感`",
    );
    expect(embed.fields?.find((field) => field.name.includes("跳转"))?.value).toContain(
      "https://discord.com/channels/1/2/3",
    );
  });

  test("AI 输出命中时同样告警，来源为 AI输出", async () => {
    const { repo } = makeRepo(["做爱"]);
    const { client, sent } = makeClient();
    const filter = createContentFilter({
      repo,
      client,
      developerIds: ["dev-1"],
    });

    await filter.checkReply(makeMessage("用户提问"), "模型输出了做爱情节");

    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.embeds[0]!.description).toContain("AI输出");
  });

  test("不命中、忽略词和 bot 作者都不告警", async () => {
    const { client, sent } = makeClient();
    const filter = createContentFilter({
      repo: makeRepo(["敏感"]).repo,
      client,
      developerIds: ["dev-1"],
    });

    await filter.checkUserMessage(makeMessage("今天天气不错"));
    await filter.checkUserMessage(
      Object.assign(makeMessage("敏感"), { author: { ...makeMessage("").author, bot: true } }),
    );
    await filter.checkReply(makeMessage("普通内容"), "普通的回复");

    expect(sent).toEqual([]);
  });

  test("永久忽略按钮把命中词写回仓库并收尾告警", async () => {
    const { repo, ignored } = makeRepo(["敏感"]);
    const { client } = makeClient();
    const filter = createContentFilter({ repo, client, developerIds: ["dev-1"] });
    await filter.checkUserMessage(makeMessage("敏感"));

    const updates: { embeds: APIEmbed[]; components?: unknown[] }[] = [];
    const interaction = {
      isButton: () => true,
      customId: "filter:ignore",
      message: { id: "alert-1" },
      async update(payload: { embeds: APIEmbed[]; components?: unknown[] }) {
        updates.push(payload);
      },
    } as unknown as MessageComponentInteraction;

    await filter.component.execute(interaction);

    expect(ignored).toEqual([["敏感"]]);
    expect(updates[0]!.embeds[0]!.description).toContain("已永久忽略关键词");
    expect(updates[0]!.components).toHaveLength(1);
  });
});
