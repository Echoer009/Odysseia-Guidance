import type { HistoryMessage } from "@bg/core";

/** 只要求能取到「某条消息之前最近 N 条」，discord.js 胶水层在 bot.ts 实现。 */
export interface HistoryFetcher {
  fetch(
    channelId: string,
    limit: number,
    beforeId?: string,
  ): Promise<HistoryMessage[]>;
}

export interface HistoryCacheOptions {
  limit: number;
  /** 最多缓存多少个频道（LRU 按频道淘汰） */
  maxChannels?: number;
  /** 单频道最多缓存多少条 */
  maxMessagesPerChannel?: number;
  /** 仅保留该时刻之后的消息（按 Discord snowflake 时间戳过滤） */
  cutoffAt?: Date;
}

function compareIds(a: string, b: string): number {
  const left = BigInt(a);
  const right = BigInt(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sorted(messages: Iterable<HistoryMessage>): HistoryMessage[] {
  return [...messages].sort((a, b) => compareIds(a.id, b.id));
}

/**
 * 每频道内存缓存。messageCreate/Update/Delete 增量维护；
 * 只有当前消息之前的缓存条数不足时才回源 API（旧 context_service 的混合读取思路）。
 */
export class HistoryCache {
  private readonly channels = new Map<string, Map<string, HistoryMessage>>();
  private readonly limit: number;
  private readonly maxChannels: number;
  private readonly maxMessagesPerChannel: number;
  private readonly cutoffSnowflake?: bigint;

  constructor(
    private readonly fetcher: HistoryFetcher,
    options: HistoryCacheOptions,
  ) {
    this.limit = options.limit;
    this.maxChannels = options.maxChannels ?? 200;
    this.maxMessagesPerChannel =
      options.maxMessagesPerChannel ?? Math.max(options.limit * 4, 100);
    if (options.cutoffAt) {
      const relMs = BigInt(Math.max(0, options.cutoffAt.getTime() - 1420070400000));
      this.cutoffSnowflake = relMs << 22n;
    }
  }

  private isAfterCutoff(id: string): boolean {
    if (this.cutoffSnowflake === undefined) return true;
    return BigInt(id) >= this.cutoffSnowflake;
  }

  record(channelId: string, message: HistoryMessage): void {
    if (!this.isAfterCutoff(message.id)) return;
    const entry = this.touch(channelId);
    entry.set(message.id, message);

    if (entry.size > this.maxMessagesPerChannel) {
      const oldest = sorted(entry.values()).slice(
        0,
        entry.size - this.maxMessagesPerChannel,
      );
      for (const stale of oldest) entry.delete(stale.id);
    }
  }

  remove(channelId: string, messageId: string): void {
    const entry = this.channels.get(channelId);
    if (!entry) return;
    entry.delete(messageId);
  }

  async get(channelId: string, beforeId?: string): Promise<HistoryMessage[]> {
    const entry = this.channels.get(channelId);
    if (entry) this.touch(channelId);

    const cached = entry ? sorted(entry.values()) : [];
    const eligible = cached.filter(
      (message) =>
        this.isAfterCutoff(message.id) &&
        (beforeId === undefined || compareIds(message.id, beforeId) < 0),
    );

    if (eligible.length >= this.limit) {
      return eligible.slice(-this.limit);
    }

    const oldest = eligible[0];
    const fetched = await this.fetcher.fetch(
      channelId,
      this.limit - eligible.length,
      oldest?.id ?? beforeId,
    );

    for (const message of fetched) this.record(channelId, message);

    const merged = new Map<string, HistoryMessage>();
    for (const message of eligible) merged.set(message.id, message);
    for (const message of fetched) {
      if (!this.isAfterCutoff(message.id)) continue;
      if (beforeId !== undefined && compareIds(message.id, beforeId) >= 0) {
        continue;
      }
      merged.set(message.id, message);
    }

    return sorted(merged.values()).slice(-this.limit);
  }

  cachedChannelCount(): number {
    return this.channels.size;
  }

  cachedMessageCount(channelId: string): number {
    return this.channels.get(channelId)?.size ?? 0;
  }

  private touch(channelId: string): Map<string, HistoryMessage> {
    const existing = this.channels.get(channelId);
    if (existing) {
      // Map 的插入顺序就是 LRU 顺序：访问后挪到末尾。
      this.channels.delete(channelId);
      this.channels.set(channelId, existing);
      return existing;
    }

    const entry = new Map<string, HistoryMessage>();
    this.channels.set(channelId, entry);
    while (this.channels.size > this.maxChannels) {
      const oldestChannel = this.channels.keys().next().value;
      if (oldestChannel === undefined) break;
      this.channels.delete(oldestChannel);
    }
    return entry;
  }
}
