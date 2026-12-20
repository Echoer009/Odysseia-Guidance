import { describe, expect, test } from "bun:test";
import { UserError } from "@bg/core";
import { FESTIVALS } from "@bg/festival";
import type { PanelContext, PanelPage } from "../types.ts";
import type { PageDeps } from "./deps.ts";
import { createPages } from "./index.ts";

const NOW = new Date("2026-12-24T12:00:00+08:00");
const christmas = FESTIVALS.find((def) => def.id.startsWith("christmas"))!;

function fakeDeps(overrides: { pass?: boolean; calls?: string[] } = {}): PageDeps {
  const calls = overrides.calls ?? [];
  const page = <T>(items: T[]) => ({ total: items.length, page: 1, pageSize: 10, items });
  const item = { id: 7, name: "名片", description: "让我记住你", price: 100, category: "物品-给自己", effect: "unlock_personal_memory", cgUrls: [] };
  return {
    economy: {
      balance: async () => 500,
      shop: {
        categories: async () => [{ name: "物品-给自己", count: 1 }],
        items: async () => [
          item,
          { ...item, id: 8, name: "午后闲谈", effect: "view_personal_memory", price: 50 },
          ...Array.from({ length: 14 }, (_, i) => ({ ...item, id: 100 + i, name: `零食${i}`, effect: null, price: 5 })),
        ],
        item: async () => item,
        purchase: async () => ({ kind: "memory_pass", balance: 300, transactionId: 42 }),
      },
      memoryPass: { valid: async () => overrides.pass ?? false },
      loans: { current: async () => undefined },
      work: { status: async () => ({ work: { left: 2, readyAt: new Date(NOW.getTime() + 60_000) }, sellBody: { left: 3 } }) },
      leaderboard: { coins: async () => [{ userId: "u2", value: 900 }], sellBody: async () => [] },
      daily: { report: async () => ({ date: "2026-12-24", items: [{ name: "社区活跃度", value: 3, text: "打工 3 次" }] }) },
      transactions: { page: async () => ({ total: 20, items: [{ amount: -100, reason: "购买 1x 名片", at: NOW }] }) },
      threadCooldown: { get: async () => ({ seconds: null, duration: 60, limit: 2 }) },
    },
    play: {
      affection: async () => ({ points: 30, levelName: "朋友", dailyGain: 4, dailyCap: 20 }),
      profile: { get: async () => ({ name: "小明", personality: "开朗", updatedAt: NOW }) },
      persona: { get: async () => "gentle" },
      tools: { get: async () => null },
      commands: { get: async () => ["投喂"] },
      memory: {
        notes: async () => Array.from({ length: 30 }, (_, i) => ({ id: i, category: "preference", content: "喜欢猫".repeat(30) })),
        blocks: async () => ({ total: 40, items: Array.from({ length: 8 }, (_, i) => ({ id: i, start: NOW, end: NOW, count: 10, preview: "聊了猫".repeat(100) })) }),
        deleteBlock: async () => { calls.push("deleteBlock"); },
      },
      tutorials: {
        searchMode: async () => "ISOLATED",
        list: async () => [{ id: 3, title: "入门", threadId: "t1", createdAt: NOW }],
      },
    },
    admin: {
      switches: { get: async () => ({ chat: true, feeding: false, replyDelay: 30 }) },
      tools: { disabled: async () => [], protected: async () => ["issue_user_warning"] },
      memory: { summary: async () => "常来聊天" },
      members: { search: async () => ({ ...page(Array.from({ length: 10 }, (_, i) => ({ id: i, name: "小明", discordId: "u2", personality: "开朗".repeat(50), background: "", preferences: "", summary: null, createdAt: NOW, updatedAt: NOW }))), total: 35 }) },
      knowledge: { search: async () => page([]) },
      workEvents: { list: async () => page(Array.from({ length: 10 }, () => ({ id: 1, eventType: "work", name: "搬砖", description: "", rewardRangeMin: 10, rewardRangeMax: 20, goodEventDescription: null, goodEventModifier: null, badEventDescription: null, badEventModifier: null, enabled: true, createdBy: null, createdAt: NOW }))) },
      cooldown: { get: async () => undefined },
      warmup: { enabled: async () => true, channels: async () => ["c9"] },
    },
    submissions: {},
    review: {},
    festivals: {
      status: async () => ({ festival: christmas, phase: christmas.phases?.[0], leaderboard: [], state: { enabled: null, forcedPhaseId: null, forcedFactionId: null, winnerFactionId: null, settledAt: null } }),
    },
    instructions: {
      get: async () => undefined,
      set: async (...args: unknown[]) => { calls.push(`set:${args.slice(0, 3).join(",")}`); },
    },
    identity: { botName: "类脑娘", currencyName: "类脑币" },
    setIntent: async () => {},
    toolNames: ["search", "web_search", "issue_user_warning"],
    postReview: async () => {},
  } as unknown as PageDeps;
}

const owner: PanelContext = {
  userId: "owner",
  displayName: "帖主",
  channelId: "t1",
  guildId: "g1",
  thread: { id: "t1", ownerId: "owner", parentId: "forum" },
  isAdmin: true,
  isDeveloper: false,
  now: NOW,
} as PanelContext;

/** ActionRow 的 toJSON 不校验里面的按钮/下拉，逐个组件再校验一遍。 */
function validate(node: { toJSON(): unknown; components?: { toJSON(): unknown }[] }): void {
  node.toJSON();
  for (const child of node.components ?? []) child.toJSON();
}

function measure(nodes: unknown[]): { components: number; chars: number } {
  let components = 0;
  let chars = 0;
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (typeof record.type === "number") components += 1;
    if (typeof record.content === "string") chars += record.content.length;
    for (const [key, child] of Object.entries(record)) if (key !== "options") walk(child);
  };
  walk(nodes);
  return { components, chars };
}

const byId = (pages: PanelPage[], id: string) => pages.find((page) => page.id === id)!;

describe("面板页面", () => {
  // 每页每个分支都要能通过 discord.js 的组件校验（customId 长度、选项数、文案长度），否则线上直接报错。
  test("所有页面都能渲染成合法的 Discord 组件", async () => {
    const pages = createPages(fakeDeps({ pass: true }));
    const cases: [string, string[]][] = [
      ["home", []],
      ["shop", []],
      ["shop", ["物品-给自己"]],
      ["work", []],
      ["board", ["coins"]],
      ["board", ["daily"]],
      ["affection", []],
      ["me", []],
      ["ledger", ["2"]],
      ["memory", ["42"]],
      ["memory", []],
      ["notes", ["2"]],
      ["database", ["kb", "member", "", "1", "3"]],
      ["posts", []],
      ["thread", []],
      ["festival", []],
      ["settings", ["switch"]],
      ["settings", ["here"]],
      ["settings", ["festival"]],
      ["database", ["user", "123456789012345678"]],
      ["database", ["kb"]],
      ["database", ["events"]],
    ];
    for (const [id, args] of cases) {
      const view = await byId(pages, id).render(owner, args);
      const label = `${id} ${args.join(",")}`;
      expect(() => view.body.forEach(validate), label).not.toThrow();
      // 组件 v2 一条消息最多 40 个组件、4000 字；框架还要加标题、提示和底部导航，留 8 个余量。
      const size = measure(view.body.map((node) => node.toJSON()));
      expect(size.components, label).toBeLessThanOrEqual(32);
      expect(size.chars, label).toBeLessThanOrEqual(3500);
    }
  });

  test("填表商品点购买直接弹表，不走扣款动作", async () => {
    const view = await byId(createPages(fakeDeps()), "shop").render(owner, ["物品-给自己"]);
    const ids = JSON.stringify(view.body.map((node) => node.toJSON()));
    expect(ids).toContain("ui|shop|m:profile|7");
    expect(ids).toContain("ui|shop|a:buy|物品-给自己|8");
  });

  test("买到记忆消除器后带着凭证进入记忆页", async () => {
    const result = await byId(createPages(fakeDeps()), "shop").actions!.buy!.run(owner, ["物品-给自己", "6"], []);
    expect(result).toMatchObject({ kind: "render", page: "memory", args: ["42"] });
  });

  test("凭证失效时删对话块被拒绝，且不会删", async () => {
    const calls: string[] = [];
    const memory = byId(createPages(fakeDeps({ pass: false, calls })), "memory");
    await expect(memory.actions!.block!.run(owner, ["42", "9"], [])).rejects.toBeInstanceOf(UserError);
    expect(calls).toEqual([]);
  });

  test("帖子页只对帖主和管理员可见，帖子说明写在当前帖子上", async () => {
    const calls: string[] = [];
    const thread = byId(createPages(fakeDeps({ calls })), "thread");
    expect(await thread.visible!({ ...owner, userId: "someone", isAdmin: false })).toBe(false);
    expect(await thread.visible!(owner)).toBe(true);
    expect(await thread.visible!({ ...owner, thread: undefined })).toBe(false);

    const fields = { getTextInputValue: () => "这是公益站，筹码是站内额度" };
    await thread.modals!.prompt!.submit(owner, [], fields as never);
    expect(calls).toEqual(["set:thread,t1,这是公益站，筹码是站内额度"]);
  });
});
