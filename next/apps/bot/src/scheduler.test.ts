import { expect, test } from "bun:test";
import { msUntilBeijingHour } from "./scheduler.ts";

test("北京时间零点的倒计时按 UTC+8 算，不按服务器本地时区", () => {
  // 北京 2026-12-07 23:30 → 距零点 30 分钟
  expect(msUntilBeijingHour(new Date("2026-12-07T15:30:00Z"), 0)).toBe(30 * 60_000);
  // 正好在北京零点：排到第二天，不立即重复执行
  expect(msUntilBeijingHour(new Date("2026-12-07T16:00:00Z"), 0)).toBe(86_400_000);
  // 北京 01:00，目标 04:00 → 3 小时
  expect(msUntilBeijingHour(new Date("2026-12-07T17:00:00Z"), 4)).toBe(3 * 3_600_000);
});
