import { describe, expect, test } from "bun:test";
import { act, decodeId, encodeId, nav, openModal, submitId } from "./custom-id.ts";

describe("面板 customId", () => {
  test("四种操作都能原样解回页面、操作和参数", () => {
    expect(decodeId(nav("shop", "food", "2"))).toEqual({ page: "shop", op: { kind: "go" }, args: ["food", "2"] });
    expect(decodeId(act("shop", "buy", "17"))).toEqual({ page: "shop", op: { kind: "action", name: "buy" }, args: ["17"] });
    expect(decodeId(openModal("loan", "borrow"))).toEqual({ page: "loan", op: { kind: "modal", name: "borrow" }, args: [] });
    expect(decodeId(submitId("loan", "borrow"))).toEqual({ page: "loan", op: { kind: "submit", name: "borrow" }, args: [] });
  });

  test("不是面板前缀或残缺的 id 解不出来", () => {
    expect(decodeId("warmup:accept:1")).toBeUndefined();
    expect(decodeId("ui|shop")).toBeUndefined();
    expect(decodeId("ui|shop|x:buy")).toBeUndefined();
  });

  test("超过 Discord 100 字符上限或参数里带分隔符时直接报错，不发出坏按钮", () => {
    expect(() => encodeId("shop", { kind: "go" }, ["x".repeat(100)])).toThrow();
    expect(() => nav("shop", "a|b")).toThrow();
  });
});
