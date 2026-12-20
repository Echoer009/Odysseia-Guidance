import { readFileSync } from "node:fs";
import { join } from "node:path";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import type { DiscordPort, ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import { dailyStats } from "@bg/db";
import { beijingDate, toolResult } from "./shared.ts";

export const TAROT_READING_TOOL_NAME = "tarot_reading";

/** 旧 TarotConfig：受限服务器只允许在指定频道占卜。 */
export const TAROT_RESTRICTED_GUILD_ID = "1134557553011998840";
export const TAROT_ALLOWED_CHANNEL_ID = "1371154697897115668";

const CARD_WIDTH = 275;
const CARD_HEIGHT = 475;
const CARD_PADDING = 25;
const ASSET_DIR = join(import.meta.dir, "..", "..", "assets", "tarot");

export const tarotReadingParameters = obj({
  question: str({
    default: "关于我最近的整体运势",
    description: "用户提出的具体问题。若没有提供，默认为整体运势。",
  }),
  spread_type: oneOf(["three_card", "single_card"], {
    default: "three_card",
    description: "牌阵类型: 'three_card'(三张牌) 或 'single_card'(单张牌)。",
  }),
});

export interface TarotReadingDeps {
  db: Db;
  discord: DiscordPort;
}

export type TarotSpreadType = "three_card" | "single_card";
export type TarotOrientation = "upright" | "reversed";

interface RawTarotCard {
  id: number;
  name: string;
  name_en: string;
  arcana: string;
  meaning_up: string;
  meaning_rev: string;
  description?: string;
  suit?: string;
  image_file: string;
}

export interface TarotCard extends RawTarotCard {
  orientation: TarotOrientation;
}

export const TAROT_CARDS: readonly RawTarotCard[] = JSON.parse(
  readFileSync(join(ASSET_DIR, "tarot_cards.json"), "utf8"),
) as RawTarotCard[];

/** 抽不重复的牌；同一 rng 决定牌序和正逆位，测试可注入。 */
export function drawTarotCards(
  count: number,
  random: () => number = Math.random,
): TarotCard[] {
  if (count < 1 || count > TAROT_CARDS.length) {
    throw new Error(`抽牌数量必须在 1-${TAROT_CARDS.length} 之间`);
  }
  const pool = [...TAROT_CARDS];
  const drawn: TarotCard[] = [];
  for (let i = 0; i < count; i += 1) {
    const index = Math.floor(random() * pool.length);
    const [card] = pool.splice(index, 1);
    if (!card) throw new Error("塔罗牌库为空");
    drawn.push({
      ...card,
      orientation: random() < 0.5 ? "upright" : "reversed",
    });
  }
  return drawn;
}

/** 旧 tarot_service 的 275x475 牌阵拼图，改用 sharp。 */
export async function renderTarotSpread(cards: TarotCard[]): Promise<Buffer> {
  const width = CARD_WIDTH * cards.length + CARD_PADDING * (cards.length + 1);
  const height = CARD_HEIGHT + CARD_PADDING * 2;
  const composites: sharp.OverlayOptions[] = [];

  for (const [index, card] of cards.entries()) {
    let image = sharp(join(ASSET_DIR, card.image_file)).resize(
      CARD_WIDTH,
      CARD_HEIGHT,
      { fit: "fill" },
    );
    if (card.orientation === "reversed") image = image.rotate(180);
    composites.push({
      input: await image.png().toBuffer(),
      left: index * CARD_WIDTH + (index + 1) * CARD_PADDING,
      top: CARD_PADDING,
    });
  }

  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 30, g: 30, b: 30 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();
}

function formatCards(cards: TarotCard[]): string {
  const lines = cards.map((card, index) => {
    const orientation = card.orientation === "upright" ? "正位" : "逆位";
    const meaning =
      card.orientation === "upright" ? card.meaning_up : card.meaning_rev;
    return `${index + 1}. ${card.name}（${orientation}）\n   含义：${meaning}`;
  });
  return lines.join("\n");
}

export function createTarotReadingTool(deps: TarotReadingDeps) {
  return (input: ReplyInput): AgentTool<typeof tarotReadingParameters> => ({
    name: TAROT_READING_TOOL_NAME,
    label: "塔罗占卜",
    description:
      "为用户执行塔罗牌占卜。当用户请求占卜、算命或想看运势时调用。\n" +
      "工具会生成并发送牌阵图片，返回牌面信息供解读。",
    parameters: tarotReadingParameters,
    execute: async (_toolCallId, params) => {
      if (
        input.guildId === TAROT_RESTRICTED_GUILD_ID &&
        input.channel.id !== TAROT_ALLOWED_CHANNEL_ID
      ) {
        throw new Error(
          "在这里占卜会刷屏啦，星辰与命运的指引只在特定的圣地展现。" +
            `请移步至https://discord.com/channels/${TAROT_RESTRICTED_GUILD_ID}/${TAROT_ALLOWED_CHANNEL_ID}，再次寻求塔罗的启示吧。`,
        );
      }

      const count = params.spread_type === "single_card" ? 1 : 3;
      const cards = drawTarotCards(count);
      const image = await renderTarotSpread(cards);

      await deps.db
        .insert(dailyStats)
        .values({ statDate: beijingDate(input.now), tarotReadingCount: 1 })
        .onConflictDoUpdate({
          target: dailyStats.statDate,
          set: {
            tarotReadingCount: sql`${dailyStats.tarotReadingCount} + 1`,
          },
        });

      await deps.discord.sendToChannel(input.channel.id, {
        files: [{ attachment: image, name: "tarot_reading.png" }],
      });

      return toolResult(
        `问题：${params.question}\n牌阵：${
          count === 3 ? "三张牌" : "单张牌"
        }\n${formatCards(cards)}\n牌阵图片已发送。`,
        { question: params.question, cards },
      );
    },
  });
}
