import { and, desc, eq, gte, sql } from "drizzle-orm";
import {
  UserError,
  type ImageInput,
  type Snowflake,
} from "@bg/core";
import { createSettingsRepo, lockUser, postBalance, type Db, type DbTx } from "@bg/db";
import {
  affection,
  commandSettings,
  dailyStats,
  documents,
  interactionLogs,
  mutedChannels,
  personaPreferences,
  toolSettings,
} from "@bg/db";
import { createMemory, type MemoryService } from "./memory.ts";
import {
  adaptConfessionPersona,
  affectionLevelName,
  confessionPrompt,
  DAILY_CONFESSION_LIMIT,
  DAILY_FEEDING_LIMIT,
  DEFAULT_CONFESSION_COOLDOWN_SECONDS,
  DEFAULT_CONFESSION_IMAGE,
  DEFAULT_DAILY_AFFECTION_CAP,
  DEFAULT_DISABLED_INTERACTION_IDS,
  DEFAULT_FEEDING_COOLDOWN_SECONDS,
  DEFAULT_FEEDING_IMAGE,
  feedingPrompt,
  parseConfessionResponse,
  parseFeedResponse,
} from "./prompts.ts";
import { createTutorials, type TutorialService } from "./tutorials.ts";
import type {
  AffectionView,
  ConfessResult,
  FeedResult,
  MemberCard,
  PersonaStyle,
  PlayDeps,
} from "./types.ts";

type Transaction = DbTx;
type Executor = Db | Transaction;
type InteractionType = "feeding" | "confession";
type CommandName = "投喂" | "忏悔" | "好感度" | "blackjack";

const PERSONA_STYLES: readonly PersonaStyle[] = ["default", "gentle", "frank"];

function beijingDate(now: Date): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

/** 北京时区当天零点对应的 UTC 时间。 */
function startOfBeijingDay(now: Date): Date {
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    ) - 8 * 3600_000,
  );
}

function formatRemaining(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}小时${minutes}分钟` : `${minutes}分钟`;
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function toSeconds(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export interface PlayService {
  feed(input: {
    userId: string;
    displayName: string;
    image: ImageInput;
    isDeveloper: boolean;
    now: Date;
  }): Promise<FeedResult>;
  confess(input: {
    userId: string;
    displayName: string;
    text: string;
    isDeveloper: boolean;
    now: Date;
  }): Promise<ConfessResult>;
  affection(userId: string, now: Date): Promise<AffectionView>;
  commandAllowed(
    command: CommandName,
    where: {
      channelId: string;
      threadOwnerId?: string;
      userId: string;
      now: Date;
    },
  ): Promise<void>;
  persona: {
    get(userId: string): Promise<PersonaStyle>;
    set(userId: string, style: PersonaStyle): Promise<void>;
  };
  tools: {
    get(userId: string): Promise<string[] | null>;
    set(userId: string, enabled: string[]): Promise<void>;
  };
  commands: {
    get(userId: string): Promise<string[] | null>;
    set(userId: string, enabled: string[]): Promise<void>;
  };
  profile: {
    get(userId: string): Promise<MemberCard | undefined>;
  };
  memory: MemoryService;
  tutorials: TutorialService;
}

export function createPlay(deps: PlayDeps): PlayService {
  const { db, embedder, generator, identity } = deps;

  const settings = createSettingsRepo(db);

  async function loadCooldown(key: string, fallback: number): Promise<number> {
    return toSeconds(await settings.getOverride<unknown>(key), fallback);
  }

  async function dailyCap(): Promise<number> {
    const value = await settings.getOverride<{ DAILY_CHAT_AFFECTION_CAP?: unknown }>("affection.config");
    return toSeconds(value?.DAILY_CHAT_AFFECTION_CAP, DEFAULT_DAILY_AFFECTION_CAP);
  }

  async function feedingEnabled(): Promise<boolean> {
    const value = await settings.getGlobal("feeding_command_enabled");
    return value === undefined || ["true", "1", "yes", "on"].includes(value.toLowerCase());
  }

  async function assertInteractionAvailable(
    executor: Executor,
    input: {
      userId: string;
      type: InteractionType;
      isDeveloper: boolean;
      now: Date;
      cooldownSeconds: number;
    },
  ): Promise<void> {
    if (input.isDeveloper) return;

    const [last] = await executor
      .select({ timestamp: interactionLogs.timestamp })
      .from(interactionLogs)
      .where(
        and(
          eq(interactionLogs.userId, input.userId),
          eq(interactionLogs.type, input.type),
        ),
      )
      .orderBy(desc(interactionLogs.timestamp))
      .limit(1);

    if (last) {
      const remaining =
        input.cooldownSeconds * 1000 - (input.now.getTime() - last.timestamp.getTime());
      if (remaining > 0) {
        const formatted = formatRemaining(remaining);
        throw new UserError(
          input.type === "feeding"
            ? `饱啦饱啦, **${formatted}** 后再来吧！`
            : `你的忏悔太频繁了，请在 **${formatted}** 后再来吧！`,
        );
      }
    }

    const [todayCount] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(interactionLogs)
      .where(
        and(
          eq(interactionLogs.userId, input.userId),
          eq(interactionLogs.type, input.type),
          gte(interactionLogs.timestamp, startOfBeijingDay(input.now)),
        ),
      );
    const limit =
      input.type === "feeding" ? DAILY_FEEDING_LIMIT : DAILY_CONFESSION_LIMIT;
    if ((todayCount?.count ?? 0) >= limit) {
      throw new UserError(
        input.type === "feeding"
          ? "你今天已经给我吃三次啦,肚子饱饱的,明天再说吧！"
          : "今天已经忏悔三次了, 明天再说吧！",
      );
    }
  }

  async function addAffection(
    tx: Transaction,
    userId: string,
    gain: number,
    now: Date,
  ): Promise<number> {
    const today = beijingDate(now);
    const [existing] = await tx
      .select()
      .from(affection)
      .where(eq(affection.userId, userId))
      .for("update");
    const dailyGain =
      existing && existing.lastUpdateDate === today ? existing.dailyGain : 0;
    const points = (existing?.points ?? 0) + gain;
    if (existing) {
      await tx
        .update(affection)
        .set({
          points,
          dailyGain,
          lastUpdateDate: today,
          lastInteractionDate: today,
          updatedAt: now,
        })
        .where(eq(affection.userId, userId));
    } else {
      await tx.insert(affection).values({
        userId,
        points,
        dailyGain,
        lastUpdateDate: today,
        lastInteractionDate: today,
        updatedAt: now,
      });
    }
    return points;
  }

  async function bumpDailyStat(
    executor: Executor,
    type: InteractionType,
    now: Date,
  ): Promise<void> {
    const statDate = beijingDate(now);
    if (type === "feeding") {
      await executor
        .insert(dailyStats)
        .values({ statDate, feedingCount: 1 })
        .onConflictDoUpdate({
          target: dailyStats.statDate,
          set: { feedingCount: sql`${dailyStats.feedingCount} + 1` },
        });
      return;
    }
    await executor
      .insert(dailyStats)
      .values({ statDate, confessionCount: 1 })
      .onConflictDoUpdate({
        target: dailyStats.statDate,
        set: { confessionCount: sql`${dailyStats.confessionCount} + 1` },
      });
  }

  async function readAffection(
    executor: Executor,
    userId: string,
    now: Date,
  ): Promise<{ points: number; dailyGain: number }> {
    const [row] = await executor
      .select()
      .from(affection)
      .where(eq(affection.userId, userId))
      .limit(1);
    const today = beijingDate(now);
    return {
      points: row?.points ?? 0,
      dailyGain: row && row.lastUpdateDate === today ? row.dailyGain : 0,
    };
  }

  async function ownerAllowsCommand(
    ownerId: Snowflake,
    command: CommandName,
  ): Promise<boolean> {
    const [row] = await db
      .select({ enabled: commandSettings.enabledCommands })
      .from(commandSettings)
      .where(eq(commandSettings.userId, ownerId))
      .limit(1);
    if (!row) return true;
    return row.enabled.includes(command);
  }

  return {
    async feed(input) {
      if (!(await feedingEnabled())) {
        throw new UserError("投喂功能暂时关闭啦～");
      }
      const cooldown = await loadCooldown(
        "feature.feeding_cooldown",
        DEFAULT_FEEDING_COOLDOWN_SECONDS,
      );
      await assertInteractionAvailable(db, {
        userId: input.userId,
        type: "feeding",
        isDeveloper: input.isDeveloper,
        now: input.now,
        cooldownSeconds: cooldown,
      });

      const persona = await deps.persona();
      const raw = await generator.generate({
        system: persona.prompt,
        messages: [
          {
            role: "user",
            text: feedingPrompt(identity),
            images: [input.image],
          },
        ],
        temperature: 1.0,
      });
      const parsed = parseFeedResponse(raw);

      const reward = await db.transaction(async (tx) => {
        await lockUser(tx, input.userId);
        // 模型调用期间可能被并发请求抢先，锁内重查冷却与次数再发奖励。
        await assertInteractionAvailable(tx, {
          userId: input.userId,
          type: "feeding",
          isDeveloper: input.isDeveloper,
          now: input.now,
          cooldownSeconds: cooldown,
        });
        await addAffection(tx, input.userId, parsed.affection, input.now);
        let coins = 0;
        if (parsed.coins > 0) {
          coins = parsed.coins;
          await postBalance(tx, input.userId, coins, "投喂奖励", input.now);
        }
        await tx.insert(interactionLogs).values({
          userId: input.userId,
          type: "feeding",
          timestamp: input.now,
        });
        await bumpDailyStat(tx, "feeding", input.now);
        return coins;
      });

      const imageUrl =
        (await deps.responseImage("feeding", input.now)) ?? DEFAULT_FEEDING_IMAGE;
      return { text: parsed.text, affection: parsed.affection, coins: reward, imageUrl };
    },

    async confess(input) {
      const cooldown = await loadCooldown(
        "feature.confession_cooldown",
        DEFAULT_CONFESSION_COOLDOWN_SECONDS,
      );
      await assertInteractionAvailable(db, {
        userId: input.userId,
        type: "confession",
        isDeveloper: input.isDeveloper,
        now: input.now,
        cooldownSeconds: cooldown,
      });

      const before = await readAffection(db, input.userId, input.now);
      const persona = await deps.persona();
      const raw = await generator.generate({
        system: adaptConfessionPersona(persona.prompt, input.displayName),
        messages: [
          {
            role: "user",
            text: confessionPrompt({
              identity,
              userName: input.displayName,
              content: input.text,
              levelName: affectionLevelName(before.points),
            }),
          },
        ],
        temperature: 1.1,
      });
      const parsed = parseConfessionResponse(raw);

      const result = await db.transaction(async (tx) => {
        await lockUser(tx, input.userId);
        await assertInteractionAvailable(tx, {
          userId: input.userId,
          type: "confession",
          isDeveloper: input.isDeveloper,
          now: input.now,
          cooldownSeconds: cooldown,
        });
        const current = await readAffection(tx, input.userId, input.now);
        // 旧逻辑：好感度已经 ≥20 的玩家忏悔不再加分，但仍记一次忏悔。
        const change = current.points >= 20 ? 0 : parsed.affectionChange;
        const points =
          change > 0
            ? await addAffection(tx, input.userId, change, input.now)
            : current.points;
        await tx.insert(interactionLogs).values({
          userId: input.userId,
          type: "confession",
          timestamp: input.now,
        });
        await bumpDailyStat(tx, "confession", input.now);
        return { change, points };
      });

      const imageUrl =
        (await deps.responseImage("confession", input.now)) ??
        DEFAULT_CONFESSION_IMAGE;
      return {
        text: parsed.text,
        affectionChange: result.change,
        points: result.points,
        imageUrl,
      };
    },

    async affection(userId, now) {
      const status = await readAffection(db, userId, now);
      return {
        points: status.points,
        levelName: affectionLevelName(status.points),
        dailyGain: status.dailyGain,
        dailyCap: await dailyCap(),
      };
    },

    async commandAllowed(command, where) {
      const [mute] = await db
        .select({ mutedUntil: mutedChannels.mutedUntil })
        .from(mutedChannels)
        .where(eq(mutedChannels.channelId, where.channelId))
        .limit(1);
      if (mute?.mutedUntil && mute.mutedUntil.getTime() > where.now.getTime()) {
        throw new UserError("呜…我现在不能在这里说话啦…");
      }

      const override = await settings.getOverride<unknown>("channels.disabled_interaction_ids");
      const disabled = Array.isArray(override) ? override.map(String) : DEFAULT_DISABLED_INTERACTION_IDS;
      if (disabled.includes(where.channelId)) {
        throw new UserError("嘘... 在这里我需要保持安静，我们去别的地方聊吧？");
      }

      if (
        where.threadOwnerId &&
        where.threadOwnerId !== where.userId &&
        !(await ownerAllowsCommand(where.threadOwnerId, command))
      ) {
        throw new UserError(`帖子主人没有开启 \`/${command}\` 功能哦～`);
      }
    },

    persona: {
      async get(userId) {
        const [row] = await db
          .select({ style: personaPreferences.style })
          .from(personaPreferences)
          .where(eq(personaPreferences.userId, userId))
          .limit(1);
        return PERSONA_STYLES.includes(row?.style as PersonaStyle)
          ? (row!.style as PersonaStyle)
          : "default";
      },

      async set(userId, style) {
        await db
          .insert(personaPreferences)
          .values({ userId, style })
          .onConflictDoUpdate({
            target: personaPreferences.userId,
            set: { style, updatedAt: sql`now()` },
          });
      },
    },

    tools: {
      async get(userId) {
        const [row] = await db
          .select({ enabled: toolSettings.enabledTools })
          .from(toolSettings)
          .where(eq(toolSettings.userId, userId))
          .limit(1);
        return row ? row.enabled : null;
      },

      async set(userId, enabled) {
        const value = [...new Set(enabled)];
        await db
          .insert(toolSettings)
          .values({ userId, enabledTools: value })
          .onConflictDoUpdate({
            target: toolSettings.userId,
            set: { enabledTools: value, updatedAt: sql`now()` },
          });
      },
    },

    commands: {
      async get(userId) {
        const [row] = await db
          .select({ enabled: commandSettings.enabledCommands })
          .from(commandSettings)
          .where(eq(commandSettings.userId, userId))
          .limit(1);
        return row ? row.enabled : null;
      },

      async set(userId, enabled) {
        const value = [...new Set(enabled)];
        await db
          .insert(commandSettings)
          .values({ userId, enabledCommands: value })
          .onConflictDoUpdate({
            target: commandSettings.userId,
            set: { enabledCommands: value, updatedAt: sql`now()` },
          });
      },
    },

    profile: {
      async get(userId) {
        const [row] = await db
          .select({
            title: documents.title,
            metadata: documents.metadata,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .where(and(eq(documents.kind, "member"), eq(documents.authorId, userId)))
          .orderBy(desc(documents.id))
          .limit(1);
        if (!row) return undefined;
        const metadata = row.metadata as {
          profile?: Record<string, unknown>;
        };
        const profile = metadata.profile ?? {};
        return {
          name: readString(profile, "name") ?? row.title ?? "未知",
          personality: readString(profile, "personality"),
          background: readString(profile, "background"),
          preferences: readString(profile, "preferences"),
          updatedAt: row.updatedAt,
        };
      },
    },

    memory: createMemory(db),
    tutorials: createTutorials({ db, embedder }),
  };
}
