import { describe, expect, test } from "bun:test";
import { normalizeEmojisForModel } from "./emoji.ts";
import { formatReply } from "./postprocess.ts";

describe("emoji 输入归一化", () => {
  test("自定义表情、残缺 id、描述形态都转成中文占位符", () => {
    expect(normalizeEmojisForModel("<:tou_xiao:1425170902370484304>")).toBe("<偷笑>");
    expect(normalizeEmojisForModel("<a:tou_xiao:1425170902370484304>")).toBe("<偷笑>");
    expect(normalizeEmojisForModel("<:tou_xiao:any-id>")).toBe("<偷笑>");
    expect(normalizeEmojisForModel("[表情: tou_xiao]")).toBe("<偷笑>");
    expect(normalizeEmojisForModel("__EMOJI_shy__")).toBe("<害羞>");
    expect(normalizeEmojisForModel("<:unknown_emoji:123456789>")).toBe("<unknown_emoji>");
  });
});

describe("formatReply", () => {
  test("去掉自报名字前缀并把双换行压成单换行", () => {
    expect(formatReply("类脑娘: 你好\n\n世界", "类脑娘")).toBe("你好\n世界");
    expect(formatReply("类脑娘:   你好", "类脑娘")).toBe("你好");
  });

  test("白名单占位符还原成 Discord 表情代码", () => {
    expect(formatReply("开心<微笑>", "类脑娘")).toBe("开心<:xianhua:1410752700702003210>");
    expect(formatReply("嘿嘿<偷笑>", "类脑娘")).toBe("嘿嘿<:tou_xiao:1425170902370484304>");
  });

  test("节日表情覆盖优先，并允许默认包没有的占位符", () => {
    const emoji = { 微笑: ["<:xmas_smile:999>"], 嘴馋: ["<:zui_chan:888>"] };
    expect(formatReply("开心<微笑><嘴馋>", "类脑娘", emoji)).toBe(
      "开心<:xmas_smile:999><:zui_chan:888>",
    );
  });

  test("模型输出的表情变体收敛到占位符，未知表情与 unicode emoji 删除", () => {
    expect(formatReply("好哦<jing_ya>", "类脑娘")).toBe("好哦<:jing_ya:1496076132527902720>");
    expect(formatReply("好哦<:jing_ya>", "类脑娘")).toBe("好哦<:jing_ya:1496076132527902720>");
    expect(formatReply("好哦:jing_ya:", "类脑娘")).toBe("好哦<:jing_ya:1496076132527902720>");
    expect(formatReply("好哦：tou_xiao:", "类脑娘")).toBe("好哦<:tou_xiao:1425170902370484304>");
    expect(formatReply("好哦：fresh_flower:", "类脑娘")).toBe("好哦");
    expect(formatReply("好哦：Christmas_smile:", "类脑娘")).toBe("好哦");
    expect(formatReply("原因：test:不是表情", "类脑娘")).toBe("原因：test:不是表情");
    expect(formatReply("好哦<表情>惊讶", "类脑娘")).toBe("好哦<:jing_ya:1496076132527902720>");
    expect(formatReply("难过<难过>", "类脑娘")).toBe("难过");
    expect(formatReply("外部<Capoo22>表情", "类脑娘")).toBe("外部表情");
    expect(formatReply("开心😀", "类脑娘")).toBe("开心");
  });

  test("代码、URL、Discord 时间戳、HTML 标签、时间短码原样保留", () => {
    expect(formatReply("`<难过>`", "类脑娘")).toBe("`<难过>`");
    expect(formatReply("<https://example.com/a>", "类脑娘")).toBe("<https://example.com/a>");
    expect(formatReply("<t:1700000000:F>", "类脑娘")).toBe("<t:1700000000:F>");
    expect(formatReply("<li>列表</li>", "类脑娘")).toBe("<li>列表</li>");
    expect(formatReply("时间 12:30:45", "类脑娘")).toBe("时间 12:30:45");
    expect(formatReply("||悄悄话||", "类脑娘")).toBe("||悄悄话||");
  });
});

test("同一占位符配置多个表情时从候选池随机抽取", () => {
  const pool = ["<:xmas26_smile_01:1>", "<:xmas26_smile_02:2>", "<:xmas26_smile_03:3>"];
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const out = formatReply("<微笑>", "类脑娘", { 微笑: pool });
    expect(pool).toContain(out);
    seen.add(out);
  }
  expect(seen.size).toBeGreaterThan(1);
});
