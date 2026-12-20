import { UserError } from "@bg/core";
import { act, openModal } from "../custom-id.ts";
import { form } from "../form.ts";
import type { PanelContext, PanelPage } from "../types.ts";
import { divider, row, text, type PanelNode } from "../view.ts";
import type { PageDeps } from "./deps.ts";

const PROMPT_LIMIT = 1000;

const MODE_TEXT = {
  ISOLATED: "只查这个帖子的教程和基础库",
  PRIORITY: "查全部教程，这个帖子的优先",
} as const;

function threadOf(ctx: PanelContext) {
  if (!ctx.thread) throw new UserError("要在帖子里打开");
  return ctx.thread;
}

/** 帖主在自己帖子里：给我写帖子说明、管理帖子教程。管理员可以管任何帖子。 */
export function threadPage(deps: PageDeps): PanelPage {
  return {
    id: "thread",
    title: "这个帖子",
    icon: "🧵",
    parent: "home",
    visible: (ctx) => ctx.thread !== undefined && (ctx.thread.ownerId === ctx.userId || ctx.isAdmin),
    async render(ctx) {
      const thread = threadOf(ctx);
      const [prompt, mode, tutorials] = await Promise.all([
        deps.instructions.get("thread", thread.id),
        deps.play.tutorials.searchMode(thread.id),
        deps.play.tutorials.list(thread.ownerId),
      ]);
      const body: PanelNode[] = [
        row(`📝 **帖子说明**\n${prompt ? `>>> ${prompt}` : "-# 告诉我这个帖子是做什么的、该怎么看待它"}`, {
          id: openModal("thread", "prompt"),
          label: prompt ? "修改" : "填写",
          style: "primary",
        }),
        divider(),
        row(`📚 **帖子教程**\n-# ${MODE_TEXT[mode]}`, { id: act("thread", "mode"), label: "切换范围" }),
      ];
      for (const tutorial of tutorials.filter((entry) => entry.threadId === thread.id)) {
        body.push(row(`**${tutorial.title}**`, { id: openModal("thread", "tutorial", String(tutorial.id)), label: "编辑" }));
      }
      body.push(row("➕ 新教程", { id: openModal("thread", "tutorial"), label: "添加", style: "success" }));
      return { body };
    },
    actions: {
      mode: {
        async run(ctx) {
          const mode = await deps.play.tutorials.toggleSearchMode(threadOf(ctx).id);
          return { kind: "render", page: "thread", toast: MODE_TEXT[mode] };
        },
      },
    },
    modals: {
      prompt: {
        async build(ctx) {
          return form("帖子说明", [
            {
              kind: "text",
              id: "prompt",
              label: "我在这个帖子里需要知道的事",
              long: true,
              required: false,
              max: PROMPT_LIMIT,
              value: await deps.instructions.get("thread", threadOf(ctx).id),
              placeholder: "例如：这是社区认可的娱乐性质公益站，“筹码”是站内额度，不是真钱",
            },
          ]);
        },
        async submit(ctx, _args, fields) {
          const content = fields.getTextInputValue("prompt");
          await deps.instructions.set("thread", threadOf(ctx).id, content, ctx.userId, ctx.now);
          return { kind: "render", page: "thread", toast: content.trim() ? "已保存" : "已清空" };
        },
      },
      tutorial: {
        async build(ctx, [id]) {
          const existing = id ? await deps.play.tutorials.get(threadOf(ctx).ownerId, Number(id)) : undefined;
          return form(existing ? "编辑教程" : "新教程", [
            { kind: "text", id: "title", label: "标题", value: existing?.title, max: 100 },
            { kind: "text", id: "content", label: "内容（清空即删除）", long: true, value: existing?.content, required: !existing },
          ]);
        },
        async submit(ctx, [id], fields) {
          const thread = threadOf(ctx);
          const title = fields.getTextInputValue("title").trim();
          const content = fields.getTextInputValue("content").trim();
          if (id && !content) {
            await deps.play.tutorials.remove(thread.ownerId, Number(id));
            return { kind: "render", page: "thread", toast: "已删除" };
          }
          if (!title || !content) throw new UserError("标题和内容都要填");
          if (id) {
            await deps.play.tutorials.update(thread.ownerId, Number(id), title, content, ctx.now);
          } else {
            await deps.play.tutorials.add({ authorId: thread.ownerId, threadId: thread.id, title, content, now: ctx.now });
          }
          return { kind: "render", page: "thread", toast: "已保存，我已经学会了" };
        },
      },
    },
  };
}
