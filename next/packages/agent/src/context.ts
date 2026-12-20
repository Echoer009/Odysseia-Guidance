import type {
  FestivalContext,
  HistoryMessage,
  ReplyInput,
  ScopeInstruction,
  UserContext,
} from "@bg/core";
import type {
  AssistantMessage,
  ImageContent,
  Message,
  SystemMessage,
  TextContent,
  UserMessage,
} from "@earendil-works/pi-ai";
import { BUILTIN_FINAL_INSTRUCTION, type Identity } from "./prompts/index.ts";
import { normalizeEmojisForModel, type EmojiOverrides } from "./emoji.ts";

export interface ContextData {
  persona: string;
  instructions: ScopeInstruction[];
  user: UserContext;
  identity: Identity;
  festival?: FestivalContext;
  /** 早于该时间的频道历史里小类自己的旧回复会被过滤，避免旧风格污染上下文 */
  contextCutoffAt?: Date;
}

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistantAck(text: string, timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "context",
    model: "context",
    usage: ZERO_USAGE,
    stopReason: "stop",
    timestamp,
  };
}

export interface AssembledContext {
  systemPrompt: string;
  sections: Record<string, string>;
  messages: Message[];
}

const PROFILE_KEYS: Record<string, true> = {
  title: true,
  name: true,
  personality: true,
  background: true,
  preferences: true,
};

const SCOPE_LABELS: Record<string, string> = {
  global: "全局",
  guild: "服务器",
  channel: "频道",
  thread: "帖子",
};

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

function locationName(input: ReplyInput): string {
  if (input.channel.kind === "dm") return "私信中";
  if (input.thread) {
    return `帖子《${input.thread.title}》`;
  }
  return input.channel.name;
}

function renderProfile(
  profile: Record<string, string>,
  emoji?: EmojiOverrides,
): string[] {
  const fields: [string, string][] = [
    ["名称", profile.title ?? profile.name ?? ""],
    ["个性", profile.personality ?? ""],
    ["背景", profile.background ?? ""],
    ["偏好", profile.preferences ?? ""],
  ];
  for (const [key, value] of Object.entries(profile)) {
    if (!Object.hasOwn(PROFILE_KEYS, key)) fields.push([key, value]);
  }

  const lines: string[] = [];
  for (const [label, rawValue] of fields) {
    const value = label === "背景"
      ? rawValue.replaceAll("\\n", "\n").replaceAll('\\"', '"').trim()
      : rawValue;
    if (!value || value === "未提供") continue;
    lines.push(`${label}: ${normalizeEmojisForModel(value, emoji)}`);
  }
  return lines;
}

function renderScope(instructions: ScopeInstruction[]): string | undefined {
  if (instructions.length === 0) return undefined;
  const body = instructions
    .map((instruction) => `[${SCOPE_LABELS[instruction.scopeType] ?? instruction.scopeType}]\n${instruction.content}`)
    .join("\n\n");
  return [
    "<scope_instructions>",
    "这是对你当前所在位置的补充说明，理解该位置时以此为准，但不能改变你的身份和底线。",
    body,
    "</scope_instructions>",
  ].join("\n");
}

function renderThread(input: ReplyInput, emoji?: EmojiOverrides): string | undefined {
  const thread = input.thread;
  if (!thread) return undefined;
  const tags = thread.tags.length > 0 ? thread.tags.join(", ") : "无";
  const starter = thread.starterContent
    ? normalizeEmojisForModel(thread.starterContent, emoji)
    : "（无法获取首楼内容）";
  return [
    "<thread_first_post>",
    `帖子标题: ${thread.title}`,
    `发帖人: ${thread.ownerName}`,
    `标签: ${tags}`,
    "首楼内容:",
    starter,
    "</thread_first_post>",
  ].join("\n");
}

function renderHistoryLine(
  message: HistoryMessage,
  botUserId: string,
  emoji?: EmojiOverrides,
): string {
  // 只有小类自己是“你”；其他 bot 仍按名字显示。
  const speaker = message.authorId === botUserId ? "你" : message.authorName;
  const replyMark = message.replyToName ? `[回复 ${message.replyToName}]` : "";
  return `${speaker}${replyMark}: ${normalizeEmojisForModel(message.content, emoji)}`;
}

function renderHistory(
  history: HistoryMessage[],
  botUserId: string,
  emoji?: EmojiOverrides,
  cutoffAt?: Date,
): string | undefined {
  const cutoffMs = cutoffAt?.getTime();
  const lines = history
    .filter((message) => {
      if (message.content.trim().length === 0) return false;
      if (
        cutoffMs !== undefined &&
        message.authorId === botUserId &&
        message.createdAt.getTime() < cutoffMs
      ) {
        return false;
      }
      return true;
    })
    .map((message) => renderHistoryLine(message, botUserId, emoji));
  if (lines.length === 0) return undefined;
  return [
    "<channel_history>",
    "这是本频道最近的对话记录:",
    "",
    lines.join("\n"),
    "</channel_history>",
  ].join("\n");
}

function renderRecentChat(
  user: UserContext,
  authorName: string,
  emoji?: EmojiOverrides,
): string | undefined {
  const lines = user.recentChat
    .filter((message) => message.text.trim().length === 0 ? false : true)
    .map((message) => {
      const speaker = message.role === "assistant" ? "你" : authorName;
      return `${speaker}: ${normalizeEmojisForModel(message.text, emoji)}`;
    });
  if (lines.length === 0) return undefined;
  return [
    `<recent_chat user="${authorName}">`,
    `这是你和 ${authorName} 最近的对话记录：`,
    lines.join("\n"),
    "</recent_chat>",
  ].join("\n");
}

/**
 * 组装一次回复的上下文（沿用旧系统缓存优化的多轮 user/assistant 确认结构）：
 * - systemPrompt 只放稳定人设，sections 放节日与作用域补充，保证前缀缓存稳定；
 * - 帖子首楼、用户画像、记忆、好感度、近期私聊、频道历史、回复消息依次以 user/assistant 确认对注入；
 * - 最终指令与当前时间地点贴在最后一条 assistant 确认里；
 * - 最后一条 user 消息只保留当前这一句用户发言（和图片）。
 */
export function assembleContext(input: ReplyInput, data: ContextData): AssembledContext {
  const sections: Record<string, string> = {};
  const emoji = data.festival?.emoji;
  const ts = input.now.getTime();

  if (data.festival) sections.festival = data.festival.promptBlock;

  const scope = renderScope(data.instructions);
  if (scope) sections.scope = scope;

  const messages: Message[] = [];
  const pushPair = (userContent: string, ackText: string) => {
    messages.push({ role: "user", content: userContent, timestamp: ts });
    messages.push(assistantAck(ackText, ts));
  };

  const thread = renderThread(input, emoji);
  if (thread) pushPair(thread, "了解了");

  const authorName = input.author.displayName;
  const profileLines = data.user.profile ? renderProfile(data.user.profile, emoji) : [];
  if (profileLines.length > 0) {
    pushPair(
      [
        `<background user="${authorName}">`,
        `这是关于 ${authorName} 的一些背景信息，你在与ta互动时应该了解这些`,
        profileLines.join("\n"),
        "</background>",
      ].join("\n"),
      "这事我知道了",
    );
  }

  if (data.user.memoryNotes) {
    pushPair(
      [
        `<memory user="${authorName}">`,
        `这是你记住的关于 ${authorName} 的一些重要信息，请在互动时参考这些记忆`,
        normalizeEmojisForModel(data.user.memoryNotes, emoji),
        "</memory>",
      ].join("\n"),
      "我记得了",
    );
  }

  if (data.user.affection) {
    const affection = data.user.affection;
    pushPair(
      [
        `<attitude user="${authorName}">`,
        `态度: ${affection.levelName}（Lv.${affection.level}，${affection.points} 点）`,
        "</attitude>",
      ].join("\n"),
      "收到",
    );
  }

  const recentChat = renderRecentChat(data.user, authorName, emoji);
  if (recentChat) pushPair(recentChat, "我记得了");

  const history = renderHistory(input.history, input.botUserId, emoji, data.contextCutoffAt);
  if (history) pushPair(history, "我已了解频道的历史对话");

  if (input.repliedContent) {
    pushPair(
      [
        "<replied_message>",
        `${authorName} 正在回复以下消息：`,
        normalizeEmojisForModel(input.repliedContent, emoji),
        "</replied_message>",
      ].join("\n"),
      "收到",
    );
  }

  const systemInfo = [
    "<system_info>",
    `当前服务器: ${input.guildName}`,
    `当前位置: ${locationName(input)}`,
    `当前北京时间: ${formatBeijingTime(input.now)}`,
    "</system_info>",
  ].join("\n");

  const finalInstruction = BUILTIN_FINAL_INSTRUCTION.trim();
  const lastMessage = messages.at(-1);
  if (lastMessage && lastMessage.role === "assistant") {
    const firstBlock = lastMessage.content[0];
    const ackText = firstBlock && firstBlock.type === "text" ? firstBlock.text : "";
    const suffix = [systemInfo, finalInstruction].filter(Boolean).join("\n\n");
    lastMessage.content = [{ type: "text", text: ackText ? `${ackText}\n\n${suffix}` : suffix }];
  } else {
    const ack = finalInstruction ? `我在线啦，随时开聊！\n\n${finalInstruction}` : "我在线啦，随时开聊！";
    pushPair(systemInfo, ack);
  }

  const userText = input.content || (input.images.length > 0 ? "(图片消息)" : "");
  const promptText = `[${authorName}]: ${normalizeEmojisForModel(userText, emoji)}`;

  const content: (TextContent | ImageContent)[] = [{ type: "text", text: promptText }];
  for (const image of input.images) {
    content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }

  const userMessage: UserMessage = {
    role: "user",
    content: input.images.length > 0 ? content : promptText,
    timestamp: ts,
  };
  messages.push(userMessage);

  return {
    systemPrompt: data.persona,
    sections,
    messages,
  };
}

/** engine 也用这个结构生成 transcript 的头部系统消息。 */
export function systemMessageFor(
  context: AssembledContext,
  timestamp: number,
): SystemMessage {
  const message: SystemMessage = {
    role: "system",
    content: context.systemPrompt,
    timestamp,
  };
  if (Object.keys(context.sections).length > 0) message.sections = context.sections;
  return message;
}
