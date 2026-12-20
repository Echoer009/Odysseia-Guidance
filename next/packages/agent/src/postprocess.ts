import { replaceEmojis, sanitizeEmojisForDiscord, type EmojiOverrides } from "./emoji.ts";
import { DEFAULT_IDENTITY } from "./prompts/index.ts";

/**
 * 照搬旧 chat_service._format_ai_response：去掉模型自报名字的前缀、压缩空行、
 * 收敛表情变体，再把占位符还原成 Discord 表情代码。
 */
export function formatReply(
  raw: string,
  botName: string = DEFAULT_IDENTITY.botName,
  emojiOverrides?: EmojiOverrides,
): string {
  let text = raw;
  const prefix = `${botName}:`;
  if (text.startsWith(prefix)) {
    text = text.slice(prefix.length).replace(/^\s+/, "");
  }
  const formatted = text.replaceAll("\n\n", "\n");
  return replaceEmojis(sanitizeEmojisForDiscord(formatted, emojiOverrides), emojiOverrides);
}
