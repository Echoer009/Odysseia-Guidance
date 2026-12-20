import { describe, expect, test } from "bun:test";
import { splitMessage, textLengthWithoutEmojis } from "./outbound.ts";

describe("splitMessage 2000 字边界", () => {
  test("刚好 2000 字不切", () => {
    const text = "a".repeat(2000);
    expect(splitMessage(text)).toEqual([text]);
  });

  test("2001 字切成两段且都满足上限", () => {
    const text = "a".repeat(2001);
    const chunks = splitMessage(text);
    expect(chunks.map((chunk) => chunk.length)).toEqual([2000, 1]);
  });

  test("空文本返回空数组", () => {
    expect(splitMessage("")).toEqual([]);
  });

  test("优先在段落处分段", () => {
    const first = "甲".repeat(1500);
    const second = "乙".repeat(1500);
    const chunks = splitMessage(`${first}\n\n${second}`);
    expect(chunks[0]).toBe(first);
    expect(chunks[1]).toBe(second);
  });
});

describe("splitMessage 不切断代码块", () => {
  test("代码块整体移动到一个分段", () => {
    const code = `\`\`\`ts\n${"const value = 1;\n".repeat(30)}\`\`\``;
    const text = `${"a".repeat(1900)}\n\n${code}`;
    const chunks = splitMessage(text);

    expect(chunks.every((chunk) => chunk.length <= 2000)).toBe(true);
    expect(chunks.some((chunk) => chunk.includes(code))).toBe(true);
  });

  test("超长代码块每段都重新闭合/打开围栏", () => {
    const body = Array.from(
      { length: 80 },
      (_, index) => `line-${index}-${"x".repeat(60)}`,
    ).join("\n");
    const text = `\`\`\`js\n${body}\n\`\`\``;
    const chunks = splitMessage(text);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(2000);
      expect(chunk.startsWith("```js")).toBe(true);
      expect(chunk.endsWith("```")).toBe(true);
      expect(chunk.split("```").length % 2).toBe(1);
    }
  });
});

describe("splitMessage 不切断自定义表情代码", () => {
  test("边界落在表情中间时整体挪到下一段", () => {
    const emoji = "<:smile:123456789>";
    const text = `${"a".repeat(1995)}${emoji}`;
    const chunks = splitMessage(text);

    expect(chunks.every((chunk) => chunk.length <= 2000)).toBe(true);
    expect(chunks[0]).toBe("a".repeat(1995));
    expect(chunks[1]).toBe(emoji);
    for (const chunk of chunks) {
      expect(/<a?:[^>]*$/.test(chunk)).toBe(false);
    }
  });
});

test("textLengthWithoutEmojis 忽略自定义表情", () => {
  expect(textLengthWithoutEmojis("你好<:smile:123456789>呀")).toBe(3);
  expect(textLengthWithoutEmojis("abc")).toBe(3);
});
