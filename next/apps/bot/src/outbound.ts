import { DiscordAPIError, type Message } from "discord.js";
import { logger } from "@bg/core";

const DISCORD_MESSAGE_LIMIT = 2000;
const CUSTOM_EMOJI = /<a?:[^:>\s]+:\d+>/g;

interface TextSegment {
  kind: "text";
  text: string;
}

interface CodeSegment {
  kind: "code";
  header: string;
  body: string;
}

type Segment = TextSegment | CodeSegment;

/** 与旧 message_utils.split_message 一致：Discord 自定义表情不参与长度计算。 */
export function textLengthWithoutEmojis(text: string): number {
  return [...text.replace(/<a?:.+?:\d+>/g, "")].length;
}

/**
 * 按段落 → 换行 → 句子 → 空格切分，且不切断自定义表情代码。
 * 代码块单独成段处理，跨 2000 字时闭合再重开，避免渲染成半截代码。
 */
export function splitMessage(text: string, limit = DISCORD_MESSAGE_LIMIT): string[] {
  if (!text) return [];
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let current = "";

  const flush = (): void => {
    if (current.length > 0) {
      chunks.push(current);
      current = "";
    }
  };

  const append = (piece: string): void => {
    if (current.length === 0) {
      current = piece;
      return;
    }
    const separator =
      current.endsWith("\n") || piece.startsWith("\n") ? "" : "\n";
    if (current.length + separator.length + piece.length <= limit) {
      current += separator + piece;
      return;
    }
    flush();
    current = piece;
  };

  for (const segment of parseSegments(text)) {
    if (segment.kind === "text") {
      for (const piece of splitTextSegment(segment.text, limit)) append(piece);
      continue;
    }

    const rendered = renderCode(segment, segment.body);
    if (rendered.length <= limit) {
      append(rendered);
      continue;
    }

    flush();
    for (const piece of splitCodeSegment(segment, limit)) append(piece);
  }

  flush();
  return chunks;
}

function parseSegments(text: string): Segment[] {
  const lines = text.split("\n");
  const segments: Segment[] = [];
  let textLines: string[] = [];

  const flushText = (): void => {
    if (textLines.length === 0) return;
    segments.push({ kind: "text", text: textLines.join("\n") });
    textLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fence = /^```(.*)$/.exec(line);
    if (!fence) {
      textLines.push(line);
      continue;
    }

    flushText();
    const header = line;
    const bodyLines: string[] = [];
    i += 1;
    while (i < lines.length && !/^```\s*$/.test(lines[i] ?? "")) {
      bodyLines.push(lines[i] ?? "");
      i += 1;
    }
    segments.push({
      kind: "code",
      header,
      body: bodyLines.join("\n"),
    });
  }

  flushText();
  return segments;
}

function renderCode(segment: CodeSegment, body: string): string {
  return `${segment.header}\n${body}\n\`\`\``;
}

function splitCodeSegment(segment: CodeSegment, limit: number): string[] {
  const overhead = segment.header.length + 3 + 2;
  const maxBody = limit - overhead;
  if (maxBody < 1) {
    return hardSplit(renderCode(segment, segment.body), limit);
  }

  const pieces: string[] = [];
  let lines: string[] = [];

  const flush = (): void => {
    pieces.push(renderCode(segment, lines.join("\n")));
    lines = [];
  };

  const pushLine = (line: string): void => {
    if (line.length > maxBody) {
      if (lines.length > 0) flush();
      let rest = line;
      while (rest.length > maxBody) {
        const cut = chooseCut(rest, maxBody);
        pieces.push(renderCode(segment, rest.slice(0, cut)));
        rest = rest.slice(cut);
      }
      if (rest.length > 0) lines = [rest];
      return;
    }

    lines.push(line);
    while (lines.join("\n").length > maxBody) {
      const last = lines.pop();
      flush();
      if (last !== undefined) lines = [last];
    }
  };

  for (const line of segment.body.split("\n")) pushLine(line);

  if (lines.length > 0 || pieces.length === 0) flush();
  return pieces;
}

function hardSplit(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const cut = chooseCut(rest, limit);
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length > 0) pieces.push(rest);
  return pieces;
}

function splitTextSegment(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let rest = text;

  while (rest.length > limit) {
    const cut = chooseCut(rest, limit);
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^[\s\u3000]+/, "");
  }
  if (rest.length > 0) pieces.push(rest);
  return pieces;
}

function chooseCut(text: string, budget: number): number {
  const min = Math.floor(budget * 0.25);
  let cut = -1;

  const paragraph = text.lastIndexOf("\n\n", budget);
  if (paragraph >= min) cut = paragraph;

  if (cut < 0) {
    const newline = text.lastIndexOf("\n", budget);
    if (newline >= min) cut = newline;
  }

  if (cut < 0) {
    for (let i = budget - 1; i >= min; i -= 1) {
      const ch = text[i];
      if (ch !== undefined && "。！？.!?…".includes(ch)) {
        cut = i + 1;
        break;
      }
    }
  }

  if (cut < 0) {
    const space = text.lastIndexOf(" ", budget);
    if (space >= min) cut = space;
  }

  if (cut < 0) cut = budget;

  // 不切开自定义表情代码，也不切开 surrogate pair。
  for (const match of text.matchAll(CUSTOM_EMOJI)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start < cut && cut < end) cut = start;
  }
  if (cut > 0 && cut < text.length) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }

  return Math.max(1, Math.min(cut, budget));
}

export interface OutboundOptions {
  /** 超过此长度（不含自定义表情）改私信发送 */
  dmThreshold: number;
  /** 豁免私信的长消息频道/帖子 ID */
  unrestrictedChannelIds: readonly string[];
  /** 回复前延迟秒数（旧 get_reply_delay） */
  replyDelaySeconds: number;
  typingIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class Outbound {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly typingIntervalMs: number;

  constructor(private readonly options: OutboundOptions) {
    this.sleep =
      options.sleep ??
      ((ms) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, ms);
        return promise;
      });
    this.typingIntervalMs = options.typingIntervalMs ?? 8_000;
  }

  /** 生成期间保持 typing；生成结束后停掉定时器，避免幽灵输入状态。 */
  async withTyping<T>(channel: object, fn: () => Promise<T>): Promise<T> {
    const candidate = channel as { sendTyping?: () => Promise<unknown> };
    const sendTyping =
      typeof candidate.sendTyping === "function"
        ? candidate.sendTyping.bind(channel)
        : undefined;
    const ping = (): void => {
      if (!sendTyping) return;
      void sendTyping().catch((error: unknown) => {
        logger.warn({ err: error }, "发送 typing 状态失败");
      });
    };

    ping();
    const timer = setInterval(ping, this.typingIntervalMs);
    try {
      return await fn();
    } finally {
      clearInterval(timer);
    }
  }

  /** 旧系统在 typing 状态内等待回复延迟（限制刷屏速度），所以要在 withTyping 回调里调用。 */
  async replyDelay(): Promise<void> {
    if (this.options.replyDelaySeconds > 0) {
      await this.sleep(this.options.replyDelaySeconds * 1_000);
    }
  }

  async send(message: Message, text: string): Promise<void> {
    if (!text.trim()) return;

    const unrestricted =
      message.channel.isThread() ||
      this.options.unrestrictedChannelIds.includes(message.channelId);
    const tooLong = textLengthWithoutEmojis(text) > this.options.dmThreshold;

    if (!unrestricted && tooLong) {
      await this.sendByDm(message, text);
      return;
    }

    await this.replyChunks(message, text);
  }

  /** 主流程失败时使用的同款文案（旧 chat_service 尾部）。 */
  async replyError(message: Message): Promise<void> {
    await message.reply({
      content: "抱歉，处理你的消息时出现了问题，请稍后再试。",
      allowedMentions: { parse: [], repliedUser: true },
    });
  }

  private async replyChunks(message: Message, text: string): Promise<void> {
    const chunks = splitMessage(text);
    const first = chunks[0];
    if (first === undefined) return;

    await message.reply({
      content: first,
      allowedMentions: { parse: [], repliedUser: true },
    });
    for (const chunk of chunks.slice(1)) {
      if ("send" in message.channel) {
        await message.channel.send({
          content: chunk,
          allowedMentions: { parse: [] },
        });
      } else {
        await message.reply({ content: chunk, allowedMentions: { parse: [] } });
      }
    }
  }

  private async sendByDm(message: Message, text: string): Promise<void> {
    const dmText = `刚刚在 <#${message.channelId}> 频道里，你想听我说的话有点多，在这里悄悄告诉你哦：\n\n${text}`;

    try {
      for (const chunk of splitMessage(dmText)) {
        await message.author.send({
          content: chunk,
          allowedMentions: { parse: [] },
        });
      }
    } catch (error) {
      if (!(error instanceof DiscordAPIError) || error.code !== 50_007) throw error;
      logger.warn({ userId: message.author.id }, "私信被关闭，改为在原频道提示");
      await message.reply({
        content: "字太多啦，我不要刷屏。你的私信又关了，我就不给你讲啦！",
        allowedMentions: { parse: [], repliedUser: true },
      });
    }
  }
}
