import { UserError } from "@bg/core";
import type { PersonaStyle } from "@bg/play";
import { act, nav, openModal } from "../custom-id.ts";
import { form } from "../form.ts";
import type { PanelContext, PanelPage } from "../types.ts";
import { buttons, divider, row, select, text, type PanelNode } from "../view.ts";
import type { PageDeps } from "./deps.ts";

const PERSONAS: { value: PersonaStyle; label: string }[] = [
  { value: "default", label: "默认" },
  { value: "gentle", label: "温柔" },
  { value: "frank", label: "直率" },
];

/** 帖主能对别人关掉的命令 */
const THREAD_COMMANDS = ["投喂", "忏悔", "好感度", "blackjack"];
const PAGE_SIZE = 8;
/** 每行 3 个组件；记忆页还有分页和批量按钮，一页 5 段。 */
const BLOCKS_PER_PAGE = 5;
const ts = (date: Date) => `<t:${Math.floor(date.getTime() / 1000)}:f>`;

function pager(page: string, current: number, total: number, size: number, ...prefix: string[]): PanelNode[] {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return [];
  return buttons([
    { id: nav(page, ...prefix, String(current - 1)), label: "上一页", disabled: current <= 1 },
    { id: nav(page, ...prefix, String(current + 1)), label: `下一页 ${current}/${pages}`, disabled: current >= pages },
  ]);
}

export function mePage(deps: PageDeps): PanelPage {
  return {
    id: "me",
    title: "我的",
    icon: "👤",
    parent: "home",
    async render(ctx) {
      const [card, persona, tools] = await Promise.all([
        deps.play.profile.get(ctx.userId),
        deps.play.persona.get(ctx.userId),
        deps.play.tools.get(ctx.userId),
      ]);
      const enabled = new Set(tools ?? deps.toolNames);
      return {
        body: [
          text(
            card
              ? `🪪 **${card.name}**\n${[card.personality, card.background, card.preferences].filter(Boolean).join("\n")}`
              : "🪪 还没有社区名片\n-# 在商店买一张名片，我就会记住你",
          ),
          divider(),
          select(
            act("me", "persona"),
            "和你说话的风格",
            PERSONAS.map((option) => ({ ...option, default: option.value === persona })),
          ),
          select(
            act("me", "tools"),
            "我能为你用的工具",
            deps.toolNames.map((name) => ({ value: name, label: name, default: enabled.has(name) })),
            { min: 0, max: deps.toolNames.length },
          ),
          divider(),
          row("🧾 **流水**", { id: nav("ledger"), label: "查看" }),
          row("📒 **我对你的笔记**", { id: nav("notes"), label: "查看" }),
          row("🧠 **对话记忆**", { id: nav("memory"), label: "管理" }),
          row("🧵 **我的帖子规则**", { id: nav("posts"), label: "设置" }),
        ],
      };
    },
    actions: {
      persona: {
        async run(ctx, _args, [style]) {
          await deps.play.persona.set(ctx.userId, style as PersonaStyle);
          return { kind: "render", page: "me", toast: "已切换" };
        },
      },
      tools: {
        async run(ctx, _args, values) {
          await deps.play.tools.set(ctx.userId, values);
          return { kind: "render", page: "me", toast: "已保存" };
        },
      },
    },
  };
}

export function ledgerPage(deps: PageDeps): PanelPage {
  return {
    id: "ledger",
    title: "流水",
    icon: "🧾",
    parent: "me",
    async render(ctx, [pageArg]) {
      const page = Math.max(1, Number(pageArg) || 1);
      const { total, items } = await deps.economy.transactions.page(ctx.userId, page, PAGE_SIZE);
      const lines = items.map((item) => `\`${item.amount >= 0 ? "+" : ""}${item.amount}\` ${item.reason} · ${ts(item.at)}`);
      return { body: [text(lines.join("\n") || "还没有流水"), ...pager("ledger", page, total, PAGE_SIZE)] };
    },
  };
}

/** 帖主对自己所有帖子的默认规则：发言冷却、别人能用的命令。 */
export function postsPage(deps: PageDeps): PanelPage {
  return {
    id: "posts",
    title: "我的帖子规则",
    icon: "🧵",
    parent: "me",
    async render(ctx) {
      const [cooldown, commands] = await Promise.all([
        deps.economy.threadCooldown.get(ctx.userId),
        deps.play.commands.get(ctx.userId),
      ]);
      const allowed = new Set(commands ?? THREAD_COMMANDS);
      const rule =
        cooldown.duration !== null && cooldown.limit !== null
          ? `${cooldown.duration} 秒内最多 ${cooldown.limit} 次`
          : cooldown.seconds !== null
            ? `每次间隔 ${cooldown.seconds} 秒`
            : "跟随频道默认";
      return {
        body: [
          row(`⏱️ **我在你帖子里的发言频率**\n-# ${rule}`, { id: openModal("posts", "cooldown"), label: "修改" }),
          select(
            act("posts", "commands"),
            "别人能在你帖子里用的命令",
            THREAD_COMMANDS.map((name) => ({ value: name, label: `/${name}`, default: allowed.has(name) })),
            { min: 0, max: THREAD_COMMANDS.length },
          ),
          text("-# 不想让我暖贴或进帖子，可以在商店拿枯萎向日葵和告示牌"),
        ],
      };
    },
    actions: {
      commands: {
        async run(ctx, _args, values) {
          await deps.play.commands.set(ctx.userId, values);
          return { kind: "render", page: "posts", toast: "已保存" };
        },
      },
    },
    modals: {
      cooldown: {
        async build(ctx) {
          const current = await deps.economy.threadCooldown.get(ctx.userId);
          const value = (n: number | null) => (n === null ? undefined : String(n));
          return form("发言频率", [
            { kind: "text", id: "duration", label: "时间窗口（秒）", value: value(current.duration), required: false, max: 6 },
            { kind: "text", id: "limit", label: "窗口内最多几次", value: value(current.limit), required: false, max: 4 },
            { kind: "text", id: "seconds", label: "或：固定间隔（秒）", value: value(current.seconds), required: false, max: 6 },
          ]);
        },
        async submit(ctx, _args, fields) {
          const read = (id: string) => {
            const raw = fields.getTextInputValue(id).trim();
            if (!raw) return null;
            if (!/^\d+$/.test(raw)) throw new UserError("只能填非负整数");
            return Number(raw);
          };
          await deps.economy.threadCooldown.set(
            ctx.userId,
            { duration: read("duration"), limit: read("limit"), seconds: read("seconds") },
            ctx.now,
          );
          return { kind: "render", page: "posts", toast: "已保存" };
        },
      },
    },
  };
}

/**
 * 记忆管理。删对话块要凭“黑衣人的记忆消除器”的购买凭证（30 分钟内），
 * 凭证 id 跟着 customId 走；笔记随时可以看和删。
 */
export function memoryPage(deps: PageDeps): PanelPage {
  const requirePass = async (ctx: PanelContext, pass: string | undefined) => {
    if (!pass || !(await deps.economy.memoryPass.valid(ctx.userId, Number(pass), ctx.now))) {
      throw new UserError("记忆消除器已失效，请重新购买");
    }
  };

  return {
    id: "memory",
    title: "我的记忆",
    icon: "🧠",
    parent: "me",
    async render(ctx, [pass, pageArg]) {
      const valid = pass && (await deps.economy.memoryPass.valid(ctx.userId, Number(pass), ctx.now));
      if (!valid) {
        return { body: [row("🕶️ 删除对话记忆需要 **黑衣人的记忆消除器**", { id: nav("shop"), label: "去商店" })] };
      }
      const page = Math.max(1, Number(pageArg) || 1);
      const { total, items } = await deps.play.memory.blocks(ctx.userId, page, BLOCKS_PER_PAGE);
      const body: PanelNode[] = [text(`**对话记忆** · ${total} 段`)];
      for (const block of items) {
        body.push(row(`${ts(block.start)} · ${block.count} 条\n-# ${block.preview.slice(0, 120)}`, {
          id: act("memory", "block", pass, String(block.id)),
          label: "删除",
          style: "danger",
        }));
      }
      body.push(...pager("memory", page, total, BLOCKS_PER_PAGE, pass));
      body.push(...buttons([
        { id: act("memory", "recent", pass), label: "删最近 5 段", style: "danger" },
        { id: act("memory", "confirm", pass, "all"), label: "删全部对话", style: "danger" },
        { id: act("memory", "confirm", pass, "wipe"), label: "全部忘掉", style: "danger", emoji: "💥" },
      ]));
      return { body };
    },
    actions: {
      confirm: {
        async run(_ctx, [pass, what]) {
          const label = what === "wipe" ? "对话、笔记全部忘掉" : "删除全部对话记忆";
          return {
            kind: "render",
            page: "memory",
            args: [pass!],
            notice: [row(`⚠️ 确定要${label}吗？不能撤销`, { id: act("memory", what!, pass!), label: "确定", style: "danger" })],
          };
        },
      },
      block: {
        async run(ctx, [pass, id]) {
          await requirePass(ctx, pass);
          await deps.play.memory.deleteBlock(ctx.userId, Number(id));
          return { kind: "render", page: "memory", args: [pass!], toast: "已删除" };
        },
      },
      recent: {
        async run(ctx, [pass]) {
          await requirePass(ctx, pass);
          const count = await deps.play.memory.deleteRecent(ctx.userId, 5);
          return { kind: "render", page: "memory", args: [pass!], toast: `删除了 ${count} 段` };
        },
      },
      all: {
        async run(ctx, [pass]) {
          await requirePass(ctx, pass);
          const count = await deps.play.memory.deleteAllBlocks(ctx.userId);
          return { kind: "render", page: "memory", args: [pass!], toast: `删除了 ${count} 段` };
        },
      },
      wipe: {
        async run(ctx, [pass]) {
          await requirePass(ctx, pass);
          await deps.play.memory.clearAll(ctx.userId);
          return { kind: "render", page: "memory", args: [pass!], toast: "全部忘掉了" };
        },
      },
    },
  };
}

/** 聊天时我记下的笔记；随时可以看和删。 */
export function notesPage(deps: PageDeps): PanelPage {
  return {
    id: "notes",
    title: "我对你的笔记",
    icon: "📒",
    parent: "me",
    async render(ctx, [pageArg]) {
      const notes = await deps.play.memory.notes(ctx.userId);
      const page = Math.max(1, Number(pageArg) || 1);
      const body: PanelNode[] = notes.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((note) =>
        row(`\`${note.category}\` ${note.content.slice(0, 200)}`, {
          id: act("notes", "delete", String(page), String(note.id)),
          label: "删除",
          style: "danger",
        }),
      );
      if (body.length === 0) body.push(text("还没有笔记"));
      return { body: [...body, ...pager("notes", page, notes.length, PAGE_SIZE)] };
    },
    actions: {
      delete: {
        async run(ctx, [page, id]) {
          await deps.play.memory.deleteNote(ctx.userId, Number(id));
          return { kind: "render", page: "notes", args: [page!], toast: "已删除" };
        },
      },
    },
  };
}
