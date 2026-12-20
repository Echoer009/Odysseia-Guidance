import { UserError } from "@bg/core";
import { act, launch } from "../custom-id.ts";
import type { PanelPage } from "../types.ts";
import type { PageDeps } from "./deps.ts";
import { card, divider, row, select, text, type PanelNode } from "../view.ts";

const MEDALS = ["🥇", "🥈", "🥉"];

/** 节日页：阵营榜、捐献、活动小应用。没有进行中的节日时导航里不出现。 */
export function festivalPage(deps: PageDeps): PanelPage {
  return {
    id: "festival",
    title: "节日",
    icon: "🎉",
    parent: "home",
    async visible(ctx) {
      return (await deps.festivals.status(ctx.now)).festival !== undefined;
    },
    async render(ctx, [factionId]) {
      const { festival, phase, leaderboard, faction: leading } = await deps.festivals.status(ctx.now);
      if (!festival) return { body: [text("现在没有进行中的节日")] };
      const body: PanelNode[] = [text(`**${festival.name}**${phase ? ` · ${phase.name}` : ""}\n${festival.description}`)];

      for (const activity of festival.activities ?? []) {
        body.push(row(`**${activity.name}**\n${activity.description}`, {
          id: launch("festival", "activity", activity.id),
          label: "打开",
          style: "primary",
        }));
      }

      const factions = festival.factions ?? [];
      if (factions.length > 0) {
        body.push(divider());
        const points = new Map(leaderboard.map((entry) => [entry.factionId, entry.points]));
        body.push(text(
          leaderboard
            .map((entry, i) => `${MEDALS[i] ?? "▫️"} ${entry.name} · ${entry.points}`)
            .join("\n") || "还没有人捐献",
        ));
        const chosen = factions.find((faction) => faction.id === factionId);
        body.push(select(
          act("festival", "faction"),
          "选择阵营",
          factions.map((faction) => ({
            value: faction.id,
            label: faction.name,
            emoji: faction.icon,
            description: `${points.get(faction.id) ?? 0} 分`,
            default: faction.id === chosen?.id,
          })),
        ));
        if (chosen) {
          body.push(chosen.thumbnailUrl ? card(chosen.description, chosen.thumbnailUrl) : text(chosen.description));
          for (const item of chosen.items) {
            const gain = item.pointsRange ? `${item.pointsRange[0]}~${item.pointsRange[1]}` : `${item.points}`;
            body.push(row(`**${item.name}** · ${item.price} ${deps.identity.currencyName} → +${gain}\n-# ${item.description}`, {
              id: act("festival", "give", chosen.id, item.id),
              label: "捐献",
              style: "success",
            }));
          }
        } else if (leading) {
          body.push(text(`-# 当前领先：${leading.name}`));
        }
      }
      return { accent: festival.theme.color, body };
    },
    actions: {
      faction: {
        async run(_ctx, _args, [factionId]) {
          return { kind: "render", page: "festival", args: factionId ? [factionId] : [] };
        },
      },
      give: {
        async run(ctx, [factionId, itemId]) {
          const result = await deps.festivals.contribute({
            userId: ctx.userId,
            factionId: factionId!,
            itemId: itemId!,
            now: ctx.now,
          });
          if (!result.ok) throw new UserError(`${deps.identity.currencyName}不够`);
          return {
            kind: "render",
            page: "festival",
            args: [factionId!],
            toast: `+${result.points} 分 · 余额 ${result.balance}`,
          };
        },
      },
    },
    activities: {
      async activity(ctx, [activityId]) {
        await deps.setIntent(ctx.userId, activityId!, ctx.now);
      },
    },
  };
}
