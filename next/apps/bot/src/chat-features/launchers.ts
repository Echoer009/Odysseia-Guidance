import type { Client, GuildMember, PartialGuildMember, User } from "discord.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from "discord.js";
import { logger } from "@bg/core";
import type { SettingsRepo } from "@bg/db";
import type { ComponentHandler, Feature } from "../features.ts";

/** 旧 guidance_cog.py / diary_cog.py 的常驻按钮消息，一条启动器管一条消息。 */
export interface LauncherSpec {
  key: "guidance" | "diary";
  /** customId 固定 `${key}:start`，旧消息上的按钮继续可用。空串表示不发常驻消息，但按钮处理仍注册。 */
  channelId: string;
  /** 提前写进 activity_intents 的值，lobby 据此路由。 */
  intent: string;
  embed: { title: string; description: string; color: number; thumbnailUrl?: string };
  button: { label: string; emoji?: string };
}

export interface LauncherDeps {
  settings: SettingsRepo;
  setIntent(userId: string, intent: string, now: Date): Promise<void>;
  spec: LauncherSpec;
}

/** 旧 guidance_cog.WELCOME_EMBED_COLOR。 */
const WELCOME_EMBED_COLOR = 0xf39c12;
/** 旧 diary_cog.EMBED_COLOR。 */
const DIARY_EMBED_COLOR = 0xb5462d;
/** 旧 guidance_cog.THUMBNAIL_URL。 */
const THUMBNAIL_URL =
  "https://cdn.discordapp.com/attachments/1403347767912562728/1492801117774418053/ComfyUI_temp_rppad_00648_.png";

const DM_TITLE = "嗨～欢迎来到类脑社区！";
const DM_BUTTON_LABEL = "前往引导频道";
const DM_BUTTON_EMOJI = "✨";
const CHANNEL_BUTTON_LABEL = "开始引导";
const CHANNEL_BUTTON_EMOJI = "✨";

export function GUIDANCE_SPEC(botName: string, channelId: string): LauncherSpec {
  return {
    key: "guidance",
    channelId,
    intent: "guidance",
    embed: {
      title: `让${botName}带你逛逛～`,
      description:
        "好耶！你来了！\n\n" +
        "社区里频道蛮多的，第一次来很容易转晕……" +
        "所以我帮你整理了一份专属导览，会根据你感兴趣的内容推荐对应的频道！\n\n" +
        "放心啦，不会花太长时间的，而且……有我陪着你嘛～\n" +
        "点击下面的按钮就开始吧！",
      color: WELCOME_EMBED_COLOR,
      thumbnailUrl: THUMBNAIL_URL,
    },
    button: { label: CHANNEL_BUTTON_LABEL, emoji: CHANNEL_BUTTON_EMOJI },
  };
}

export function DIARY_SPEC(botName: string, channelId: string): LauncherSpec {
  return {
    key: "diary",
    channelId,
    intent: "diary",
    embed: {
      title: `《${botName}的日记》`,
      description:
        `不知不觉，${botName}来到类脑已经有一段日子了。\n\n` +
        "那些被投喂的瞬间、被逗笑的吐槽、还有被放在心上的好感度……\n" +
        "她都悄悄记在了日记本里。\n\n" +
        "翻开看看吗？",
      color: DIARY_EMBED_COLOR,
    },
    button: { label: "翻开日记" },
  };
}

/** DiscordAPIError 的 code 只在 @discordjs/rest 里有类型；两个启动器只需要认几个错误码。 */
function hasDiscordCode(error: unknown, code: number): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === code;
}

const UNKNOWN_MESSAGE = 10008;

function buildMessage(spec: LauncherSpec) {
  const embed = new EmbedBuilder()
    .setTitle(spec.embed.title)
    .setDescription(spec.embed.description)
    .setColor(spec.embed.color);
  if (spec.embed.thumbnailUrl) embed.setThumbnail(spec.embed.thumbnailUrl);

  const button = new ButtonBuilder()
    .setCustomId(`${spec.key}:start`)
    .setLabel(spec.button.label)
    .setStyle(ButtonStyle.Primary);
  if (spec.button.emoji) button.setEmoji(spec.button.emoji);

  return {
    embeds: [embed],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
  };
}

function startHandler(deps: LauncherDeps): ComponentHandler {
  const { spec } = deps;
  return {
    customIdPrefix: `${spec.key}:`,
    async execute(interaction) {
      if (!interaction.isButton()) return;
      if (interaction.customId !== `${spec.key}:start`) return;
      // launch_activity 必须是首个响应，所以写 intent 与启动之间不能再 defer。
      await deps.setIntent(interaction.user.id, spec.intent, new Date());
      await interaction.launchActivity();
    },
  };
}

/**
 * 旧 guidance_cog / diary_cog：启动时保证频道里有一条带按钮的常驻消息，
 * 消息 id（guidance 还有跳转链接）写回 global_settings 供私信使用。
 */
export function createActivityLauncher(deps: LauncherDeps): {
  feature: Feature;
  jumpUrl(): string | undefined;
} {
  const { spec } = deps;
  const messageKey = `${spec.key}_message_id`;
  let jumpUrlValue: string | undefined;

  async function onReady(client: Client): Promise<void> {
    if (!spec.channelId) return;

    const channel = await client.channels.fetch(spec.channelId);
    // PartialGroupDMChannel 也算 text based 但没有 send，这里要求既能读历史消息又能发消息。
    if (!channel?.isTextBased() || !channel.isSendable()) {
      throw new Error(`常驻消息频道不可用: ${spec.channelId}`);
    }

    const messageId = await deps.settings.getGlobal(messageKey);
    if (messageId) {
      try {
        // 从目标频道取；消息被删或换了频道都会变成 Unknown Message，于是重发。
        jumpUrlValue = (await channel.messages.fetch(messageId)).url;
        return;
      } catch (error) {
        if (!hasDiscordCode(error, UNKNOWN_MESSAGE)) throw error;
      }
    }

    const message = await channel.send(buildMessage(spec));
    jumpUrlValue = message.url;
    await deps.settings.setGlobal(messageKey, message.id);
    // 旧键名不变：新人欢迎私信靠 guidance_url 决定有没有跳转按钮。
    if (spec.key === "guidance") await deps.settings.setGlobal("guidance_url", message.url);
  }

  return {
    feature: {
      name: `${spec.key}_launcher`,
      components: [startHandler(deps)],
      onReady,
    },
    jumpUrl: () => jumpUrlValue,
  };
}

export interface GuidanceWelcomeDeps {
  triggerRoleId: string;
  delayMs: number;
  jumpUrl(): string | undefined;
  botName: string;
  /** 测试注入立即执行；默认 setTimeout。 */
  schedule?(fn: () => Promise<void>, ms: number): void;
}

const DM_CLOSED = 50007;

/**
 * 旧 guidance_cog 的 on_member_update：拿到触发身份组后延迟私信引导。
 * 私信里优先给常驻消息的跳转链接，没有链接时退回 Activity 按钮。
 */
export function createGuidanceWelcome(deps: GuidanceWelcomeDeps): Feature {
  const pending = new Set<string>();
  const schedule =
    deps.schedule ??
    ((fn: () => Promise<void>, ms: number) => {
      setTimeout(() => {
        // 定时任务没有人 await，错误只能落日志，否则未处理拒绝会让进程退出。
        fn().catch((error: unknown) => logger.error({ err: error }, "发送引导欢迎私信失败"));
      }, ms);
    });

  async function deliver(user: User): Promise<void> {
    try {
      const embed = new EmbedBuilder()
        .setTitle(DM_TITLE)
        .setDescription(
          `诶嘿，你终于来啦！我是${deps.botName}～\n\n` +
            "我们社区可有意思了，角色卡、AI绘图……啥都有！" +
            "大家都很友善的，你肯定会喜欢的\n\n" +
            "不过这里人好多频道也好多，怕你迷路，所以我准备了一个小引导～\n" +
            "点击下面的按钮，让我带你逛一圈吧！",
        )
        .setColor(WELCOME_EMBED_COLOR)
        .setThumbnail(THUMBNAIL_URL);

      const button = new ButtonBuilder().setLabel(DM_BUTTON_LABEL).setEmoji(DM_BUTTON_EMOJI);
      const jumpUrl = deps.jumpUrl();
      if (jumpUrl) {
        button.setStyle(ButtonStyle.Link).setURL(jumpUrl);
      } else {
        // 常驻消息还没发出去时退回到 Activity 按钮，与旧代码的 ChannelActivityView 兜底一致。
        button
          .setStyle(ButtonStyle.Primary)
          .setCustomId("guidance:start")
          .setLabel(CHANNEL_BUTTON_LABEL);
      }

      await user.send({
        embeds: [embed],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
      });
    } catch (error) {
      if (!hasDiscordCode(error, DM_CLOSED)) throw error;
      logger.warn({ userId: user.id }, "用户关闭了私信，跳过引导欢迎");
    } finally {
      pending.delete(user.id);
    }
  }

  return {
    name: "guidance_welcome",
    async onMemberUpdate(
      before: GuildMember | PartialGuildMember,
      after: GuildMember,
    ): Promise<void> {
      if (!deps.triggerRoleId) return;
      if (after.user.bot) return;
      // 重启后没缓存的成员 before 是 partial，看不出之前有没有这个身份组；宁可漏发也不重复打扰。
      if (before.partial) return;
      if (before.roles.cache.has(deps.triggerRoleId)) return;
      if (!after.roles.cache.has(deps.triggerRoleId)) return;
      if (pending.has(after.id)) return;

      pending.add(after.id);
      schedule(() => deliver(after.user), deps.delayMs);
    },
  };
}
