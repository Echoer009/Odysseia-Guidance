import type { Client, Message, MessageComponentInteraction } from "discord.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type APIEmbed,
} from "discord.js";
import { logger } from "@bg/core";
import type { ContentFilterRepo } from "@bg/db";
import { DEFAULT_IDENTITY } from "@bg/agent";
import type { ComponentHandler } from "../features.ts";

/** 旧 chat_config.BLACKLIST_BAN_DURATION_MINUTES。 */
const BAN_DURATION_MINUTES: readonly [number, number] = [15, 30];

export interface ContentFilterDeps {
  repo: ContentFilterRepo;
  client: Client;
  developerIds: readonly string[];
  /** 测试注入；返回 [0,1) */
  random?: () => number;
  now?: () => Date;
}

interface AlertState {
  userId: string;
  guildId: string;
  matched: string[];
  embed: APIEmbed;
  disabled: boolean;
}

export function checkContent(
  text: string,
  keywords: readonly string[],
): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  return keywords.filter((keyword) => keyword.length > 0 && lower.includes(keyword.toLowerCase()));
}

function alertRow(disabled: boolean) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("filter:warn")
      .setLabel("⚠️ 警告")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("filter:ban")
      .setLabel("🔨 封禁")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("filter:delete-blocks")
      .setLabel("🗑️ 删对话块")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("filter:clear-history")
      .setLabel("🧹 清对话历史")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("filter:ignore")
      .setLabel("🔕 永久忽略")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
  );
}

function warningMessage(reason: string, minutes: number, now: Date): APIEmbed {
  return {
    title: "⚠️ 警告通知",
    description: `你已被 **${DEFAULT_IDENTITY.botName}** 警告并临时封禁 **${minutes}** 分钟。`,
    color: 0xe67e22,
    timestamp: now.toISOString(),
    fields: [
      { name: "警告理由", value: reason, inline: false },
      {
        name: "温馨提示",
        value: "请遵守社区规范，尊重他人。如有疑问，请联系管理员。",
        inline: false,
      },
    ],
    footer: { text: `${DEFAULT_IDENTITY.communityName}社区 · 警告系统` },
  };
}

function banMessage(reason: string, minutes: number, now: Date): APIEmbed {
  return {
    title: "🔨 封禁通知",
    description: `你已被 **${DEFAULT_IDENTITY.botName}** 封禁 **${minutes}** 分钟。`,
    color: 0xed4245,
    timestamp: now.toISOString(),
    fields: [{ name: "封禁理由", value: reason, inline: false }],
    footer: { text: `${DEFAULT_IDENTITY.communityName}社区 · 封禁系统` },
  };
}

async function loadContext(message: Message): Promise<Message[]> {
  try {
    const fetched = await message.channel.messages.fetch({
      limit: 10,
      before: message.id,
    });
    return [...fetched.values()].reverse();
  } catch {
    return [];
  }
}

export function createContentFilter(deps: ContentFilterDeps): {
  checkUserMessage(message: Message): Promise<void>;
  checkReply(message: Message, replyText: string): Promise<void>;
  component: ComponentHandler;
} {
  const random = deps.random ?? Math.random;
  const now = deps.now ?? (() => new Date());
  const alerts = new Map<string, AlertState>();

  function buildEmbed(
    message: Message,
    flaggedText: string,
    matched: string[],
    source: string,
    beforeMessages: Message[],
  ): APIEmbed {
    const author = message.author;
    const guild = message.guild;
    const channel = message.channel;
    const userLines = [
      `**用户ID:** ${author.id}`,
      `**用户名:** ${author.username}`,
      `**显示名称:** ${author.displayName}`,
    ];
    if (guild) userLines.push(`**服务器:** ${guild.name} (${guild.id})`);
    const channelName =
      "name" in channel && typeof channel.name === "string" ? channel.name : "";
    if (channelName) {
      userLines.push(`**频道:** ${channelName} (${channel.id})`);
    }
    const channelMention =
      "mention" in channel && typeof channel.mention === "string"
        ? channel.mention
        : "未知频道";

    const contextLines = beforeMessages.map(
      (entry) =>
        `${entry.author.bot ? "🤖" : "👤"} **${entry.author.displayName}**: ${entry.content.slice(0, 150)}`,
    );
    contextLines.push(
      `🟡 **${author.displayName}** (本条): ${flaggedText.slice(0, 150)}`,
    );

    const embed: APIEmbed = {
      title: "🚨 文爱检测警报",
      description: `检测到对话内容可能超出限制。来源：**${source}**`,
      color: 0xed4245,
      timestamp: message.createdAt.toISOString(),
      fields: [
        { name: "👤 用户信息", value: userLines.join("\n"), inline: false },
        {
          name: "🔑 命中关键词",
          value:
            matched.length > 0
              ? matched.map((keyword) => `\`${keyword}\``).join(", ")
              : "无",
          inline: false,
        },
        {
          name: "📝 标记内容",
          value:
            flaggedText.length <= 1024
              ? flaggedText
              : `${flaggedText.slice(0, 1020)}...`,
          inline: false,
        },
        {
          name: `📋 上下文 (前${beforeMessages.length}条 + 当前)`,
          value: contextLines.join("\n").slice(0, 1024),
          inline: false,
        },
        {
          name: "🔗 跳转",
          value: `[点击跳转到消息](${message.url})  |  ${channelMention}`,
          inline: false,
        },
      ],
      footer: { text: "防文爱系统 · 请及时处理" },
    };
    if (author.avatar) {
      embed.thumbnail = { url: author.displayAvatarURL() };
    }
    return embed;
  }

  async function alert(
    message: Message,
    flaggedText: string,
    matched: string[],
    source: string,
  ): Promise<void> {
    if (!message.inGuild()) return;
    const before = await loadContext(message);
    for (const devId of deps.developerIds) {
      const embed = buildEmbed(message, flaggedText, matched, source, before);
      try {
        const dev = await deps.client.users.fetch(devId);
        const sent = await dev.send({
          embeds: [embed],
          components: [alertRow(false)],
        });
        alerts.set(sent.id, {
          userId: message.author.id,
          guildId: message.guildId ?? "",
          matched,
          embed,
          disabled: false,
        });
      } catch (error) {
        // 旧实现按开发者逐个捕获：一个人关了私信不能影响其他人收到报警。
        logger.warn({ err: error, devId }, "向开发者发送内容过滤报警失败");
      }
    }
    logger.info(
      { userId: message.author.id, source, keywords: matched },
      "文爱检测报警已发送",
    );
  }

  async function checkUserMessage(message: Message): Promise<void> {
    if (message.author.bot) return;
    const keywords = await deps.repo.getActiveKeywords();
    const matched = checkContent(message.content, keywords);
    if (matched.length === 0) return;
    await alert(message, message.content, matched, "用户输入");
  }

  async function checkReply(message: Message, replyText: string): Promise<void> {
    const keywords = await deps.repo.getActiveKeywords();
    const matched = checkContent(replyText, keywords);
    if (matched.length === 0) return;
    await alert(message, replyText, matched, "AI输出");
  }

  async function finish(
    interaction: MessageComponentInteraction,
    state: AlertState,
    result: string,
  ): Promise<void> {
    state.disabled = true;
    state.embed.description = `${state.embed.description ?? ""}\n\n✅ ${result}`;
    await interaction.update({
      embeds: [state.embed],
      components: [alertRow(true)],
    });
  }

  const component: ComponentHandler = {
    customIdPrefix: "filter:",
    async execute(interaction) {
      if (!interaction.isButton()) return;
      const messageId = interaction.message?.id;
      const state = messageId ? alerts.get(messageId) : undefined;
      if (!state || state.disabled) return;

      const action = interaction.customId.slice("filter:".length);
      try {
        if (action === "ignore") {
          await deps.repo.ignoreKeywords(state.matched);
          const list = state.matched.map((keyword) => `\`${keyword}\``).join(", ");
          await finish(interaction, state, `已永久忽略关键词: ${list}`);
          alerts.delete(messageId!);
          return;
        }

        if (action === "warn") {
          const [min, max] = BAN_DURATION_MINUTES;
          const minutes = min + Math.floor(random() * (max - min + 1));
          const at = now();
          const reason = "过界亲密：文爱检测系统触发自动警告";
          const user = await deps.client.users.fetch(state.userId);
          await user.send({
            embeds: [warningMessage(reason, minutes, at)],
          });
          await deps.repo.recordWarning(
            state.userId,
            state.guildId,
            new Date(at.getTime() + minutes * 60_000),
            at,
          );
          await finish(
            interaction,
            state,
            `已警告用户 ${state.userId} 并临时封禁 ${minutes} 分钟`,
          );
          return;
        }

        if (action === "ban") {
          const [min, max] = BAN_DURATION_MINUTES;
          const minutes = min + Math.floor(random() * (max - min + 1));
          const at = now();
          const reason = "过界亲密：文爱检测系统触发封禁";
          await deps.repo.banUser(
            state.userId,
            state.guildId,
            new Date(at.getTime() + minutes * 60_000),
          );
          const user = await deps.client.users.fetch(state.userId);
          await user.send({ embeds: [banMessage(reason, minutes, at)] });
          await finish(interaction, state, `已封禁用户 ${state.userId} ${minutes} 分钟`);
          return;
        }

        if (action === "delete-blocks") {
          const deleted = await deps.repo.deleteRecentBlocks(state.userId, 5);
          await finish(interaction, state, `已删除用户 ${state.userId} 的 ${deleted} 个最近对话块`);
          return;
        }

        if (action === "clear-history") {
          await deps.repo.clearMemberTurns(state.userId);
          await finish(interaction, state, `已清理用户 ${state.userId} 的最近对话历史`);
        }
      } catch (error) {
        logger.error({ err: error, userId: state.userId }, "内容过滤告警操作失败");
        await finish(interaction, state, `操作失败: ${error}`);
      }
    },
  };

  return { checkUserMessage, checkReply, component };
}
