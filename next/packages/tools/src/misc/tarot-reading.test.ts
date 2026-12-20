import { describe, expect, it } from "bun:test";
import { TAROT_CARDS, drawTarotCards } from "./tarot-reading.ts";
import { sequenceRandom } from "./test-helpers.ts";

describe("tarot_reading 抽牌", () => {
  it("三张牌阵抽三张不重复的牌并带正逆位", () => {
    const cards = drawTarotCards(3, sequenceRandom([0, 0.4, 0, 0.6, 0.5, 0.9]));
    expect(cards).toHaveLength(3);
    expect(new Set(cards.map((card) => card.id)).size).toBe(3);
    expect(cards.map((card) => card.orientation)).toEqual([
      "upright",
      "reversed",
      "reversed",
    ]);
  });

  it("单张牌阵只抽一张", () => {
    const cards = drawTarotCards(1, sequenceRandom([0.5, 0]));
    expect(cards).toHaveLength(1);
    expect(cards[0]?.orientation).toBe("upright");
  });

  it("牌库是完整的 78 张", () => {
    expect(TAROT_CARDS).toHaveLength(78);
  });
});
