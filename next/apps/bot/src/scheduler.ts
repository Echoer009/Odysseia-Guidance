import { logger } from "@bg/core";

const BEIJING_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

export interface ScheduledJob {
  name: string;
  run(now: Date): Promise<unknown>;
}

/** 距下一个北京时间 hour:00 的毫秒数。 */
export function msUntilBeijingHour(now: Date, hour: number): number {
  const beijing = now.getTime() + BEIJING_OFFSET_MS;
  const target = Math.floor(beijing / DAY_MS) * DAY_MS + hour * 3_600_000;
  const next = target > beijing ? target : target + DAY_MS;
  return next - beijing;
}

/**
 * 进程内定时任务：单实例部署，不需要分布式锁。
 * 任务失败只记日志，下个周期照常执行。
 */
export function createScheduler() {
  const timers: ReturnType<typeof setTimeout>[] = [];

  const runSafely = (job: ScheduledJob) => {
    void job.run(new Date()).catch((error: unknown) => {
      logger.error({ err: error, job: job.name }, "定时任务失败");
    });
  };

  return {
    /** 每天北京时间 hour:00 执行。 */
    daily(hour: number, job: ScheduledJob): void {
      const arm = () => {
        timers.push(
          setTimeout(() => {
            runSafely(job);
            arm();
          }, msUntilBeijingHour(new Date(), hour)),
        );
      };
      arm();
    },
    /** 启动时立即执行一次，之后每 intervalMs 执行。 */
    every(intervalMs: number, job: ScheduledJob): void {
      runSafely(job);
      timers.push(setInterval(() => runSafely(job), intervalMs));
    },
    stop(): void {
      for (const timer of timers) clearTimeout(timer);
    },
  };
}
