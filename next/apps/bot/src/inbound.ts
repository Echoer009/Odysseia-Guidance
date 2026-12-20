import type {
  Attachment,
  Embed,
  Guild,
  Message,
  Sticker,
  ThreadChannel,
} from "discord.js";
import type {
  ChannelRef,
  HistoryMessage,
  ImageInput,
  ThreadInfo,
} from "@bg/core";
import { logger } from "@bg/core";

const MAX_IMAGES_PER_MESSAGE = 9;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_EMOJI_BYTES = 2 * 1024 * 1024;
const MAX_STICKER_BYTES = 8 * 1024 * 1024;

const CUSTOM_EMOJI = /<a?:([^:>\s]+):(\d+)>/g;

// 与旧 message_processor 相同的 FakeNitro 链接格式。
const FAKENITRO_STICKER = new RegExp(
  String.raw`\[([^\]]+)\]\((https://media\.discordapp\.net/stickers/(\d+)\.(?:png|gif|webp)(?:\?[^\)]*)?)\)` +
    String.raw`|(https://media\.discordapp\.net/stickers/(\d+)\.(?:png|gif|webp)(?:\?[^\s<>\)]*)?)`,
  "g",
);
const FAKENITRO_EMOJI = new RegExp(
  String.raw`\[([^\]]+)\]\((https://cdn\.discordapp\.com/emojis/(\d+)\.(?:png|gif|webp)(?:\?[^\)]*)?)\)` +
    String.raw`|(https://cdn\.discordapp\.com/emojis/(\d+)\.(?:png|gif|webp)(?:\?[^\s<>\)]*)?)`,
  "g",
);

export interface InboundData {
  content: string;
  repliedContent?: string;
  images: ImageInput[];
}

interface MentionLike {
  id: string;
  displayName: string;
}

/**
 * 去掉对 bot 的 @，其余 @ 换成显示名（旧 message_processor 的清洗规则）。
 */
export function cleanMessageContent(
  text: string,
  mentions: readonly MentionLike[],
  botUserId: string,
): string {
  let result = text.replace(/\\_/g, "_");

  for (const mention of mentions) {
    const replacement = mention.id === botUserId ? "" : `@${mention.displayName}`;
    result = result
      .replaceAll(`<@${mention.id}>`, replacement)
      .replaceAll(`<@!${mention.id}>`, replacement);
  }

  // mentions 列表可能不含 bot（例如 it 只是普通提及），仍要清掉原始 token。
  result = result
    .replaceAll(`<@${botUserId}>`, "")
    .replaceAll(`<@!${botUserId}>`, "");
  result = result.replace(/[ \t]{2,}/g, " ").trim();

  return result;
}

export function toChannelRef(channel: Message["channel"]): ChannelRef {
  if (channel.isDMBased()) {
    return { id: channel.id, name: "私信", kind: "dm", nsfw: false };
  }

  if (channel.isThread()) {
    return {
      id: channel.id,
      name: channel.name,
      kind: "thread",
      parentId: channel.parentId ?? undefined,
      categoryId: channel.parent?.parentId ?? undefined,
      nsfw: channel.parent?.nsfw ?? false,
    };
  }

  return {
    id: channel.id,
    name: "name" in channel ? channel.name : "",
    kind: "text",
    categoryId: channel.parentId ?? undefined,
    nsfw: "nsfw" in channel ? Boolean(channel.nsfw) : false,
  };
}

export function toHistoryMessage(message: Message): HistoryMessage {
  return {
    id: message.id,
    authorId: message.author.id,
    authorName: message.author.displayName,
    isBot: message.author.bot,
    // cleanContent 把 <@id>/<#id>/<@&id> 换成可读名字，模型看不懂原始 token。
    content: message.cleanContent,
    createdAt: message.createdAt,
    replyToName: message.mentions.repliedUser?.displayName,
  };
}

export async function buildThreadInfo(
  thread: ThreadChannel,
  guild: Guild,
  botUserId: string,
): Promise<ThreadInfo> {
  let starter: Message | null = null;
  try {
    starter = await thread.fetchStarterMessage();
  } catch (error) {
    logger.debug({ err: error, threadId: thread.id }, "读取帖子首楼失败");
  }

  const ownerId = thread.ownerId ?? starter?.author.id ?? "";
  const ownerName =
    starter?.author.displayName ??
    (ownerId ? guild.members.cache.get(ownerId)?.displayName : undefined) ??
    "";

  const tags = thread.appliedTags.map(
    (tagId) =>
      thread.parent && "availableTags" in thread.parent
        ? (thread.parent.availableTags.find((tag) => tag.id === tagId)?.name ??
          tagId)
        : tagId,
  );

  return {
    id: thread.id,
    title: thread.name,
    tags,
    ownerId,
    ownerName,
    starterContent: starter
      ? cleanMessageContent(
          starter.content,
          [...starter.mentions.users.values()].map(toMentionLike),
          botUserId,
        )
      : undefined,
  };
}

function toMentionLike(user: { id: string; displayName: string }): MentionLike {
  return { id: user.id, displayName: user.displayName };
}

export async function extractInbound(
  message: Message,
  botUserId: string,
): Promise<InboundData> {
  const images: ImageInput[] = [];

  await addAttachments(message.attachments.values(), images);

  const repliedContent = await extractRepliedContent(message, botUserId, images);

  let content = message.content;
  content = await replaceFakeNitro(content, FAKENITRO_EMOJI, "表情", images);
  content = await replaceFakeNitro(content, FAKENITRO_STICKER, "贴纸", images);
  content = await replaceCustomEmojis(content, images);

  const stickerText = await addStickers(message.stickers.values(), images);
  content = cleanMessageContent(
    content,
    [...message.mentions.users.values()].map(toMentionLike),
    botUserId,
  );
  if (stickerText) content = `${stickerText} ${content}`.trim();

  return { content, repliedContent, images };
}

async function extractRepliedContent(
  message: Message,
  botUserId: string,
  images: ImageInput[],
): Promise<string | undefined> {
  if (!message.reference?.messageId) return undefined;

  let reference: Message;
  try {
    reference = await message.fetchReference();
  } catch (error) {
    logger.warn(
      { err: error, messageId: message.reference.messageId },
      "读取被回复消息失败",
    );
    return undefined;
  }

  const snapshots = reference.messageSnapshots;
  if (snapshots.size > 0) {
    const parts: string[] = [];
    let originalAuthor = "未知作者";

    for (const snapshot of snapshots.values()) {
      originalAuthor = snapshot.author?.displayName ?? originalAuthor;
      if (snapshot.content) {
        parts.push(
          cleanMessageContent(
            snapshot.content,
            [...snapshot.mentions.users.values()].map(toMentionLike),
            botUserId,
          ),
        );
      }
      for (const embed of snapshot.embeds) {
        const text = formatEmbed(embed);
        if (text) parts.push(text);
      }
      await addAttachments(snapshot.attachments.values(), images);
    }

    const body = parts.filter(Boolean).join("\n");
    if (!body) return undefined;
    return `[${reference.author.displayName} 转发的来自 ${originalAuthor} 的消息]:\n${body}`;
  }

  let content = cleanMessageContent(
    reference.content,
    [...reference.mentions.users.values()].map(toMentionLike),
    botUserId,
  );
  const isSelfReply = reference.author.id === botUserId;
  // 被回复消息里的自定义表情只保留文本形态交给 normalizeEmojisForModel 归一，
  // 不把它们下载塞进本次 user 消息的图片列表，否则视觉模型会误以为是用户发了表情包（尤其是回复 bot 自己的消息时）。
  if (!isSelfReply) {
    content = await replaceFakeNitro(content, FAKENITRO_EMOJI, "表情", images);
    content = await replaceFakeNitro(content, FAKENITRO_STICKER, "贴纸", images);
  }

  const stickerText = isSelfReply
    ? ""
    : await addStickers(reference.stickers.values(), images);
  const embedText = reference.embeds
    .map(formatEmbed)
    .filter(Boolean)
    .join("\n");

  let combined = content;
  if (embedText) combined = combined ? `${combined}\n${embedText}` : embedText;
  if (stickerText) combined = combined ? `${stickerText} ${combined}` : stickerText;

  if (!isSelfReply) {
    await addAttachments(reference.attachments.values(), images);
  }

  const body = combined.trim();
  if (!body) return undefined;
  const authorLabel = isSelfReply ? "你" : reference.author.displayName;
  return `[${authorLabel}]: ${body}`;
}

function formatEmbed(embed: Embed): string {
  const parts: string[] = [];
  if (embed.author?.name) parts.push(`作者: ${embed.author.name}`);
  if (embed.title) parts.push(`标题: ${embed.title}`);
  if (embed.description) parts.push(`描述: ${embed.description}`);
  for (const field of embed.fields) {
    parts.push(`${field.name}: ${field.value}`);
  }
  if (embed.footer?.text) parts.push(`页脚: ${embed.footer.text}`);
  return parts.join("\n");
}

async function addAttachments(
  attachments: Iterable<Attachment>,
  images: ImageInput[],
): Promise<void> {
  for (const attachment of attachments) {
    if (images.length >= MAX_IMAGES_PER_MESSAGE) return;
    if (!attachment.contentType?.startsWith("image/")) continue;
    await addImage(
      images,
      attachment.url,
      attachment.contentType,
      MAX_ATTACHMENT_BYTES,
    );
  }
}

async function addStickers(
  stickers: Iterable<Sticker>,
  images: ImageInput[],
): Promise<string> {
  const texts: string[] = [];
  for (const sticker of stickers) {
    texts.push(`[贴纸: ${sticker.name}]`);
    if (images.length >= MAX_IMAGES_PER_MESSAGE) continue;
    // Discord 对 lottie 提供 PNG 预览，统一按 URL 后缀判断 MIME。
    await addImage(
      images,
      sticker.url,
      guessMimeType(sticker.url),
      MAX_STICKER_BYTES,
    );
  }
  return texts.join(" ");
}

async function replaceCustomEmojis(
  text: string,
  images: ImageInput[],
): Promise<string> {
  let output = "";
  let cursor = 0;

  for (const match of text.matchAll(CUSTOM_EMOJI)) {
    const index = match.index;
    const token = match[0];
    const name = match[1] ?? "";
    const id = match[2] ?? "";
    output += text.slice(cursor, index);

    const animated = token.startsWith("<a:");
    const extension = animated ? "gif" : "png";
    const mimeType = animated ? "image/gif" : "image/png";
    if (images.length < MAX_IMAGES_PER_MESSAGE) {
      await addImage(
        images,
        `https://cdn.discordapp.com/emojis/${id}.${extension}`,
        mimeType,
        animated ? MAX_EMOJI_BYTES : MAX_ATTACHMENT_BYTES,
      );
    }
    output += `[表情: ${name}]`;
    cursor = index + token.length;
  }

  return output + text.slice(cursor);
}

async function replaceFakeNitro(
  text: string,
  pattern: RegExp,
  kind: "表情" | "贴纸",
  images: ImageInput[],
): Promise<string> {
  pattern.lastIndex = 0;
  let output = "";
  let cursor = 0;

  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    const name = match[1] ?? `${kind}_${match[5] ?? ""}`;
    const url = match[2] ?? match[4] ?? "";
    output += text.slice(cursor, index);

    if (images.length < MAX_IMAGES_PER_MESSAGE) {
      const mimeType = guessMimeType(url);
      const limit = mimeType === "image/gif" ? MAX_EMOJI_BYTES : MAX_STICKER_BYTES;
      await addImage(images, url, mimeType, limit);
    }
    output += `[${kind}: ${name}]`;
    cursor = index + match[0].length;
  }

  return output + text.slice(cursor);
}

async function addImage(
  images: ImageInput[],
  url: string,
  mimeType: string,
  maxBytes: number,
): Promise<void> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5_000),
      headers: {
        Accept: "image/gif,image/png,image/jpeg,image/webp,*/*",
        "User-Agent": "OdysseiaDiscordBot/1.0",
      },
    });
    if (!response.ok) {
      logger.warn({ url, status: response.status }, "下载图片失败");
      return;
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) {
      logger.info({ url, bytes: bytes.length, maxBytes }, "图片为空或超过大小上限，跳过");
      return;
    }
    images.push({ data: bytes.toString("base64"), mimeType });
  } catch (error) {
    logger.warn({ err: error, url }, "下载图片时出错");
  }
}

function guessMimeType(url: string): string {
  const lowered = url.toLowerCase().split("?", 1)[0] ?? "";
  if (lowered.endsWith(".png")) return "image/png";
  if (lowered.endsWith(".jpg") || lowered.endsWith(".jpeg")) return "image/jpeg";
  if (lowered.endsWith(".webp")) return "image/webp";
  if (lowered.endsWith(".gif")) return "image/gif";
  return "image/png";
}
