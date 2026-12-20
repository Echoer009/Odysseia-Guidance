import {
  EmbedBuilder,
  Events,
  SlashCommandBuilder,
  type Client,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import { logger } from "@bg/core";
import type { ChannelMuteRepo } from "@bg/db";
import { DEFAULT_IDENTITY } from "@bg/agent";
import type { Feature } from "../features.ts";

/** 旧 chat_config.CHANNEL_MUTE_CONFIG。 */
export const MUTE_VOTE_CONFIG = {
  VOTE_THRESHOLD: 5,
  VOTE_DURATION_MINUTES: 3,
  MUTE_DURATION_MINUTES: 30,
} as const;

export type MuteVoteConfig = typeof MUTE_VOTE_CONFIG;

export interface MuteVoteDeps {
  repo: Pick<ChannelMuteRepo, "isChannelMuted" | "muteChannel">;
  unrestrictedChannelIds: readonly string[];
  /** 旧 mute.vote_config 覆盖。 */
  getConfig?: () => Promise<MuteVoteConfig>;
  now?: () => Date;
}

interface VoteState {
  channelId: string;
  createdAt: Date;
}

function voteEmbed(userMention: string, config: MuteVoteConfig): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle("呜…要让我在这里闭嘴吗？")
    .setDescription(
      `${userMention} 发起了投票…\n\n` +
        `如果大家投了 ${config.VOTE_THRESHOLD} 票 ✅，我就会在这个频道里“下线” ${config.MUTE_DURATION_MINUTES} 分钟，不再回应任何消息和指令啦。\n\n` +
        "不过放心，这不会影响到子区（线程）里的悄悄话哦！",
    )
    .setColor(0xe67e22)
    .setFooter({ text: `哼，你们只有${config.VOTE_DURATION_MINUTES}分钟时间来决定！` });
}

export function createMuteVote(deps: MuteVoteDeps): Feature {
  const now = deps.now ?? (() => new Date());
  const votes = new Map<string, VoteState>();

  async function configFor(): Promise<MuteVoteConfig> {
    return deps.getConfig ? deps.getConfig() : MUTE_VOTE_CONFIG;
  }

  return {
    name: "channel_mute",
    commands: [
      {
        data: new SlashCommandBuilder()
          .setName("闭嘴")
          .setDescription(`发起投票，让${DEFAULT_IDENTITY.botName}在此频道禁言。`),
        async execute(interaction) {
          const channelId = interaction.channelId;
          const channel = interaction.channel;
          if (
            deps.unrestrictedChannelIds.includes(channelId) ||
            channel?.isThread()
          ) {
            await interaction.reply({
              content: "在这个频道里，我可是有豁免权的哦，不能让我闭嘴！",
              ephemeral: true,
            });
            return;
          }

          if (await deps.repo.isChannelMuted(channelId, now())) {
            await interaction.reply({
              content: "我已经在这个频道闭嘴了哦。",
              ephemeral: true,
            });
            return;
          }

          const config = await configFor();
          await interaction.reply({ embeds: [voteEmbed(interaction.user.toString(), config)] });
          const voteMessage = await interaction.fetchReply();
          votes.set(voteMessage.id, { channelId, createdAt: now() });
        },
      },
    ],
    async onReady(client: Client) {
      const onReaction = async (
        reaction: MessageReaction | PartialMessageReaction,
        user: User | PartialUser,
      ): Promise<void> => {
        const state = votes.get(reaction.message.id);
        if (!state) return;

        const config = await configFor();
        const at = now();
        const expiresAt =
          state.createdAt.getTime() + config.VOTE_DURATION_MINUTES * 60_000;
        if (at.getTime() > expiresAt) {
          votes.delete(reaction.message.id);
          return;
        }
        if (user.id === client.user?.id) return;
        if (reaction.emoji.name !== "✅") return;

        try {
          const channel = await client.channels.fetch(state.channelId);
          if (!channel || !channel.isTextBased() || channel.isDMBased()) return;
          const message = await channel.messages.fetch(reaction.message.id);
          const count =
            message.reactions.cache.get("✅")?.count ??
            message.reactions.cache.find((entry) => entry.emoji.name === "✅")?.count ??
            0;
          if (count < config.VOTE_THRESHOLD) return;
          if (!votes.delete(reaction.message.id)) return;

          await deps.repo.muteChannel(state.channelId, config.MUTE_DURATION_MINUTES, at);
          await channel.send(
            `呜…好吧，那人家就在这里不说话了，${config.MUTE_DURATION_MINUTES} 分钟后再理你们。`,
          );
        } catch (error) {
          votes.delete(reaction.message.id);
          logger.warn({ err: error, channelId: state.channelId }, "禁言投票处理失败");
        }
      };

      client.on(Events.MessageReactionAdd, async (reaction, user) => {
        await onReaction(reaction, user);
      });
    },
  };
}
