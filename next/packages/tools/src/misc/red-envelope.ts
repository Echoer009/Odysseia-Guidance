import { obj, oneOf, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { DiscordPort, ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import { claimRedEnvelope, getLastRedEnvelopeDate } from "./coins.ts";
import { beijingDate, resolveIdentity, toolResult, type ToolIdentity } from "./shared.ts";

export const SPRING_FESTIVAL_RED_ENVELOPE_TOOL_NAME =
  "spring_festival_red_envelope";

export const RED_ENVELOPE_CUSTOM_ID_PREFIX = "red_envelope:";

export const redEnvelopeParameters = obj({
  blessing_text: str({ description: "个性化的新年祝福语内容。" }),
});

export interface RedEnvelopeToolDeps {
  db: Db;
  discord: DiscordPort;
  identity?: Partial<ToolIdentity>;
  now?: () => Date;
}

/**
 * 按钮只带用户 ID，重启后不依赖内存里的 View 状态。
 * 祝福语放在 embed 的防剧透字段里：custom_id 上限 100 字符，装不下中文祝福。
 */
export function redEnvelopeCustomId(userId: string): string {
  return `${RED_ENVELOPE_CUSTOM_ID_PREFIX}claim:${userId}`;
}

const BLESSING_FIELD_NAME = "祝福";

export interface RedEnvelopePayload {
  embeds: {
    title: string;
    description: string;
    color: number;
    fields: { name: string; value: string }[];
    footer: { text: string };
  }[];
  components: {
    type: number;
    components: {
      type: number;
      style: number;
      label: string;
      custom_id: string;
    }[];
  }[];
}

export function redEnvelopeMessage(
  userId: string,
  blessing: string,
  identity: ToolIdentity,
): RedEnvelopePayload {
  return {
    embeds: [
      {
        title: "🧧 春节红包",
        description: `你收到了一份来自${identity.botName}的新年祝福！`,
        color: 0xf1c40f,
        fields: [{ name: BLESSING_FIELD_NAME, value: `||${blessing}||` }],
        footer: { text: "每人每天限领一次哦～" },
      },
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 3,
            label: "🧧 开启红包",
            custom_id: redEnvelopeCustomId(userId),
          },
        ],
      },
    ],
  };
}

export function createSpringFestivalRedEnvelopeTool(
  deps: RedEnvelopeToolDeps,
) {
  const identity = resolveIdentity(deps.identity);
  return (
    input: ReplyInput,
  ): AgentTool<typeof redEnvelopeParameters> => ({
    name: SPRING_FESTIVAL_RED_ENVELOPE_TOOL_NAME,
    label: "发送红包",
    description: "发送春节红包给当前用户。适用于用户祝福新年快乐时。",
    parameters: redEnvelopeParameters,
    execute: async (_toolCallId, params) => {
      const userId = input.author.id;
      const today = beijingDate(deps.now?.() ?? input.now);
      const lastDate = await getLastRedEnvelopeDate(deps.db, userId);
      if (lastDate === today) {
        return toolResult("用户今日已领取过红包，请明天再来吧！", {
          user_id: userId,
          success: false,
          is_daily_limit: true,
          amount: 0,
        });
      }

      const blessing = params.blessing_text.trim();
      const sent = await deps.discord.sendDm(
        userId,
        redEnvelopeMessage(userId, blessing, identity),
      );
      if (!sent) {
        return toolResult("无法向该用户发送DM（用户可能关闭了私信权限）", {
          user_id: userId,
          success: false,
          is_daily_limit: false,
          amount: 0,
        });
      }

      return toolResult("红包已发送到你的私信，点击按钮就能开启啦。", {
        user_id: userId,
        success: true,
        is_daily_limit: false,
        amount: 0,
      });
    },
  });
}

export interface RedEnvelopeComponentDeps {
  db: Db;
  identity?: Partial<ToolIdentity>;
  random?: () => number;
  now?: () => Date;
}

export interface RedEnvelopeComponent {
  customIdPrefix: string;
  execute(interaction: unknown): Promise<void>;
}

/** 领取按钮真正加钱；主控把它接进 features 的 components。 */
export function createRedEnvelopeComponent(
  deps: RedEnvelopeComponentDeps,
): RedEnvelopeComponent {
  const identity = resolveIdentity(deps.identity);
  return {
    customIdPrefix: RED_ENVELOPE_CUSTOM_ID_PREFIX,
    async execute(rawInteraction): Promise<void> {
      // discord.js 的交互对象由主控传入；这里只依赖运行时方法，避免 tools 依赖 apps/bot。
      const interaction = rawInteraction as {
        isButton?: () => boolean;
        customId: string;
        user: { id: string };
        message?: {
          embeds: { fields: { name: string; value: string }[] }[];
        };
        reply(options: unknown): Promise<unknown>;
        update(options: unknown): Promise<unknown>;
      };
      if (interaction.isButton && !interaction.isButton()) return;

      const [, action, userId] = interaction.customId.split(":");
      if (action !== "claim" || !userId) {
        throw new Error(`无法识别的红包按钮：${interaction.customId}`);
      }
      if (interaction.user.id !== userId) {
        await interaction.reply({ content: "这不是你的红包哦～", ephemeral: true });
        return;
      }

      const blessing = interaction.message?.embeds[0]?.fields
        .find((field) => field.name === BLESSING_FIELD_NAME)
        ?.value.replace(/^\|\|([\s\S]*)\|\|$/, "$1");
      const amount = await claimRedEnvelope(
        deps.db,
        userId,
        deps.now?.() ?? new Date(),
        deps.random,
      );
      if (amount === undefined) {
        await interaction.reply({
          content: "你今天已经领取过红包了，明天再来吧！",
          ephemeral: true,
        });
        return;
      }

      await interaction.update({
        embeds: [
          {
            title: "🧧 红包已开启！",
            color: 0xf1c40f,
            description:
              `**恭喜！**\n\n你收到了 **${amount} ${identity.currencyName}**！` +
              (blessing ? `\n\n> ${blessing}` : ""),
          },
        ],
        components: [
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3,
                label: "✅ 已领取",
                custom_id: interaction.customId,
                disabled: true,
              },
            ],
          },
        ],
      });
    },
  };
}
