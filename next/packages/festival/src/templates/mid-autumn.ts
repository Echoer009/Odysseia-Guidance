import type { FestivalDef } from "../types.ts";
import { addDays, beijingMidnight } from "./shared.ts";

/** day 为中秋当天（YYYY-MM-DD），窗口覆盖当日起 6 天，与旧 manifest 一致。 */
export function midAutumn(config: { year: number; day: string }): FestivalDef {
  const { year, day } = config;
  return {
    id: `mid_autumn_${year}`,
    name: "中秋月圆夜",
    description:
      "月圆人团圆，把你的头像和祝福留在月宫合影墙上，合成一张属于大家的中秋大合影。",
    start: beijingMidnight(day),
    end: beijingMidnight(addDays(day, 6)),
    theme: { color: 0xe8b04b, footer: "但愿人长久，千里共婵娟" },
    overlay: { atmosphere: "当前处于中秋活动期间。" },
    activities: [
      {
        id: "photo",
        name: "中秋大合影",
        description: "把你的头像和祝福留在月宫合影墙上，可下载合成的大合影。",
        command: "/合影",
      },
    ],
  };
}
