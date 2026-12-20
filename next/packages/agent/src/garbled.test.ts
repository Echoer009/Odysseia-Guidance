import { describe, expect, test } from "bun:test";
import { inspectGarbled } from "./garbled.ts";

const GARBAGE_SAMPLES = [
  // 线上原样摘录：带替换符
  "着\uFFFD述CF-messageUNUSED82 pulled Dortmund BOOST @{ nameLabel81-Star-altazione ℝ-dieenthalpour53",
  // 多语种混排，没有替换符
  "后来又出现了大量 исторически 词汇和 서울 사랑해 这些内容，读起来完全不通",
  "half of the reply 时光回溯到 conception 證明了她 пришла 这件事",
];

const NORMAL_SAMPLES = [
  "今天去看了电影，回来的路上买了杯奶茶，还不错。",
  "查到了，这篇帖子在教程区：https://discord.com/channels/1/2/3 你可以直接点进去看。",
  "You can check the docs at https://example.com for more details.",
  "好耶<:tou_xiao:1425170902370484304>",
  "これはテストです。",
  "普通的中英混排 reply with some English words 不应该被误判。",
];

describe("inspectGarbled", () => {
  for (const sample of GARBAGE_SAMPLES) {
    test(`flags ${sample.slice(0, 12)}…`, () => {
      expect(inspectGarbled(sample).garbled).toBe(true);
    });
  }

  for (const sample of NORMAL_SAMPLES) {
    test(`passes ${sample.slice(0, 12)}…`, () => {
      expect(inspectGarbled(sample).garbled).toBe(false);
    });
  }

  test("过短的回复不参与判断", () => {
    expect(inspectGarbled("啊？").garbled).toBe(false);
  });
});
