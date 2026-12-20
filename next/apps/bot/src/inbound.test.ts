import { describe, expect, test } from "bun:test";
import type { Message } from "discord.js";
import { cleanMessageContent, extractInbound } from "./inbound.ts";

const BOT = "999";

describe("cleanMessageContent", () => {
  const mentions = [
    { id: BOT, displayName: "小类" },
    { id: "111", displayName: "Alice" },
    { id: "222", displayName: "鲍勃" },
  ];

  const cases: Array<{ name: string; input: string; expected: string }> = [
    {
      name: "去掉对 bot 的 @（普通与昵称两种形式）",
      input: "<@999> 你好呀 <@!999>",
      expected: "你好呀",
    },
    {
      name: "其他用户的 @ 换成显示名",
      input: "问问 <@111> 和 <@!222>",
      expected: "问问 @Alice 和 @鲍勃",
    },
    {
      name: "bot 的 @ 与普通文本混排时压缩多余空格",
      input: "早上好 <@999> 今天吃什么",
      expected: "早上好 今天吃什么",
    },
    {
      name: "还原 Markdown 转义的单个下划线",
      input: "这是\\_下划线\\_测试",
      expected: "这是_下划线_测试",
    },
    {
      name: "保留换行，不把多行压成一行",
      input: "第一行\\_x\n\n第二行 <@999>",
      expected: "第一行_x\n\n第二行",
    },
    {
      name: "mentions 列表没有 bot 时仍然清掉 token",
      input: "<@!999> 只有文本",
      expected: "只有文本",
    },
    {
      name: "未知用户 id 的 @ 不擅自替换",
      input: "hello <@333>",
      expected: "hello <@333>",
    },
  ];

  for (const item of cases) {
    test(item.name, () => {
      expect(cleanMessageContent(item.input, mentions, BOT)).toBe(item.expected);
    });
  }
});

describe("extractInbound", () => {
  function makeMockMessage(opts: {
    content: string;
    authorId?: string;
    authorName?: string;
    reference?: { author?: { id: string; displayName: string }; content?: string };
  }): Message {
    const emptyMap = new Map();
    return {
      content: opts.content,
      author: { id: opts.authorId ?? "111", displayName: opts.authorName ?? "Alice" },
      attachments: emptyMap,
      stickers: emptyMap,
      embeds: [],
      messageSnapshots: emptyMap,
      mentions: { users: emptyMap },
      reference: opts.reference ? { messageId: "ref-1" } : null,
      fetchReference: async () => ({
        content: "",
        author: { id: BOT, displayName: "类脑娘" },
        attachments: emptyMap,
        stickers: emptyMap,
        embeds: [],
        messageSnapshots: emptyMap,
        mentions: { users: emptyMap },
        ...opts.reference,
      }),
    } as unknown as Message;
  }

  test("用户回复 bot 带自定义表情的消息时，不把 bot 的表情当图片塞进用户消息，且标明被回复者是「你」", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as unknown as typeof fetch;

    try {
      const msg = makeMockMessage({
        content: "真的吗",
        reference: {
          author: { id: BOT, displayName: "类脑娘" } as Message["author"],
          content: "当然是真的啦 <:shy:1425170441739436032>",
        },
      });
      const result = await extractInbound(msg, BOT);
      expect(fetchCalls).toBe(0);
      expect(result.images).toHaveLength(0);
      expect(result.content).toBe("真的吗");
      expect(result.repliedContent).toBe("[你]: 当然是真的啦 <:shy:1425170441739436032>");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("用户回复其他人的消息时标明对方名字，也不下载被回复消息中的自定义表情", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as unknown as typeof fetch;

    try {
      const msg = makeMockMessage({
        content: "附议",
        reference: {
          author: { id: "222", displayName: "鲍勃" } as Message["author"],
          content: "今天吃火锅 <:good:1425170994917675139>",
        },
      });
      const result = await extractInbound(msg, BOT);
      expect(fetchCalls).toBe(0);
      expect(result.images).toHaveLength(0);
      expect(result.repliedContent).toBe("[鲍勃]: 今天吃火锅 <:good:1425170994917675139>");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
