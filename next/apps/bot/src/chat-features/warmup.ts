import type { AnyThreadChannel } from "discord.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Client,
} from "discord.js";
import { logger } from "@bg/core";
import type { TextGenerator, UserContext, UserContextRepo } from "@bg/core";
import type { WarmupMessages, WarmupRepo } from "@bg/db";
import { BUILTIN_FINAL_INSTRUCTION, replaceEmojis, type EmojiOverrides } from "@bg/agent";
import type { ComponentHandler } from "../features.ts";
import { splitMessage } from "../outbound.ts";

/** 旧 chat_config.WARMUP_MESSAGES。 */
export const WARMUP_MESSAGES: WarmupMessages = {
  consent_prompts: [
    "你正在刷群，像一个普通群友一样，偶然看到了 **{user_nickname}** 的新帖子。你的任务是模仿一个真实群友的语气，自然地去捧场。**核心要求：**请对帖子的内容给出一个**整体的、总结性的**夸赞或感想，**绝对不要逐条分析或引用原文**。你的回复应该简短、口语化，就像一条真实的朋友圈评论。最后，别忘了号召大家给帖子点赞。",
  ],
  consent_dm:
    "哈喽！{user_mention}！我是{BOT_NAME}！\n" +
    "我刚刚在你的新帖子里留了言，给你加油打气啦！暖了暖帖~\n\n" +
    "为了确认你是否喜欢我这样做，想征求一下你的意见：\n" +
    "**你希望我以后继续为你的新帖子暖帖吗？**\n\n" +
    "- 选择“欢迎”，我以后会经常来你的帖子里互动。\n" +
    "- 选择“算了”，我以后就不会再打扰啦。\n\n" +
    "---\n" +
    "*P.S. 如果你希望我能在你的帖子里参与聊天和讨论，可以在商店里找到“通行证”放我进来哦！*",
  consent_accept_label: "欢迎你来！",
  consent_decline_label: "谢谢，但下次算了",
  consent_accept_response:
    "太好啦！以后我还会常来你的帖子玩的！<微笑>\n如果你改变主意了，随时可以在商店的“物品-给自己”分类里找到“枯萎的向日葵”,不让我再来你的帖子下面玩啦",
  consent_decline_response:
    "好的，我明白了。以后我就不来打扰你的帖子啦。\n\n如果你想让我回来，可以在商店的“物品-给自己”分类里找到“魔法向日葵”来重新允许我来你的帖子下玩哦\n呜呜...再见",
  consent_error_response: "处理你的请求时好像出错了...",
};

/** 旧 thread_commentor_service 的首楼截断长度。 */
const MAX_CONTENT_LENGTH = 1500;

export interface WarmupDeps {
  repo: WarmupRepo;
  generator: TextGenerator;
  /** 主控注入基础人设 + 节日段落，以及节日表情（回复里的节日占位符要按它替换）。 */
  persona: () => Promise<{ prompt: string; emoji?: EmojiOverrides }>;
  searchWorldBook(query: string): Promise<string>;
  users: UserContextRepo;
  client: Client;
  delayMs: number;
  botName?: string;
}

export interface Warmup {
  onThreadCreate(thread: AnyThreadChannel): Promise<void>;
  component: ComponentHandler;
}

function formatBeijingTime(date: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}年${get("month")}月${get("day")}日 ${get("hour")}:${get("minute")}`;
}

function renderUserMemory(user: UserContext): string {
  const parts: string[] = [];
  if (user.profile) {
    const fields: [string, string | undefined][] = [
      ["昵称", user.profile.title ?? user.profile.name],
      ["性格", user.profile.personality],
      ["背景", user.profile.background],
      ["偏好", user.profile.preferences],
    ];
    const lines = fields
      .filter((entry): entry is [string, string] => Boolean(entry[1]) && entry[1] !== "未提供")
      .map(([label, value]) => `- ${label}: ${value}`);
    if (lines.length > 0) parts.push(`用户的公开档案：\n${lines.join("\n")}`);
  }
  if (user.memoryNotes) {
    parts.push(`我记住的关于这位用户的信息：\n${user.memoryNotes}`);
  }
  if (user.recentChat.length > 0) {
    const lines = user.recentChat.map(
      (message) => `${message.role === "assistant" ? "我" : "对方"}: ${message.text}`,
    );
    parts.push(`我与该用户最近的对话：\n${lines.join("\n")}`);
  }
  return parts.length > 0
    ? parts.join("\n\n---\n")
    : "关于这位用户，我暂时还没有任何记忆。";
}

async function loadMessages(repo: WarmupRepo): Promise<WarmupMessages> {
  return { ...WARMUP_MESSAGES, ...(await repo.getMessagesOverride()) };
}

function consentRow(userId: string, messages: WarmupMessages) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`warmup:accept:${userId}`)
      .setLabel(messages.consent_accept_label)
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`warmup:decline:${userId}`)
      .setLabel(messages.consent_decline_label)
      .setStyle(ButtonStyle.Danger),
  );
}

function renderPost(thread: AnyThreadChannel, message: { content: string; attachments: { size: number } }): string | undefined {
  const parent = thread.parent;
  const tags =
    thread.appliedTags.length > 0 && parent && "availableTags" in parent
      ? thread.appliedTags
          .map((id) => parent.availableTags.find((tag) => tag.id === id)?.name ?? id)
          .join(", ")
      : "";

  let content = message.content;
  if (!content) {
    if (message.attachments.size === 0) return undefined;
    content = `[用户上传了 ${message.attachments.size} 个附件（图片/文件）]`;
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    content = `${content.slice(0, MAX_CONTENT_LENGTH)}...`;
  }
  return `标题: ${thread.name}\n标签: ${tags}\n内容: ${content}`;
}

export function createWarmupConsentHandler(deps: {
  repo: WarmupRepo;
  botName?: string;
}): ComponentHandler {
  const botName = deps.botName ?? "类脑娘";
  return {
    customIdPrefix: "warmup:",
    async execute(interaction) {
      if (!interaction.isButton()) return;
      const [, action, userId] = interaction.customId.split(":");
      if (!userId || (action !== "accept" && action !== "decline")) return;

      const messages = await loadMessages(deps.repo);
      try {
        await deps.repo.setWarmupEnabled(userId, action === "accept");
        const response =
          action === "accept"
            ? messages.consent_accept_response
            : messages.consent_decline_response;
        await interaction.update({
          content: replaceEmojis(response.replaceAll("{BOT_NAME}", botName)),
          components: [],
        });
      } catch (error) {
        logger.error({ err: error, userId }, "保存暖贴选择失败");
        await interaction.update({
          content: replaceEmojis(messages.consent_error_response),
          components: [],
        });
      }
    },
  };
}

export function createWarmup(deps: WarmupDeps): Warmup {
  const botName = deps.botName ?? "类脑娘";

  async function onThreadCreate(thread: AnyThreadChannel): Promise<void> {
    const guildId = thread.guild.id;
    if (!(await deps.repo.isWarmupEnabled(guildId))) return;
    if (!thread.parentId) return;
    if (!(await deps.repo.isWarmupChannel(guildId, thread.parentId))) return;
    if (!thread.ownerId) return;
    if (thread.ownerId === deps.client.user?.id) return;

    const settings = await deps.repo.getThreadSettings(thread.ownerId);
    if (settings.warmupEnabled === false) return;
    if (settings.blocksThreadReplies) return;

    const { promise: delayed, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, deps.delayMs);
    await delayed;

    const firstMessage = await thread.messages.fetch(thread.id);
    const post = renderPost(thread, firstMessage);
    if (!post) return;

    const [owner, user, persona, messages] = await Promise.all([
      thread.guild.members.fetch(thread.ownerId),
      deps.users.load(thread.ownerId),
      deps.persona(),
      loadMessages(deps.repo),
    ]);
    const ownerName = owner.displayName;
    // 旧实现 `override.get("consent_prompts") or WARMUP_MESSAGES[...]`：空列表也回落默认。
    const prompts =
      messages.consent_prompts.length > 0
        ? messages.consent_prompts
        : WARMUP_MESSAGES.consent_prompts;
    const taskPrompt = prompts[
      Math.floor(Math.random() * prompts.length)
    ]!.replaceAll("{user_nickname}", ownerName);
    const worldBook = await deps.searchWorldBook(post);

    const system = [
      persona.prompt,
      BUILTIN_FINAL_INSTRUCTION,
      [
        "<system_info>",
        `当前服务器: ${thread.guild.name}`,
        `当前位置: ${thread.parent?.name ?? "未知版区"}`,
        `当前北京时间: ${formatBeijingTime(new Date())}`,
        "</system_info>",
      ].join("\n"),
    ].join("\n\n");

    const messagesForModel: { role: "user" | "assistant"; text: string }[] = [
      { role: "user", text: renderUserMemory(user) },
      { role: "assistant", text: "关于你的事情，我当然都记得" },
    ];
    if (worldBook.trim()) {
      messagesForModel.push({ role: "user", text: worldBook });
      messagesForModel.push({ role: "assistant", text: "哦哦，原来是这样！我明白了！" });
    }
    messagesForModel.push({ role: "user", text: taskPrompt });
    messagesForModel.push({ role: "assistant", text: "好的，我记下了。" });
    messagesForModel.push({ role: "user", text: post });

    const reply = await deps.generator.generate({
      system,
      messages: messagesForModel,
    });
    if (!reply.trim()) return;

    for (const chunk of splitMessage(replaceEmojis(reply, persona.emoji))) {
      await thread.send(chunk);
    }

    if (settings.warmupEnabled !== null) return;
    const userForDm = await deps.client.users.fetch(thread.ownerId);
    const content = messages.consent_dm
      .replaceAll("{user_mention}", `<@${thread.ownerId}>`)
      .replaceAll("{BOT_NAME}", botName);
    try {
      await userForDm.send({
        content: replaceEmojis(content),
        components: [consentRow(thread.ownerId, messages)],
      });
    } catch (error) {
      logger.warn({ err: error, userId: thread.ownerId }, "暖贴征求意见私信发送失败");
    }
  }

  return { onThreadCreate, component: createWarmupConsentHandler({ repo: deps.repo, botName }) };
}
