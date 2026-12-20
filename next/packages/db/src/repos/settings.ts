import { eq } from "drizzle-orm";
import type { Db } from "../client.ts";
import { configOverrides, globalSettings } from "../schema/index.ts";

/** 旧系统两套 KV：global_settings（字符串）与 config_overrides（JSON）。 */
export function createSettingsRepo(db: Db) {
  return {
    async getGlobal(key: string): Promise<string | undefined> {
      const rows = await db
        .select({ value: globalSettings.value })
        .from(globalSettings)
        .where(eq(globalSettings.key, key))
        .limit(1);
      return rows[0]?.value;
    },

    async setGlobal(key: string, value: string): Promise<void> {
      await db
        .insert(globalSettings)
        .values({ key, value })
        .onConflictDoUpdate({ target: globalSettings.key, set: { value, updatedAt: new Date() } });
    },

    async getOverride<T>(key: string): Promise<T | undefined> {
      const rows = await db
        .select({ value: configOverrides.value })
        .from(configOverrides)
        .where(eq(configOverrides.key, key))
        .limit(1);
      return rows[0]?.value as T | undefined;
    },

    async setOverride(key: string, value: unknown): Promise<void> {
      await db
        .insert(configOverrides)
        .values({ key, value })
        .onConflictDoUpdate({ target: configOverrides.key, set: { value, updatedAt: new Date() } });
    },

    async deleteOverride(key: string): Promise<boolean> {
      const deleted = await db
        .delete(configOverrides)
        .where(eq(configOverrides.key, key))
        .returning({ key: configOverrides.key });
      return deleted.length > 0;
    },

    async listOverrides(): Promise<{ key: string; value: unknown; updatedAt: Date }[]> {
      return db
        .select({
          key: configOverrides.key,
          value: configOverrides.value,
          updatedAt: configOverrides.updatedAt,
        })
        .from(configOverrides);
    },
  };
}

export type SettingsRepo = ReturnType<typeof createSettingsRepo>;
