import type {
  DiscordPort,
  DiscordSearchHit,
  Embedder,
  ReplyInput,
  ThreadInfo,
} from "@bg/core";

/** 1024 维固定向量；只填前两维，余弦距离由这两个分量决定。 */
export function vector(first: number, second = 0): string {
  const values = new Array<number>(1024).fill(0);
  values[0] = first;
  values[1] = second;
  return `[${values.join(",")}]`;
}

export function fakeEmbedder(byText: Record<string, number[]>): Embedder {
  return {
    async embed(texts) {
      return texts.map((text) => {
        const value = byText[text];
        if (!value) throw new Error(`测试没有为「${text}」准备向量`);
        return value;
      });
    },
  };
}

export function makeInput(overrides: Partial<ReplyInput> = {}): ReplyInput {
  return {
    guildId: "g1",
    guildName: "测试服",
    channel: { id: "c1", name: "general", kind: "text", categoryId: "cat1", nsfw: false },
    author: { id: "u1", displayName: "小明" },
    content: "hello",
    images: [],
    history: [],
    botUserId: "bot",
    now: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

export function makeThread(id: string, title: string): ThreadInfo {
  return { id, title, tags: [], ownerId: "u1", ownerName: "小明" };
}

export function hit(overrides: Partial<DiscordSearchHit> = {}): DiscordSearchHit {
  return {
    messageId: "m1",
    channelId: "c1",
    authorId: "u1",
    authorName: "小明",
    content: "消息内容",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    url: "https://discord.com/channels/g1/c1/m1",
    ...overrides,
  };
}

export function discordWith(
  searchMessages: DiscordPort["searchMessages"],
): DiscordPort {
  return {
    searchMessages,
    fetchMessages: async () => [],
    fetchThreadMessages: async () => [],
    fetchMember: async () => undefined,
    sendDm: async () => false,
    sendToChannel: async () => {},
    listForumChannels: async () => [],
    listActiveThreads: async () => [],
    listArchivedThreads: async () => ({ threads: [], hasMore: false }),
    fetchStarterContent: async () => undefined,
    fetchThread: async () => undefined,
  };
}

/** tool details 的形状由工具契约保证；测试里只校验一次再取 results。 */
export function detailsResults<T>(details: unknown): T[] {
  if (!details || typeof details !== "object" || !("results" in details)) {
    throw new Error("tool details 缺少 results");
  }
  if (!Array.isArray(details.results)) throw new Error("tool details.results 不是数组");
  return details.results as T[];
}
