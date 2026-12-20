import { UserError } from "@bg/core";
import { FESTIVALS } from "@bg/festival";
import { act, nav, openModal } from "../custom-id.ts";
import { form } from "../form.ts";
import type { PanelContext, PanelPage } from "../types.ts";
import { buttons, divider, row, select, text, type PanelNode } from "../view.ts";
import { money, type PageDeps } from "./deps.ts";

type Tab = "switch" | "user" | "kb" | "events" | "here" | "festival";

const TABS: [Tab, string][] = [
  ["switch", "⚙️ 开关"],
  ["user", "👥 用户"],
  ["kb", "📚 知识库"],
  ["events", "🍑 打工事件"],
  ["here", "📍 本频道"],
  ["festival", "🎉 节日"],
];

const on = (value: boolean) => (value ? "✅ 开" : "⛔ 关");

function guildOf(ctx: PanelContext): string {
  if (!ctx.guildId) throw new UserError("要在服务器里操作");
  return ctx.guildId;
}

/** 在帖子里打开时，频道级设置作用在帖子所在的频道上。 */
const channelOf = (ctx: PanelContext) => ctx.thread?.parentId ?? ctx.channelId;

function int(raw: string, label: string): number {
  if (!/^-?\d+$/.test(raw.trim())) throw new UserError(`${label}要填整数`);
  return Number(raw.trim());
}

function optionalInt(raw: string, label: string): number | null {
  return raw.trim() ? int(raw, label) : null;
}

export interface AdminPanelSpec {
  id: string;
  title: string;
  icon: string;
  tabs: readonly Tab[];
}

/** 管理面板：/聊天设置 与 /数据库管理面板 各一个，共用同一套分页签实现。 */
export const SETTINGS_PANEL: AdminPanelSpec = { id: "settings", title: "聊天设置", icon: "⚙️", tabs: ["switch", "here", "festival"] };
export const DATABASE_PANEL: AdminPanelSpec = { id: "database", title: "数据库管理", icon: "🗄️", tabs: ["user", "kb", "events"] };

export function adminPage(deps: PageDeps, spec: AdminPanelSpec): PanelPage {
  const pageId = spec.id;
  const tabs = (current: Tab) =>
    select(
      act(pageId, "tab"),
      "切换",
      TABS.filter(([tab]) => spec.tabs.includes(tab)).map(([tab, label]) => ({ value: tab, label, default: tab === current })),
    );

  const renderers: Record<Tab, (ctx: PanelContext, args: string[]) => Promise<PanelNode[]>> = {
    async switch() {
      const [switches, disabled, protectedTools] = await Promise.all([
        deps.admin.switches.get(),
        deps.admin.tools.disabled(),
        deps.admin.tools.protected(),
      ]);
      return [
        row(`💬 聊天 · ${on(switches.chat)}`, { id: act(pageId, "switch", "chat", String(!switches.chat)), label: switches.chat ? "关闭" : "开启" }),
        row(`🍱 投喂 · ${on(switches.feeding)}`, { id: act(pageId, "switch", "feeding", String(!switches.feeding)), label: switches.feeding ? "关闭" : "开启" }),
        row(`⏳ 回复延迟 · ${switches.replyDelay} 秒`, { id: openModal(pageId, "delay"), label: "修改" }),
        divider(),
        select(
          act(pageId, "tools-disabled"),
          "全局禁用的工具",
          deps.toolNames.map((name) => ({ value: name, label: name, default: disabled.includes(name) })),
          { min: 0, max: deps.toolNames.length },
        ),
        select(
          act(pageId, "tools-protected"),
          "用户不能关掉的工具",
          deps.toolNames.map((name) => ({ value: name, label: name, default: protectedTools.includes(name) })),
          { min: 0, max: deps.toolNames.length },
        ),
      ];
    },

    async user(ctx, [userId]) {
      const body: PanelNode[] = [row("🔎 按 Discord ID 查用户", { id: openModal(pageId, "find-user"), label: "查找", style: "primary" })];
      if (!userId) return body;
      const [balance, affection, card, summary] = await Promise.all([
        deps.economy.balance(userId),
        deps.play.affection(userId, ctx.now),
        deps.play.profile.get(userId),
        deps.admin.memory.summary(userId),
      ]);
      body.push(
        divider(),
        text(`<@${userId}>　💰 ${money(deps, balance)}　💗 ${affection.levelName} · ${affection.points}${card ? `\n🪪 ${card.name}` : ""}`),
        row("💰 余额", { id: openModal(pageId, "balance", userId), label: "修改" }),
        row(`🧠 印象\n-# ${summary?.slice(0, 200) ?? "无"}`, { id: openModal(pageId, "summary", userId), label: "修改" }),
        ...buttons([
          { id: openModal(pageId, "ban", userId), label: "封禁", style: "danger" },
          { id: act(pageId, "unban", userId, "guild"), label: "解封本服" },
          { id: act(pageId, "unban", userId, "global"), label: "解封全局" },
        ]),
      );
      return body;
    },

    async kb(_ctx, [kind = "member", query = "", pageArg, selected]) {
      const page = Math.max(1, Number(pageArg) || 1);
      const body: PanelNode[] = [
        ...buttons([
          { id: nav(pageId, "kb", "member"), label: "社区成员", style: kind === "member" ? "primary" : "secondary" },
          { id: nav(pageId, "kb", "general"), label: "通用知识", style: kind === "general" ? "primary" : "secondary" },
          { id: openModal(pageId, "kb-search", kind), label: "搜索", emoji: "🔎" },
          { id: openModal(pageId, kind === "member" ? "member" : "knowledge"), label: "新建", emoji: "➕", style: "success" },
        ]),
      ];
      const result = kind === "member" ? await deps.admin.members.search(query, page) : await deps.admin.knowledge.search(query, page);
      body.push(text(`${query ? `“${query}” · ` : ""}${result.total} 条`));
      const entries = result.items.map((item) =>
        "personality" in item
          ? { id: item.id, label: item.name, detail: item.personality }
          : { id: item.id, label: `[${item.category}] ${item.title}`, detail: item.content },
      );
      if (entries.length > 0) {
        body.push(select(
          act(pageId, "kb-open", kind, query, String(page)),
          "选一条编辑",
          entries.map((entry) => ({ value: String(entry.id), label: entry.label, description: entry.detail.slice(0, 100) })),
        ));
      }
      if (selected) {
        const entry = entries.find((candidate) => String(candidate.id) === selected);
        if (entry) {
          body.push(row(`**${entry.label}**\n${entry.detail.slice(0, 600)}`, {
            id: openModal(pageId, kind === "member" ? "member" : "knowledge", selected),
            label: "编辑",
            style: "primary",
          }));
        }
      }
      const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (pages > 1) {
        body.push(...buttons([
          { id: nav(pageId, "kb", kind, query, String(page - 1)), label: "上一页", disabled: page <= 1 },
          { id: nav(pageId, "kb", kind, query, String(page + 1)), label: `下一页 ${page}/${pages}`, disabled: page >= pages },
        ]));
      }
      return body;
    },

    async events(_ctx, [pageArg]) {
      const page = Math.max(1, Number(pageArg) || 1);
      const result = await deps.admin.workEvents.list(page);
      const body: PanelNode[] = [
        text(
          result.items
            .map((event) => `${event.enabled ? "✅" : "⛔"} **${event.name}** · ${event.eventType === "work" ? "打工" : "卖屁股"} · ${event.rewardRangeMin}~${event.rewardRangeMax}`)
            .join("\n") || "没有事件",
        ),
      ];
      if (result.items.length > 0) {
        body.push(select(
          act(pageId, "events", String(page)),
          "勾选启用的事件",
          result.items.map((event) => ({ value: String(event.id), label: event.name, default: event.enabled })),
          { min: 0, max: result.items.length },
        ));
      }
      const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (pages > 1) {
        body.push(...buttons([
          { id: nav(pageId, "events", String(page - 1)), label: "上一页", disabled: page <= 1 },
          { id: nav(pageId, "events", String(page + 1)), label: `下一页 ${page}/${pages}`, disabled: page >= pages },
        ]));
      }
      return body;
    },

    async here(ctx) {
      const guildId = guildOf(ctx);
      const channelId = channelOf(ctx);
      const [prompt, cooldown, warmupOn, warmupChannels] = await Promise.all([
        deps.instructions.get("channel", channelId),
        deps.admin.cooldown.get(guildId, channelId),
        deps.admin.warmup.enabled(guildId),
        deps.admin.warmup.channels(guildId),
      ]);
      const rule = cooldown
        ? [
            cooldown.chatEnabled === false ? "禁止聊天" : undefined,
            cooldown.cooldownDuration !== null && cooldown.cooldownLimit !== null
              ? `${cooldown.cooldownDuration} 秒内 ${cooldown.cooldownLimit} 次`
              : cooldown.cooldownSeconds !== null
                ? `间隔 ${cooldown.cooldownSeconds} 秒`
                : undefined,
          ].filter(Boolean).join(" · ") || "继承默认"
        : "继承默认";
      return [
        text(`<#${channelId}>`),
        row(`📝 **频道说明**\n${prompt ? `>>> ${prompt.slice(0, 300)}` : "-# 无"}`, { id: openModal(pageId, "channel-prompt"), label: "修改" }),
        row(`⏱️ **聊天规则** · ${rule}`, { id: openModal(pageId, "cooldown"), label: "修改" }),
        divider(),
        row(`🌻 **暖贴** · ${on(warmupOn)} · ${warmupChannels.length} 个频道`, {
          id: act(pageId, "warmup", String(!warmupOn)),
          label: warmupOn ? "关闭" : "开启",
        }),
        row(warmupChannels.map((id) => `<#${id}>`).join(" ") || "-# 还没有暖贴频道", { id: openModal(pageId, "warmup-channels"), label: "选择频道" }),
      ];
    },

    async festival(ctx) {
      const status = await deps.festivals.status(ctx.now);
      const body: PanelNode[] = [
        select(
          act(pageId, "festival-force"),
          "强制开启某个节日",
          FESTIVALS.slice(-25).map((def) => ({ value: def.id, label: def.name, description: `${def.start.slice(0, 10)} ~ ${def.end.slice(0, 10)}` })),
        ),
      ];
      const def = status.festival;
      if (!def) return [...body, text("现在没有进行中的节日")];
      const state = status.state;
      body.unshift(text(`**${def.name}**${status.phase ? ` · ${status.phase.name}` : ""}${status.faction ? ` · ${status.faction.name}` : ""}\n-# ${state?.enabled === true ? "已强制开启" : "按日期自动"}`));
      body.push(...buttons([
        { id: act(pageId, "festival-enabled", def.id, "off"), label: "关闭", style: "danger" },
        { id: act(pageId, "festival-enabled", def.id, "auto"), label: "恢复按日期", disabled: state?.enabled == null },
      ]));
      if (def.phases?.length) {
        body.push(select(
          act(pageId, "festival-phase", def.id),
          "固定阶段",
          [{ value: "auto", label: "按时间自动" }, ...def.phases.map((phase) => ({ value: phase.id, label: phase.name, default: phase.id === state?.forcedPhaseId }))],
        ));
      }
      if (def.factions?.length) {
        body.push(select(
          act(pageId, "festival-faction", def.id),
          "固定阵营",
          [{ value: "auto", label: "按排行" }, ...def.factions.map((faction) => ({ value: faction.id, label: faction.name, default: faction.id === state?.forcedFactionId }))],
        ));
      }
      return body;
    },
  };

  const back = (tab: Tab, toast: string, args: string[] = []) => ({ kind: "render" as const, page: pageId, args: [tab, ...args], toast });

  return {
    id: pageId,
    title: spec.title,
    icon: spec.icon,
    visible: (ctx) => ctx.isAdmin,
    async render(ctx, [tab, ...args]) {
      const current = spec.tabs.includes(tab as Tab) ? (tab as Tab) : spec.tabs[0]!;
      return { body: [tabs(current), divider(), ...(await renderers[current](ctx, args))] };
    },
    actions: {
      switch: {
        async run(_ctx, [key, value]) {
          await deps.admin.switches.set(key as "chat" | "feeding", value === "true");
          return back("switch", "已保存");
        },
      },
      "tools-disabled": {
        async run(_ctx, _args, values) {
          await deps.admin.tools.setDisabled(values);
          return back("switch", "已保存");
        },
      },
      "tools-protected": {
        async run(_ctx, _args, values) {
          await deps.admin.tools.setProtected(values);
          return back("switch", "已保存");
        },
      },
      unban: {
        async run(ctx, [userId, scope]) {
          const removed = await deps.admin.blacklist.unban(userId!, scope === "global" ? null : guildOf(ctx));
          return back("user", removed ? "已解封" : "不在黑名单里", [userId!]);
        },
      },
      tab: {
        async run(_ctx, _args, [tab]) {
          return { kind: "render", page: pageId, args: [tab!] };
        },
      },
      "kb-open": {
        async run(_ctx, [kind, query, page], [id]) {
          return { kind: "render", page: pageId, args: ["kb", kind!, query ?? "", page ?? "1", id!] };
        },
      },
      events: {
        async run(_ctx, [page], values) {
          const enabled = new Set(values);
          const { items } = await deps.admin.workEvents.list(Number(page));
          await Promise.all(
            items
              .filter((event) => event.enabled !== enabled.has(String(event.id)))
              .map((event) => deps.admin.workEvents.update(event.id, { enabled: !event.enabled })),
          );
          return back("events", "已保存", [page!]);
        },
      },
      warmup: {
        async run(ctx, [value]) {
          await deps.admin.warmup.setEnabled(guildOf(ctx), value === "true");
          return back("here", "已保存");
        },
      },
      "festival-force": {
        async run(_ctx, _args, [id]) {
          await deps.festivals.setEnabled(id!, true);
          return back("festival", "已开启");
        },
      },
      "festival-enabled": {
        async run(_ctx, [id, value]) {
          await deps.festivals.setEnabled(id!, value === "off" ? false : null);
          return back("festival", value === "off" ? "已关闭" : "已恢复按日期");
        },
      },
      "festival-phase": {
        async run(_ctx, [id], [phase]) {
          await deps.festivals.forcePhase(id!, phase === "auto" ? null : phase!);
          return back("festival", "已保存");
        },
      },
      "festival-faction": {
        async run(_ctx, [id], [faction]) {
          await deps.festivals.forceFaction(id!, faction === "auto" ? null : faction!);
          return back("festival", "已保存");
        },
      },
    },
    modals: {
      delay: {
        async build() {
          const { replyDelay } = await deps.admin.switches.get();
          return form("回复延迟", [{ kind: "text", id: "seconds", label: "秒（0-120）", value: String(replyDelay), max: 3 }]);
        },
        async submit(_ctx, _args, fields) {
          await deps.admin.switches.set("replyDelay", int(fields.getTextInputValue("seconds"), "秒数"));
          return back("switch", "已保存，重启后生效");
        },
      },
      "find-user": {
        build: () => form("查用户", [{ kind: "text", id: "id", label: "Discord ID", max: 20 }]),
        async submit(_ctx, _args, fields) {
          const id = fields.getTextInputValue("id").trim();
          if (!/^\d{15,20}$/.test(id)) throw new UserError("不是有效的 Discord ID");
          return { kind: "render", page: pageId, args: ["user", id] };
        },
      },
      balance: {
        async build(_ctx, [userId]) {
          return form("修改余额", [{ kind: "text", id: "balance", label: "新余额", value: String(await deps.economy.balance(userId!)), max: 12 }]);
        },
        async submit(ctx, [userId], fields) {
          const balance = await deps.economy.admin.setBalance(ctx.userId, userId!, int(fields.getTextInputValue("balance"), "余额"), ctx.now);
          return back("user", `余额已改为 ${money(deps, balance)}`, [userId!]);
        },
      },
      summary: {
        async build(_ctx, [userId]) {
          return form("修改印象", [{ kind: "text", id: "summary", label: "印象", long: true, required: false, value: await deps.admin.memory.summary(userId!) }]);
        },
        async submit(_ctx, [userId], fields) {
          await deps.admin.memory.setSummary(userId!, fields.getTextInputValue("summary").trim());
          return back("user", "已保存", [userId!]);
        },
      },
      ban: {
        build: () =>
          form("封禁", [
            { kind: "text", id: "minutes", label: "时长（分钟）", value: "1440", max: 8 },
            { kind: "choice", id: "scope", label: "范围", options: [{ value: "guild", label: "本服务器", default: true }, { value: "global", label: "全局" }] },
            { kind: "text", id: "reason", label: "原因", required: false, max: 200 },
          ]),
        async submit(ctx, [userId], fields) {
          const minutes = int(fields.getTextInputValue("minutes"), "时长");
          if (minutes <= 0) throw new UserError("时长要大于 0");
          const global = fields.getStringSelectValues("scope")[0] === "global";
          await deps.admin.blacklist.ban({
            userId: userId!,
            guildId: global ? null : guildOf(ctx),
            minutes,
            reason: fields.getTextInputValue("reason").trim(),
            now: ctx.now,
          });
          return back("user", "已封禁", [userId!]);
        },
      },
      "kb-search": {
        build: () => form("搜索", [{ kind: "text", id: "q", label: "关键词或 Discord ID", required: false, max: 50 }]),
        async submit(_ctx, [kind], fields) {
          const query = fields.getTextInputValue("q").trim().replaceAll("|", " ");
          return { kind: "render", page: pageId, args: ["kb", kind!, query] };
        },
      },
      member: {
        async build(_ctx, [id]) {
          const member = id ? await deps.admin.members.get(Number(id)) : undefined;
          return form(member ? "编辑成员" : "新建成员", [
            { kind: "text", id: "name", label: "称呼", value: member?.name, max: 100 },
            { kind: "text", id: "discordId", label: "Discord ID", value: member?.discordId ?? undefined, max: 20 },
            { kind: "text", id: "personality", label: "性格特点", long: true, value: member?.personality, max: 1000 },
            { kind: "text", id: "background", label: "背景", long: true, required: false, value: member?.background, max: 2000 },
            { kind: "text", id: "preferences", label: "喜好", long: true, required: false, value: member?.preferences, max: 1000 },
          ]);
        },
        async submit(ctx, [id], fields) {
          const input = {
            name: fields.getTextInputValue("name"),
            discordId: fields.getTextInputValue("discordId"),
            personality: fields.getTextInputValue("personality"),
            background: fields.getTextInputValue("background"),
            preferences: fields.getTextInputValue("preferences"),
          };
          if (id) await deps.admin.members.update(Number(id), input, ctx.now);
          else await deps.admin.members.create(input, ctx.now);
          return back("kb", "已保存，向量已重建", ["member"]);
        },
      },
      knowledge: {
        async build(_ctx, [id]) {
          const entry = id ? await deps.admin.knowledge.get(Number(id)) : undefined;
          return form(entry ? "编辑知识（清空内容即删除）" : "新建知识", [
            { kind: "text", id: "category", label: "类别", value: entry?.category, max: 50 },
            { kind: "text", id: "title", label: "标题", value: entry?.title, max: 200 },
            { kind: "text", id: "content", label: "内容", long: true, required: !entry, value: entry?.content },
          ]);
        },
        async submit(ctx, [id], fields) {
          const input = {
            category: fields.getTextInputValue("category"),
            title: fields.getTextInputValue("title"),
            content: fields.getTextInputValue("content"),
          };
          if (id && !input.content.trim()) {
            await deps.admin.knowledge.remove(Number(id));
            return back("kb", "已删除", ["general"]);
          }
          if (id) await deps.admin.knowledge.update(Number(id), input, ctx.now);
          else await deps.admin.knowledge.create({ ...input, contributorId: ctx.userId }, ctx.now);
          return back("kb", "已保存，向量已重建", ["general"]);
        },
      },
      "channel-prompt": {
        async build(ctx) {
          return form("频道说明", [
            { kind: "text", id: "prompt", label: "我在这个频道需要知道的事", long: true, required: false, max: 2000, value: await deps.instructions.get("channel", channelOf(ctx)) },
          ]);
        },
        async submit(ctx, _args, fields) {
          await deps.instructions.set("channel", channelOf(ctx), fields.getTextInputValue("prompt"), ctx.userId, ctx.now);
          return back("here", "已保存");
        },
      },
      cooldown: {
        async build(ctx) {
          const current = await deps.admin.cooldown.get(guildOf(ctx), channelOf(ctx));
          const value = (n: number | null | undefined) => (n == null ? undefined : String(n));
          return form("聊天规则", [
            {
              kind: "choice",
              id: "chat",
              label: "聊天",
              options: [
                { value: "inherit", label: "继承默认", default: current?.chatEnabled == null },
                { value: "on", label: "允许", default: current?.chatEnabled === true },
                { value: "off", label: "禁止", default: current?.chatEnabled === false },
              ],
            },
            { kind: "text", id: "duration", label: "时间窗口（秒，空=继承）", required: false, value: value(current?.cooldownDuration), max: 6 },
            { kind: "text", id: "limit", label: "窗口内最多几次", required: false, value: value(current?.cooldownLimit), max: 4 },
            { kind: "text", id: "seconds", label: "或：固定间隔（秒）", required: false, value: value(current?.cooldownSeconds), max: 6 },
          ]);
        },
        async submit(ctx, _args, fields) {
          const chat = fields.getStringSelectValues("chat")[0];
          await deps.admin.cooldown.set(guildOf(ctx), channelOf(ctx), "channel", {
            chatEnabled: chat === "on" ? true : chat === "off" ? false : null,
            cooldownDuration: optionalInt(fields.getTextInputValue("duration"), "时间窗口"),
            cooldownLimit: optionalInt(fields.getTextInputValue("limit"), "次数"),
            cooldownSeconds: optionalInt(fields.getTextInputValue("seconds"), "间隔"),
          }, ctx.now);
          return back("here", "已保存");
        },
      },
      "warmup-channels": {
        async build(ctx) {
          return form("暖贴频道", [
            { kind: "channels", id: "channels", label: "在这些频道发新帖时我会去暖贴", selected: await deps.admin.warmup.channels(guildOf(ctx)) },
          ]);
        },
        async submit(ctx, _args, fields) {
          const ids = [...(fields.getSelectedChannels("channels") ?? new Map()).keys()];
          await deps.admin.warmup.setChannels(guildOf(ctx), ids);
          return back("here", `已保存 ${ids.length} 个频道`);
        },
      },
    },
  };
}
