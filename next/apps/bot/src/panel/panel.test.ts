import { describe, expect, test } from "bun:test";
import { ModalBuilder, type ContainerBuilder } from "discord.js";
import { act, nav, openModal, submitId } from "./custom-id.ts";
import { UserError } from "@bg/core";
import { createPanel } from "./panel.ts";
import type { PanelContext, PanelPage } from "./types.ts";
import { text } from "./view.ts";

const ctx = { userId: "u1", isAdmin: false, isDeveloper: false, now: new Date() } as PanelContext;

const pages: PanelPage[] = [
  { id: "home", title: "首页", icon: "🏠", render: async () => ({ body: [text("欢迎")] }) },
  {
    id: "shop",
    title: "商店",
    icon: "🛒",
    parent: "home",
    render: async (_ctx, args) => ({ body: [text(`分类 ${args[0] ?? "全部"}`)] }),
    actions: {
      poor: { run: async () => { throw new UserError("余额不足"); } },
      boom: { run: async () => { throw new Error("db down"); } },
      feed: {
        run: async () => ({ kind: "announce", payload: { content: "小类吃饱了" }, page: "shop", toast: "已投喂" }),
      },
    },
    modals: {
      rename: {
        build: () => new ModalBuilder().setTitle("改名"),
        submit: async () => ({ kind: "render", page: "shop" }),
      },
    },
  },
  { id: "admin", title: "管理", icon: "🛠️", parent: "home", visible: (c) => c.isAdmin, render: async () => ({ body: [] }) },
];

function texts(container: ContainerBuilder): string[] {
  const out: string[] = [];
  const walk = (node: { type?: number; content?: string; components?: unknown[] }) => {
    if (typeof node.content === "string") out.push(node.content);
    for (const child of node.components ?? []) walk(child as typeof node);
  };
  walk(container.toJSON() as never);
  return out;
}

function fakeInteraction(customId: string) {
  const edits: ContainerBuilder[] = [];
  const sent: unknown[] = [];
  const modals: ModalBuilder[] = [];
  const interaction = {
    customId,
    isMessageComponent: () => true,
    isModalSubmit: () => false,
    isAnySelectMenu: () => false,
    deferUpdate: async () => {},
    editReply: async (options: { components: ContainerBuilder[] }) => { edits.push(options.components[0]!); },
    showModal: async (modal: ModalBuilder) => { modals.push(modal); },
    channel: { isSendable: () => true, send: async (payload: unknown) => { sent.push(payload); } },
  };
  return { interaction, edits, sent, modals };
}

const panel = createPanel({
  entries: [{ name: "类脑商店", description: "打开商店", root: "home" }],
  pages,
  accent: 0x49989a,
  context: async () => ctx,
});
const handler = panel.components![0]!;

describe("面板分发", () => {
  test("跳页带参数，子页出现返回键", async () => {
    const { interaction, edits } = fakeInteraction(nav("shop", "食物"));
    await handler.execute(interaction as never);
    const json = JSON.stringify(edits[0]!.toJSON());
    expect(texts(edits[0]!)).toContain("分类 食物");
    expect(json).toContain(nav("home"));
  });

  test("无权查看的页面回到所属面板的首页并提示，而不是渲染出来", async () => {
    const { interaction, edits } = fakeInteraction(nav("admin"));
    await handler.execute(interaction as never);
    expect(texts(edits[0]!)).toEqual(expect.arrayContaining(["-# 这个页面已经不可用了", "欢迎"]));
  });

  test("业务失败原样提示；意外错误只给通用提示", async () => {
    const poor = fakeInteraction(act("shop", "poor"));
    await handler.execute(poor.interaction as never);
    expect(texts(poor.edits[0]!)).toContain("-# ⚠️ 余额不足");

    const boom = fakeInteraction(act("shop", "boom"));
    await handler.execute(boom.interaction as never);
    expect(texts(boom.edits[0]!)).toContain("-# ⚠️ 出错了，请稍后再试");
    expect(texts(boom.edits[0]!).join()).not.toContain("db down");
  });

  test("公开结果发到频道，面板留在原页并提示", async () => {
    const { interaction, edits, sent } = fakeInteraction(act("shop", "feed"));
    await handler.execute(interaction as never);
    expect(sent).toEqual([{ content: "小类吃饱了" }]);
    expect(texts(edits[0]!)).toContain("-# 已投喂");
  });

  test("弹窗的提交 id 由框架生成并带上原参数", async () => {
    const { interaction, modals } = fakeInteraction(openModal("shop", "rename", "7"));
    await handler.execute(interaction as never);
    expect(modals[0]!.data.custom_id).toBe(submitId("shop", "rename", "7"));
  });
});
