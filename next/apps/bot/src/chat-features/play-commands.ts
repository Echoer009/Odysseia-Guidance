import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { logger, UserError } from "@bg/core";
import type { FestivalService } from "@bg/festival";
import type { PlayService } from "@bg/play";
import type { Feature, SlashCommand } from "../features.ts";
import type { PanelContext, PanelInteraction } from "../panel/types.ts";

export interface PlayCommandDeps {
  play: PlayService;
  festivals: FestivalService;
  context(interaction: PanelInteraction): Promise<PanelContext>;
  setIntent(userId: string, intent: string, now: Date): Promise<void>;
  renderEmoji(text: string, now: Date): Promise<string>;
  currencyName: string;
  /** 忏悔在这些频道（和帖子里）公开回应 */
  unrestrictedChannelIds: readonly string[];
}

const where = (ctx: PanelContext) => ({
  channelId: ctx.channelId,
  threadOwnerId: ctx.thread?.ownerId,
  userId: ctx.userId,
  now: ctx.now,
});

/** 业务失败给本人看；已经公开占位的，先撤掉占位。 */
async function fail(interaction: ChatInputCommandInteraction, error: unknown): Promise<void> {
  const message = error instanceof UserError ? error.message : "出错了，请稍后再试";
  if (!(error instanceof UserError)) logger.error({ err: error, command: interaction.commandName }, "命令失败");
  if (interaction.deferred || interaction.replied) {
    await interaction.deleteReply();
    await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
  } else {
    await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
  }
}

function command(
  data: SlashCommand["data"],
  run: (interaction: ChatInputCommandInteraction) => Promise<void>,
): SlashCommand {
  return {
    data,
    async execute(interaction) {
      try {
        await run(interaction);
      } catch (error) {
        await fail(interaction, error);
      }
    },
  };
}

/** /投喂 /忏悔 /blackjack /合影：带参数或直接启动小应用，没有面板。 */
export function createPlayCommands(deps: PlayCommandDeps): Feature {
  const feed = command(
    new SlashCommandBuilder()
      .setName("投喂")
      .setDescription("拍一张吃的喂给我")
      .addAttachmentOption((option) => option.setName("image").setDescription("食物照片").setRequired(true)),
    async (interaction) => {
      const ctx = await deps.context(interaction);
      await deps.play.commandAllowed("投喂", where(ctx));
      const attachment = interaction.options.getAttachment("image", true);
      if (!attachment.contentType?.startsWith("image/")) throw new UserError("只能投喂图片哦");
      await interaction.deferReply();
      const response = await fetch(attachment.url);
      const result = await deps.play.feed({
        userId: ctx.userId,
        displayName: ctx.displayName,
        image: { data: Buffer.from(await response.arrayBuffer()).toString("base64"), mimeType: attachment.contentType },
        isDeveloper: ctx.isDeveloper,
        now: ctx.now,
      });
      const reward = [`💗 +${result.affection}`, ...(result.coins > 0 ? [`💰 +${result.coins} ${deps.currencyName}`] : [])];
      await interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setDescription(await deps.renderEmoji(result.text, ctx.now))
            .setThumbnail(attachment.url)
            .setImage(result.imageUrl)
            .setFooter({ text: reward.join("　") }),
        ],
      });
    },
  );

  const confess = command(
    new SlashCommandBuilder()
      .setName("忏悔")
      .setDescription("把心里的事说给我听")
      .addStringOption((option) => option.setName("忏悔内容").setDescription("想说的话").setRequired(true).setMaxLength(1000)),
    async (interaction) => {
      const ctx = await deps.context(interaction);
      await deps.play.commandAllowed("忏悔", where(ctx));
      // 旧规则：帖子里和豁免频道公开回应，其余地方只给本人看。
      const isPublic = ctx.thread !== undefined || deps.unrestrictedChannelIds.includes(ctx.channelId);
      await interaction.deferReply(isPublic ? {} : { flags: MessageFlags.Ephemeral });
      const result = await deps.play.confess({
        userId: ctx.userId,
        displayName: ctx.displayName,
        text: interaction.options.getString("忏悔内容", true),
        isDeveloper: ctx.isDeveloper,
        now: ctx.now,
      });
      const embed = new EmbedBuilder()
        .setDescription(await deps.renderEmoji(result.text, ctx.now))
        .setThumbnail(result.imageUrl);
      if (result.affectionChange > 0) embed.setFooter({ text: `💗 +${result.affectionChange}` });
      await interaction.editReply({ embeds: [embed] });
    },
  );

  const blackjack = command(
    new SlashCommandBuilder().setName("blackjack").setDescription("来一局 21 点"),
    async (interaction) => {
      const ctx = await deps.context(interaction);
      await deps.play.commandAllowed("blackjack", where(ctx));
      await deps.setIntent(ctx.userId, "blackjack", ctx.now);
      await interaction.launchActivity();
    },
  );

  const photo = command(
    new SlashCommandBuilder().setName("合影").setDescription("把祝福留在节日照片墙上"),
    async (interaction) => {
      const ctx = await deps.context(interaction);
      const { festival } = await deps.festivals.status(ctx.now);
      const activity = festival?.activities?.find((entry) => entry.command === "/合影");
      if (!activity) throw new UserError("现在没有合影活动");
      await deps.setIntent(ctx.userId, activity.id, ctx.now);
      await interaction.launchActivity();
    },
  );

  // /合影 只在节日开合影活动时加回列表；平时不注册，命令列表里看不到。
  return { name: "play_commands", commands: [feed, confess, blackjack] };
}
