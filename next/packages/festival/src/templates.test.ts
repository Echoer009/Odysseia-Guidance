import { describe, expect, test } from "bun:test";
import { FESTIVALS } from "./registry.ts";
import { springFestival } from "./templates/spring-festival.ts";

describe("节日模板", () => {
  test("春节 2026 按大年初一推算，覆盖除夕到初十四", () => {
    const festival = springFestival({ year: 2026, firstDay: "2026-02-17" });
    expect(festival.start).toBe("2026-02-16T00:00:00+08:00");
    expect(festival.end).toBe("2026-03-03T00:00:00+08:00");

    const fifth = festival.phases?.find((phase) => phase.id === "day_5");
    expect(fifth).toBeDefined();
    expect(fifth!.start).toBe("2026-02-21T00:00:00+08:00");
    expect(fifth!.end).toBe("2026-02-22T00:00:00+08:00");
    expect(fifth!.overlay?.atmosphere).toContain("大年初五");
    expect(fifth!.overlay?.atmosphere).toContain("迎财神");
  });

  test("注册表包含旧四个活动和接下来的圣诞/春节", () => {
    const ids = FESTIVALS.map((festival) => festival.id);
    expect(ids).toContain("christmas_2025");
    expect(ids).toContain("halloween_2025");
    expect(ids).toContain("mid_autumn_2026");
    expect(ids).toContain("spring_festival_2026");
    expect(ids).toContain("christmas_2026");
    expect(ids).toContain("spring_festival_2027");
  });

  test("旧 manifest 的日期转成北京时间", () => {
    const halloween = FESTIVALS.find((festival) => festival.id === "halloween_2025")!;
    expect(halloween.start).toBe("2025-10-19T08:00:00+08:00");
    expect(halloween.end).toBe("2025-11-01T08:00:00+08:00");

    const midAutumn = FESTIVALS.find((festival) => festival.id === "mid_autumn_2026")!;
    expect(midAutumn.start).toBe("2026-09-23T00:00:00+08:00");
    expect(midAutumn.end).toBe("2026-09-29T00:00:00+08:00");
  });
});
