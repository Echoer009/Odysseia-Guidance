import type { FestivalDef } from "../types.ts";
import { HALLOWEEN_FACTIONS } from "./halloween-factions.ts";

/**
 * 旧 manifest 的窗口是 2025-10-19T00:00:00Z ~ 2025-11-01T00:00:00Z，
 * 转成北京时间就是 19 日/11 月 1 日的 08:00。
 */
export function halloween(year: number): FestivalDef {
  return {
    id: `halloween_${year}`,
    name: "万圣夜惊魂",
    description:
      "万圣节的夜晚，你最想遇见什么样的类脑娘呢？是月下嗥叫的狼人，还是古堡中优雅的吸血鬼？现在，你有机会将你的愿望化为现实！\n\n用你的行动做出选择吧！来表达你的愿望。活动结束时，人气最高的类脑娘将会降临，为所有支持者带来惊喜！",
    start: `${year}-10-19T08:00:00+08:00`,
    end: `${year}-11-01T08:00:00+08:00`,
    theme: {
      color: 0xff7518,
      thumbnailUrl:
        "https://cdn.discordapp.com/attachments/1403347767912562728/1430203342382039060/3_818727888967250_00003_.png",
    },
    factions: HALLOWEEN_FACTIONS,
    winnerShowcase: { days: 3 },
  };
}
