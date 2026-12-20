import type {
  DiscordPort,
  ForumChannelInfo,
  ForumThreadInfo,
  HistoryMessage,
  MemberInfo,
  ReplyInput,
  Snowflake,
} from "@bg/core";

export interface SentDm {
  userId: Snowflake;
  payload: unknown;
}

export interface SentChannelMessage {
  channelId: Snowflake;
  payload: unknown;
}

export interface FakeDiscord extends DiscordPort {
  sentDms: SentDm[];
  sentChannelMessages: SentChannelMessage[];
}

export interface FakeDiscordOptions {
  messages?: HistoryMessage[];
  members?: Record<Snowflake, MemberInfo>;
  dmSent?: boolean;
  forums?: ForumChannelInfo[];
  threads?: ForumThreadInfo[];
}

export function createFakeDiscord(options: FakeDiscordOptions = {}): FakeDiscord {
  const sentDms: SentDm[] = [];
  const sentChannelMessages: SentChannelMessage[] = [];
  const messages = options.messages ?? [];
  const members = options.members ?? {};

  return {
    sentDms,
    sentChannelMessages,
    async searchMessages() {
      return [];
    },
    async fetchMessages() {
      return messages;
    },
    async fetchThreadMessages() {
      return [];
    },
    async fetchMember(_guildId, userId) {
      return members[userId];
    },
    async sendDm(userId, payload) {
      sentDms.push({ userId, payload });
      return options.dmSent ?? true;
    },
    async sendToChannel(channelId, payload) {
      sentChannelMessages.push({ channelId, payload });
    },
    async listForumChannels() {
      return options.forums ?? [];
    },
    async listActiveThreads() {
      return options.threads ?? [];
    },
    async listArchivedThreads() {
      return { threads: options.threads ?? [], hasMore: false };
    },
    async fetchStarterContent() {
      return undefined;
    },
    async fetchThread() {
      return undefined;
    },
  };
}

export function makeInput(overrides: Partial<ReplyInput> = {}): ReplyInput {
  return {
    guildId: "guild-1",
    guildName: "测试服务器",
    channel: { id: "channel-1", name: "闲聊", kind: "text", nsfw: false },
    author: { id: "user-1", displayName: "小明" },
    content: "你好呀",
    images: [],
    history: [],
    botUserId: "bot-1",
    now: new Date("2026-01-02T03:04:00.000Z"),
    ...overrides,
  };
}

/** 按顺序返回固定随机数的 rng，用于抽牌/红包这类需要确定性的测试。 */
export function sequenceRandom(values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value ?? 0;
  };
}
