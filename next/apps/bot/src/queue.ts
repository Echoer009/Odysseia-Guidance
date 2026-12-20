/**
 * 同频道最多 maxPerChannel 个任务并发，所有频道共享 maxConcurrent 个名额。
 * 只处理调度，不关心任务内容。
 *
 * 同频道任务按到达顺序拿频道名额，但完成顺序会交错，
 * 所以同一频道里偶尔会出现后发的消息先回——用并发换吞吐，是有意的取舍。
 */
export const DEFAULT_MAX_CONCURRENT = 5;
export const DEFAULT_MAX_PER_CHANNEL = 2;

export class ChannelQueue {
  private readonly activeByChannel = new Map<string, number>();
  private readonly channelWaiters = new Map<string, Array<() => void>>();
  private readonly busyChannels = new Set<string>();
  private readonly running = new Set<Promise<unknown>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent = DEFAULT_MAX_CONCURRENT,
    private readonly maxPerChannel = DEFAULT_MAX_PER_CHANNEL,
  ) {
    if (maxConcurrent < 1) throw new Error("maxConcurrent 必须大于 0");
    if (maxPerChannel < 1) throw new Error("maxPerChannel 必须大于 0");
  }

  run<T>(channelId: string, task: () => Promise<T>): Promise<T> {
    this.busyChannels.add(channelId);
    const started = this.schedule(channelId, task);
    this.running.add(started);
    const forget = (): void => {
      this.running.delete(started);
    };
    void started.then(forget, forget);
    return started;
  }

  /** 等待当前所有排队/执行中的任务落定，仅供测试和优雅退出使用。 */
  async idle(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running]);
    }
  }

  get pendingChannels(): number {
    return this.busyChannels.size;
  }

  get activeCount(): number {
    return this.active;
  }

  /** 某个频道当前正在跑的任务数，测试和排查用。 */
  activeIn(channelId: string): number {
    return this.activeByChannel.get(channelId) ?? 0;
  }

  private async schedule<T>(
    channelId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    await this.acquireChannel(channelId);
    try {
      await this.acquire();
      try {
        return await task();
      } finally {
        this.release();
      }
    } finally {
      this.releaseChannel(channelId);
    }
  }

  private acquireChannel(channelId: string): Promise<void> {
    const current = this.activeByChannel.get(channelId) ?? 0;
    if (current < this.maxPerChannel) {
      this.activeByChannel.set(channelId, current + 1);
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const waiters = this.channelWaiters.get(channelId);
    if (waiters) waiters.push(resolve);
    else this.channelWaiters.set(channelId, [resolve]);
    return promise;
  }

  private releaseChannel(channelId: string): void {
    const waiters = this.channelWaiters.get(channelId);
    const next = waiters?.shift();
    if (next) {
      // 把频道名额直接转交给等待者，activeByChannel 不变。
      next();
      return;
    }
    if (waiters) this.channelWaiters.delete(channelId);

    const current = (this.activeByChannel.get(channelId) ?? 1) - 1;
    if (current > 0) {
      this.activeByChannel.set(channelId, current);
      return;
    }
    this.activeByChannel.delete(channelId);
    this.busyChannels.delete(channelId);
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.push(resolve);
    return promise;
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      // 把名额直接转交给等待者，active 不变。
      next();
      return;
    }
    this.active -= 1;
  }
}
