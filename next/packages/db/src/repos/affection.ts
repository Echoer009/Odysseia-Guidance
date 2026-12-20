import { eq, sql } from "drizzle-orm";
import type { Snowflake } from "@bg/core";
import type { Db } from "../client.ts";
import { affection } from "../schema/index.ts";
import { createSettingsRepo } from "./settings.ts";

/** 旧 AFFECTION_CONFIG 里新系统会读的字段。 */
interface AffectionConfig {
  INCREASE_CHANCE: number;
  INCREASE_AMOUNT: number;
  DAILY_CHAT_AFFECTION_CAP: number;
  DAILY_FLUCTUATION: readonly [number, number];
}

const DEFAULT_CONFIG: AffectionConfig = {
  INCREASE_CHANCE: 0.5,
  INCREASE_AMOUNT: 1,
  DAILY_CHAT_AFFECTION_CAP: 20,
  DAILY_FLUCTUATION: [-3, 8],
};

const CONFIG_OVERRIDE_KEY = "affection.config";

export function beijingDate(now: Date): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

export interface AffectionRepo {
  /** 旧 increase_affection_on_message；返回本次增加的点数，0 表示没加。 */
  onChat(
    userId: Snowflake,
    now: Date,
    random?: () => number,
  ): Promise<number>;
  /** 旧 apply_daily_fluctuation；一条 SQL 给所有用户加/减随机点数。 */
  applyDailyFluctuation(): Promise<void>;
}

export function createAffectionRepo(db: Db): AffectionRepo {
  const settings = createSettingsRepo(db);

  async function loadConfig(): Promise<AffectionConfig> {
    const override =
      await settings.getOverride<Partial<AffectionConfig>>(CONFIG_OVERRIDE_KEY);
    return { ...DEFAULT_CONFIG, ...override };
  }

  return {
    async onChat(
      userId: Snowflake,
      now: Date,
      random: () => number = Math.random,
    ): Promise<number> {
      const config = await loadConfig();
      // 旧实现是 `random.random() > chance` 才跳过；概率为 1 时仍然必加。
      if (random() > config.INCREASE_CHANCE) return 0;

      const today = beijingDate(now);
      return db.transaction(async (tx) => {
        // 行可能不存在，先用 advisory lock 把同一用户的创建/更新串行化。
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId}))`,
        );
        const [existing] = await tx
          .select()
          .from(affection)
          .where(eq(affection.userId, userId))
          .limit(1)
          .for("update");

        // 跨日用北京日期判断，跨日时当天获取量归零。
        const points = existing?.points ?? 0;
        const dailyGain =
          existing && existing.lastUpdateDate === today ? existing.dailyGain : 0;
        if (dailyGain >= config.DAILY_CHAT_AFFECTION_CAP) return 0;

        const added = Math.min(
          config.INCREASE_AMOUNT,
          config.DAILY_CHAT_AFFECTION_CAP - dailyGain,
        );
        const values = {
          points: points + added,
          dailyGain: dailyGain + added,
          lastUpdateDate: today,
          lastInteractionDate: today,
          updatedAt: now,
        };
        if (existing) {
          await tx
            .update(affection)
            .set(values)
            .where(eq(affection.userId, userId));
        } else {
          await tx.insert(affection).values({ userId, ...values });
        }
        return added;
      });
    },

    async applyDailyFluctuation(): Promise<void> {
      const [low, high] = (await loadConfig()).DAILY_FLUCTUATION;
      const span = high - low + 1;
      // 每行各自的 random()，与旧 randint(low, high) 同范围。
      await db.execute(sql`
        update users.affection
        set points = points + floor(random() * (${span})::int)::int + (${low})::int
      `);
    },
  };
}
