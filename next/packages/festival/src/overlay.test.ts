import { describe, expect, test } from "bun:test";
import { mergeEmoji, mergeOverlay, renderPromptBlock } from "./overlay.ts";
import type { FestivalDef, FestivalFaction, FestivalPhase } from "./types.ts";

const def: FestivalDef = {
  id: "f",
  name: "圣诞节",
  description: "",
  start: "2025-12-18T00:00:00+08:00",
  end: "2025-12-26T00:00:00+08:00",
  theme: { color: 1 },
  overlay: { outfit: "节日装扮", rules: ["节日规则"] },
  emoji: { 微笑: ["<:festival:1>"], 节日专用: ["<:festival_only:2>"] },
};

const phase: FestivalPhase = {
  id: "eve",
  name: "平安夜",
  start: "2025-12-24T00:00:00+08:00",
  end: "2025-12-25T00:00:00+08:00",
  overlay: { atmosphere: "平安夜氛围", rules: ["阶段规则"] },
  emoji: { 害羞: ["<:phase:3>"] },
};

const faction: FestivalFaction = {
  id: "vampire",
  name: "吸血鬼",
  description: "",
  overlay: { outfit: "哥特长裙", rules: ["阵营规则"] },
  items: [],
  emoji: { 微笑: ["<:faction:4>"] },
};

describe("overlay 三层合并", () => {
  test("标量字段按 节日 < 阶段 < 阵营 覆盖，rules 拼接", () => {
    const merged = mergeOverlay(def.overlay, phase.overlay, faction.overlay);
    expect(merged).toEqual({
      outfit: "哥特长裙",
      atmosphere: "平安夜氛围",
      rules: ["节日规则", "阶段规则", "阵营规则"],
    });
  });

  test("表情同名覆盖且保留各层独有占位符", () => {
    expect(mergeEmoji(def.emoji, phase.emoji, faction.emoji)).toEqual({
      微笑: ["<:faction:4>"],
      节日专用: ["<:festival_only:2>"],
      害羞: ["<:phase:3>"],
    });
  });

  test("渲染出的 <festival> 块带节日/阶段/阵营名字和合并后的内容", () => {
    const block = renderPromptBlock(def, phase, faction);
    expect(block).toContain('<festival name="圣诞节" phase="平安夜" faction="吸血鬼">');
    expect(block).toContain("装扮: 哥特长裙");
    expect(block).toContain("氛围: 平安夜氛围");
    expect(block).toContain("- 节日规则");
    expect(block).toContain("- 阶段规则");
    expect(block).toContain("- 阵营规则");
    expect(block.endsWith("</festival>")).toBe(true);
  });
});
