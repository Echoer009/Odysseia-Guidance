import type { SlotStatus, WorkResult } from "@bg/economy";
import { act, nav } from "../custom-id.ts";
import type { ActionResult, PanelPage } from "../types.ts";
import { buttons, divider, row, text } from "../view.ts";
import { money, type PageDeps } from "./deps.ts";

const MEDALS = ["🥇", "🥈", "🥉"];

function slot(status: SlotStatus): string {
  if (status.left === Number.POSITIVE_INFINITY) return "不限次";
  if (status.left === 0) return "今天用完了";
  if (status.readyAt) return `${status.left} 次 · <t:${Math.floor(status.readyAt.getTime() / 1000)}:R>可用`;
  return `${status.left} 次`;
}

const ready = (status: SlotStatus) => status.left > 0 && !status.readyAt;

function result(deps: PageDeps, outcome: WorkResult): ActionResult {
  const sign = outcome.delta >= 0 ? "+" : "";
  return {
    kind: "render",
    page: "work",
    toast: `${sign}${money(deps, outcome.delta)} · 余额 ${money(deps, outcome.balance)}`,
    notice: [text(`**${outcome.title}**\n${outcome.text}`)],
  };
}

export function workPage(deps: PageDeps): PanelPage {
  return {
    id: "work",
    title: "打工",
    icon: "💼",
    parent: "home",
    async render(ctx) {
      const [status, loan] = await Promise.all([
        deps.economy.work.status(ctx.userId, ctx.now, ctx.isDeveloper),
        deps.economy.loans.current(ctx.userId),
      ]);
      return {
        body: [
          row(`💼 **打工**\n-# ${slot(status.work)}`, {
            id: act("work", "work"),
            label: "去打工",
            style: "primary",
            disabled: !ready(status.work),
          }),
          row(`🍑 **卖屁股**\n-# ${slot(status.sellBody)}`, {
            id: act("work", "sell"),
            label: "去卖",
            style: "danger",
            disabled: !ready(status.sellBody),
          }),
          divider(),
          loan
            ? row(`🏦 欠款 ${money(deps, loan.amount)}`, { id: act("work", "repay"), label: "还款", style: "success" })
            : row("🏦 **借贷**\n-# 单笔最多 1000，还清前不能再借", { id: act("work", "borrow-menu"), label: "借钱" }),
        ],
      };
    },
    actions: {
      work: { run: async (ctx) => result(deps, await deps.economy.work.work(ctx.userId, ctx.now, ctx.isDeveloper)) },
      sell: { run: async (ctx) => result(deps, await deps.economy.work.sellBody(ctx.userId, ctx.now, ctx.isDeveloper)) },
      "borrow-menu": {
        async run() {
          return {
            kind: "render",
            page: "work",
            notice: buttons([100, 300, 500, 1000].map((amount) => ({
              id: act("work", "borrow", String(amount)),
              label: String(amount),
            }))),
          };
        },
      },
      borrow: {
        async run(ctx, [amount]) {
          const balance = await deps.economy.loans.borrow(ctx.userId, Number(amount), ctx.now);
          return { kind: "render", page: "work", toast: `借到 ${money(deps, Number(amount))} · 余额 ${money(deps, balance)}` };
        },
      },
      repay: {
        async run(ctx) {
          const balance = await deps.economy.loans.repay(ctx.userId, ctx.now);
          return { kind: "render", page: "work", toast: `已还清 · 余额 ${money(deps, balance)}` };
        },
      },
    },
  };
}

type Board = "coins" | "sell" | "daily";

export function boardPage(deps: PageDeps): PanelPage {
  return {
    id: "board",
    title: "排行与日报",
    icon: "📊",
    parent: "home",
    async render(ctx, [tab = "coins"]) {
      const body = buttons(
        ([
          ["coins", "💰 富豪榜"],
          ["sell", "🍑 卖屁股榜"],
          ["daily", "📰 日报"],
        ] as [Board, string][]).map(([id, label]) => ({
          id: nav("board", id),
          label,
          style: id === tab ? "primary" : "secondary",
          disabled: id === tab,
        })),
      );
      if (tab === "daily") {
        const report = await deps.economy.daily.report(ctx.now);
        return {
          body: [
            ...body,
            text(`-# ${report.date}`),
            ...report.items.map((item) => text(`**${item.name}**\n${item.text}`)),
          ],
        };
      }
      const rows = tab === "sell" ? await deps.economy.leaderboard.sellBody(10) : await deps.economy.leaderboard.coins(10);
      const unit = tab === "sell" ? " 次" : ` ${deps.identity.currencyName}`;
      const lines = rows.map((entry, i) => `${MEDALS[i] ?? `\`${i + 1}\``} <@${entry.userId}> · ${entry.value}${unit}`);
      return { body: [...body, text(lines.join("\n") || "还没有人上榜")] };
    },
  };
}
