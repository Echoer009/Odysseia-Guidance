import { afterEach, describe, expect, it } from "bun:test";
import { closeTestDb, createTestDb, type Db } from "@bg/db";
import type { HistoryMessage } from "@bg/core";
import {
  createSummarizeChannelTool,
  parseSummarizeRange,
} from "./summarize-channel.ts";
import { createFakeDiscord, makeInput } from "./test-helpers.ts";

const NOW = new Date("2026-01-02T03:04:00.000Z");

describe("summarize_channel 时间解析", () => {
  it("start_date 按北京时间解析", () => {
    const range = parseSummarizeRange(
      { start_date: "2026-01-01 08:00" },
      NOW,
    );
    expect(range.after?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("hours_ago 优先于 start_date", () => {
    const range = parseSummarizeRange(
      { hours_ago: 5, start_date: "2026-01-01 08:00" },
      NOW,
    );
    expect(range.after?.toISOString()).toBe("2026-01-01T22:04:00.000Z");
  });

  it("end_date 只给日期时按北京时间当天结束", () => {
    const range = parseSummarizeRange({ end_date: "2026-01-01" }, NOW);
    expect(range.before?.toISOString()).toBe("2026-01-01T16:00:00.000Z");
  });

  it("格式错误直接抛出", () => {
    expect(() => parseSummarizeRange({ start_date: "2026/01/01" }, NOW)).toThrow(
      "`start_date` 格式不正确",
    );
    expect(() => parseSummarizeRange({ end_date: "2026-13-01" }, NOW)).toThrow(
      "`end_date` 格式不正确",
    );
  });
});

describe("summarize_channel 输出", () => {
  let db: Db | undefined;

  afterEach(async () => {
    if (db) await closeTestDb(db);
    db = undefined;
  });

  it("跳过 bot 与空消息，只返回文本", async () => {
    db = await createTestDb();
    const messages: HistoryMessage[] = [
      {
        id: "1",
        authorId: "u1",
        authorName: "小明",
        isBot: false,
        content: "早上好",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "2",
        authorId: "bot",
        authorName: "小类",
        isBot: true,
        content: "机器人消息",
        createdAt: new Date("2026-01-01T00:01:00.000Z"),
      },
      {
        id: "3",
        authorId: "u2",
        authorName: "小红",
        isBot: false,
        content: "",
        createdAt: new Date("2026-01-01T00:02:00.000Z"),
      },
    ];
    const tool = createSummarizeChannelTool({
      discord: createFakeDiscord({ messages }),
    })(
      makeInput({
        now: NOW,
        channel: { id: "channel-1", name: "闲聊", kind: "text", nsfw: false },
      }),
    );
    const result = await tool.execute("call-1", {
      hours_ago: 30,
      limit: 50,
    });
    const text = result.content[0];
    const rendered = text?.type === "text" ? text.text : "";
    expect(rendered).toContain("小明(2026-01-01 08:00:00): 早上好");
    expect(rendered).not.toContain("机器人消息");
    expect(rendered.split("\n")).toHaveLength(1);
  });
});
