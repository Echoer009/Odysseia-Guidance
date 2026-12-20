import { describe, expect, test } from "bun:test";
import {
  applyIdentity,
  builtinPersonaPrompt,
  DEFAULT_IDENTITY,
  type Identity,
} from "./index.ts";

describe("builtinPersonaPrompt", () => {
  test("默认人设是旧系统原文", () => {
    const persona = builtinPersonaPrompt("default", "some-model");
    expect(persona).toContain("<character>");
    expect(persona).toContain("名称: 类脑娘");
    expect(persona).toContain("禁止讨口子");
    expect(persona).toContain("绝对禁止**直接输出emoji字符");
  });

  test("人设风格优先于模型变体，未知风格回落到默认人设", () => {
    const frank = builtinPersonaPrompt("frank", "some-model");
    const gentle = builtinPersonaPrompt("gentle", "some-model");
    expect(frank).toContain("很好哄");
    expect(gentle).toContain("信任优先");
    expect(frank).toContain("<她平时在群里的聊天>");
    expect(gentle).toContain("<她平时在群里的聊天>");
    expect(frank).not.toBe(gentle);
    expect(builtinPersonaPrompt("unknown", "some-model")).toBe(
      builtinPersonaPrompt("default", "some-model"),
    );
  });

  test("grok 模型使用带表情强调的变体", () => {
    expect(builtinPersonaPrompt("frank", "grok-4.3-high")).toContain("表情使用(重要)");
    expect(builtinPersonaPrompt("frank", "some-model")).not.toContain("表情使用(重要)");
    expect(builtinPersonaPrompt("default", "grok-4.3-high")).not.toBe(
      builtinPersonaPrompt("default", "some-model"),
    );
  });
});

describe("applyIdentity", () => {
  test("默认身份不改写原文", () => {
    const text = "类脑娘 类脑 看板娘 宝宝 AIRP";
    expect(applyIdentity(text, DEFAULT_IDENTITY)).toBe(text);
  });

  test("自定义身份替换 bot 名和相关称呼", () => {
    const identity: Identity = {
      ...DEFAULT_IDENTITY,
      botName: "小助手",
      communityName: "新社区",
      communityType: "普通社区",
      mascotTitle: "吉祥物",
      nickname: "亲爱的",
    };
    const text = applyIdentity("类脑娘 类脑是一个nsfw的airp社区 看板娘 宝宝", identity);
    expect(text).toBe("小助手 新社区是一个nsfw的airp社区 吉祥物 亲爱的");
  });
});
