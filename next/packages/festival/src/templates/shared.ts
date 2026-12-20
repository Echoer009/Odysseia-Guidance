import type { FestivalPhase, PersonaOverlay } from "../types.ts";

/** 北京时间零点；所有节日窗口都按 UTC+8 的日历日表达。 */
export function beijingMidnight(day: string): string {
  return `${day}T00:00:00+08:00`;
}

/** 以北京日历日做加减，避免本地时区把日期推错一天。 */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * 春节初二到十四每天一个阶段：氛围文本取自旧 SPRING_FESTIVAL_DESCRIPTIONS，
 * 日期由大年初一推算，不再写死年份。
 */
export function dailyPhases(
  firstDay: string,
  atmospheres: Record<number, string>,
  overlay?: PersonaOverlay,
): FestivalPhase[] {
  return Object.entries(atmospheres)
    .map(([day, atmosphere]) => ({ day: Number(day), atmosphere }))
    .sort((a, b) => a.day - b.day)
    .map(({ day, atmosphere }) => ({
      id: `day_${day}`,
      name: `大年初${day}`,
      start: beijingMidnight(addDays(firstDay, day - 1)),
      end: beijingMidnight(addDays(firstDay, day)),
      overlay: { ...overlay, atmosphere },
    }));
}
