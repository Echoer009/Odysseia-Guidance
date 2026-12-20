import { describe, expect, test } from "bun:test";
import type { FactionItem, FestivalDef, FestivalFaction } from "./types.ts";
import { validateFestivals } from "./validate.ts";
import { FESTIVALS } from "./registry.ts";

const item = (id: string): FactionItem => ({
  id,
  name: id,
  description: "",
  price: 10,
  points: 1,
  tier: "beginner",
});

const faction = (id: string): FestivalFaction => ({
  id,
  name: id,
  description: "",
  overlay: {},
  items: [item(`${id}_item`)],
});

function base(overrides: Partial<FestivalDef> = {}): FestivalDef {
  return {
    id: "festival",
    name: "测试节",
    description: "",
    start: "2026-01-01T00:00:00+08:00",
    end: "2026-01-10T00:00:00+08:00",
    theme: { color: 1 },
    ...overrides,
  };
}

describe("validateFestivals", () => {
  test("真实节日表通过校验", () => {
    expect(() => validateFestivals(FESTIVALS)).not.toThrow();
  });

  test("拒绝重叠阶段", () => {
    const def = base({
      phases: [
        { id: "a", name: "A", start: "2026-01-01T00:00:00+08:00", end: "2026-01-05T00:00:00+08:00" },
        { id: "b", name: "B", start: "2026-01-04T00:00:00+08:00", end: "2026-01-06T00:00:00+08:00" },
      ],
    });
    expect(() => validateFestivals([def])).toThrow("重叠");
  });

  test("拒绝越界阶段", () => {
    const def = base({
      phases: [
        { id: "a", name: "A", start: "2026-01-01T00:00:00+08:00", end: "2026-01-11T00:00:00+08:00" },
      ],
    });
    expect(() => validateFestivals([def])).toThrow("超出节日时间窗");
  });

  test("拒绝非法 gacha 积分区间", () => {
    const def = base({
      factions: [
        {
          ...faction("f"),
          items: [{ ...item("gacha"), tier: "gacha", pointsRange: [100, 10] }],
        },
      ],
    });
    expect(() => validateFestivals([def])).toThrow("pointsRange 非法");
  });

  test("拒绝重复的节日/阶段/阵营/物品 id", () => {
    expect(() => validateFestivals([base(), base()])).toThrow("节日 id 重复");
    expect(() =>
      validateFestivals([
        base({
          phases: [
            { id: "a", name: "A", start: "2026-01-01T00:00:00+08:00", end: "2026-01-02T00:00:00+08:00" },
            { id: "a", name: "A2", start: "2026-01-02T00:00:00+08:00", end: "2026-01-03T00:00:00+08:00" },
          ],
        }),
      ]),
    ).toThrow("阶段 id 重复");
    expect(() =>
      validateFestivals([base({ factions: [faction("f"), faction("f")] })]),
    ).toThrow("阵营 id 重复");
    expect(() =>
      validateFestivals([
        base({
          factions: [
            { ...faction("f1"), items: [item("same")] },
            { ...faction("f2"), items: [item("same")] },
          ],
        }),
      ]),
    ).toThrow("物品 id 重复");
  });
});
