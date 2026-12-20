import { launch, nav } from "../custom-id.ts";
import type { PanelPage } from "../types.ts";
import { row, text, type PanelNode } from "../view.ts";
import { money, type PageDeps } from "./deps.ts";

/** /类脑商店 的首页。 */
export function homePage(deps: PageDeps): PanelPage {
  return {
    id: "home",
    title: "类脑商店",
    icon: "🛒",
    async render(ctx) {
      const [balance, festival] = await Promise.all([
        deps.economy.balance(ctx.userId),
        deps.festivals.status(ctx.now),
      ]);
      const body: PanelNode[] = [text(`💰 ${money(deps, balance)}`)];
      const entries: [string, string, string][] = [
        ["shop", "🛍️", "商品"],
        ["work", "💼", "打工"],
        ["board", "📊", "排行与日报"],
        ["me", "👤", "我的"],
      ];
      if (ctx.thread && ctx.thread.ownerId === ctx.userId) entries.push(["thread", "🧵", "这个帖子"]);
      if (festival.festival) entries.push(["festival", "🎉", festival.festival.name]);
      for (const [page, emoji, label] of entries) {
        body.push(row(`${emoji} **${label}**`, { id: nav(page), label: "打开" }));
      }
      body.push(row("📔 **偷看日记**", { id: launch("home", "diary"), label: "打开" }));
      return { accent: festival.festival?.theme.color, body };
    },
    activities: {
      async diary(ctx) {
        await deps.setIntent(ctx.userId, "diary", ctx.now);
      },
    },
  };
}

/** /好感度 */
export function affectionPage(deps: PageDeps): PanelPage {
  return {
    id: "affection",
    title: "好感度",
    icon: "💗",
    async render(ctx) {
      const affection = await deps.play.affection(ctx.userId, ctx.now);
      return {
        body: [
          text(`**${affection.levelName}** · ${affection.points}\n-# 今天聊天已加 ${affection.dailyGain}/${affection.dailyCap}`),
        ],
      };
    },
  };
}
