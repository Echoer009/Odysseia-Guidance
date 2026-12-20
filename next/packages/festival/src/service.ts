import { asc, desc, eq, sql } from "drizzle-orm";
import type { FestivalContext, FestivalProvider } from "@bg/core";
import type { Db } from "@bg/db";
import {
  balances,
  festivalContributions,
  festivalState,
  transactions,
} from "@bg/db";
import { mergeEmoji, renderPromptBlock } from "./overlay.ts";
import { FESTIVALS } from "./registry.ts";
import type { FestivalDef, FestivalFaction, FestivalPhase } from "./types.ts";

type StateRow = typeof festivalState.$inferSelect;
type StateUpdate = Partial<
  Pick<StateRow, "enabled" | "forcedPhaseId" | "forcedFactionId" | "winnerFactionId" | "settledAt">
>;

export interface FestivalLeaderboardEntry {
  factionId: string;
  name: string;
  points: number;
}

export interface FestivalStateView {
  enabled: boolean | null;
  forcedPhaseId: string | null;
  forcedFactionId: string | null;
  winnerFactionId: string | null;
  settledAt: Date | null;
}

export interface FestivalStatus {
  festival?: FestivalDef;
  phase?: FestivalPhase;
  faction?: FestivalFaction;
  state?: FestivalStateView;
  leaderboard: FestivalLeaderboardEntry[];
}

export type ContributeResult =
  | { ok: true; points: number; balance: number }
  | { ok: false; reason: "insufficient" };

export interface SettledFestival {
  festivalId: string;
  factionId: string;
  points: number;
}

export interface FestivalService extends FestivalProvider {
  status(now: Date): Promise<FestivalStatus>;
  setEnabled(festivalId: string, value: boolean | null): Promise<void>;
  forcePhase(festivalId: string, phaseId: string | null): Promise<void>;
  forceFaction(festivalId: string, factionId: string | null): Promise<void>;
  contribute(input: {
    userId: string;
    factionId: string;
    itemId: string;
    now: Date;
  }): Promise<ContributeResult>;
  leaderboard(festivalId: string): Promise<FestivalLeaderboardEntry[]>;
  settleDue(now: Date): Promise<SettledFestival[]>;
}

export interface FestivalServiceOptions {
  db: Db;
  festivals?: FestivalDef[];
  /** 状态缓存毫秒数；默认 30 秒。 */
  stateTtlMs?: number;
  /** gacha 抽点用；测试可注入。 */
  random?: () => number;
}

interface ResolvedFestival {
  def: FestivalDef;
  state?: StateRow;
  phase?: FestivalPhase;
  faction?: FestivalFaction;
  showcase: boolean;
}

function inWindow(start: string, end: string, now: Date): boolean {
  const time = now.getTime();
  return time >= Date.parse(start) && time < Date.parse(end);
}

function phaseFor(
  def: FestivalDef,
  state: StateRow | undefined,
  now: Date,
): FestivalPhase | undefined {
  if (state?.forcedPhaseId) {
    const forced = def.phases?.find((phase) => phase.id === state.forcedPhaseId);
    if (forced) return forced;
  }
  return def.phases?.find((phase) => inWindow(phase.start, phase.end, now));
}

function factionFor(
  def: FestivalDef,
  state: StateRow | undefined,
): FestivalFaction | undefined {
  if (state?.forcedFactionId) {
    return def.factions?.find((faction) => faction.id === state.forcedFactionId);
  }
  if (state?.winnerFactionId) {
    return def.factions?.find((faction) => faction.id === state.winnerFactionId);
  }
  return undefined;
}

function stateView(state: StateRow | undefined): FestivalStateView {
  return {
    enabled: state?.enabled ?? null,
    forcedPhaseId: state?.forcedPhaseId ?? null,
    forcedFactionId: state?.forcedFactionId ?? null,
    winnerFactionId: state?.winnerFactionId ?? null,
    settledAt: state?.settledAt ?? null,
  };
}

export function createFestivalService(options: FestivalServiceOptions): FestivalService {
  const { db, festivals = FESTIVALS, stateTtlMs = 30_000, random = Math.random } = options;
  let cache: { loadedAt: number; states: Map<string, StateRow> } | undefined;

  const clearCache = () => {
    cache = undefined;
  };

  const loadStates = async (): Promise<Map<string, StateRow>> => {
    const now = Date.now();
    if (cache && now - cache.loadedAt < stateTtlMs) return cache.states;
    const rows = await db.select().from(festivalState);
    const states = new Map(rows.map((row) => [row.festivalId, row]));
    cache = { loadedAt: now, states };
    return states;
  };

  const requireFestival = (festivalId: string): FestivalDef => {
    const def = festivals.find((festival) => festival.id === festivalId);
    if (!def) throw new Error(`没有这个节日: ${festivalId}`);
    return def;
  };

  const resolve = (states: Map<string, StateRow>, now: Date): ResolvedFestival | undefined => {
    const time = now.getTime();
    let chosen:
      | { def: FestivalDef; state?: StateRow; start: number; showcase: boolean }
      | undefined;

    for (const def of festivals) {
      const state = states.get(def.id);
      if (state?.enabled === false) continue;

      let showcase = false;
      let active = state?.enabled === true || inWindow(def.start, def.end, now);
      if (!active && state?.winnerFactionId && def.winnerShowcase) {
        const windowEnd = Date.parse(def.end);
        const showcaseEnd = windowEnd + def.winnerShowcase.days * 86_400_000;
        if (time >= windowEnd && time < showcaseEnd) {
          active = true;
          showcase = true;
        }
      }
      if (!active) continue;

      const start = Date.parse(def.start);
      // 多个节日同时生效时，更晚开始的（更具体的）覆盖长期活动。
      if (!chosen || start > chosen.start) chosen = { def, state, start, showcase };
    }
    if (!chosen) return undefined;
    const winnerId = chosen.state?.winnerFactionId;
    return {
      def: chosen.def,
      state: chosen.state,
      phase: chosen.showcase ? undefined : phaseFor(chosen.def, chosen.state, now),
      faction: chosen.showcase
        ? chosen.def.factions?.find((faction) => faction.id === winnerId)
        : factionFor(chosen.def, chosen.state),
      showcase: chosen.showcase,
    };
  };

  const leaderboardFor = async (festivalId: string): Promise<FestivalLeaderboardEntry[]> => {
    const rows = await db
      .select({
        factionId: festivalContributions.factionId,
        points: sql<number>`coalesce(sum(${festivalContributions.points}), 0)::int`,
      })
      .from(festivalContributions)
      .where(eq(festivalContributions.festivalId, festivalId))
      .groupBy(festivalContributions.factionId)
      .orderBy(
        desc(sql`coalesce(sum(${festivalContributions.points}), 0)`),
        asc(festivalContributions.factionId),
      );
    const def = festivals.find((festival) => festival.id === festivalId);
    return rows.map((row) => ({
      ...row,
      name:
        def?.factions?.find((faction) => faction.id === row.factionId)?.name ??
        row.factionId,
    }));
  };

  const upsertState = async (festivalId: string, values: StateUpdate): Promise<void> => {
    const now = new Date();
    await db
      .insert(festivalState)
      .values({ festivalId, ...values, updatedAt: now })
      .onConflictDoUpdate({
        target: festivalState.festivalId,
        set: { ...values, updatedAt: now },
      });
    clearCache();
  };

  const settleDue = async (now: Date): Promise<SettledFestival[]> => {
    const states = await loadStates();
    const settled: SettledFestival[] = [];
    for (const def of festivals) {
      if (!def.factions || def.factions.length === 0) continue;
      if (Date.parse(def.end) > now.getTime()) continue;
      const state = states.get(def.id);
      if (state?.settledAt) continue;

      const winner = (await leaderboardFor(def.id))[0];
      if (!winner) continue;

      await db
        .insert(festivalState)
        .values({
          festivalId: def.id,
          winnerFactionId: winner.factionId,
          settledAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: festivalState.festivalId,
          set: {
            winnerFactionId: winner.factionId,
            settledAt: now,
            updatedAt: now,
          },
        });
      settled.push({
        festivalId: def.id,
        factionId: winner.factionId,
        points: winner.points,
      });
    }
    if (settled.length > 0) clearCache();
    return settled;
  };

  /** 进入胜者展示期前必须先把胜者算出来，否则 current/status 要等定时任务。 */
  const settleIfNeeded = async (now: Date): Promise<void> => {
    const states = await loadStates();
    const time = now.getTime();
    const due = festivals.some((def) => {
      if (!def.winnerShowcase || (def.factions?.length ?? 0) === 0) return false;
      const windowEnd = Date.parse(def.end);
      const showcaseEnd = windowEnd + def.winnerShowcase.days * 86_400_000;
      return (
        time >= windowEnd &&
        time < showcaseEnd &&
        !states.get(def.id)?.settledAt
      );
    });
    if (due) await settleDue(now);
  };

  return {
    async current(now: Date): Promise<FestivalContext | undefined> {
      await settleIfNeeded(now);
      const resolved = resolve(await loadStates(), now);
      if (!resolved) return undefined;
      const { def, phase, faction } = resolved;
      return {
        festivalId: def.id,
        name: def.name,
        promptBlock: renderPromptBlock(def, phase, faction),
        emoji: mergeEmoji(def.emoji, phase?.emoji, faction?.emoji),
      };
    },

    async status(now: Date): Promise<FestivalStatus> {
      await settleIfNeeded(now);
      const resolved = resolve(await loadStates(), now);
      if (!resolved) return { leaderboard: [] };
      const { def, state, phase, faction } = resolved;
      return {
        festival: def,
        phase,
        faction,
        state: stateView(state),
        leaderboard: await leaderboardFor(def.id),
      };
    },

    async setEnabled(festivalId: string, value: boolean | null): Promise<void> {
      requireFestival(festivalId);
      await upsertState(festivalId, { enabled: value });
    },

    async forcePhase(festivalId: string, phaseId: string | null): Promise<void> {
      const def = requireFestival(festivalId);
      if (phaseId !== null && !def.phases?.some((phase) => phase.id === phaseId)) {
        throw new Error(`节日 ${festivalId} 没有阶段: ${phaseId}`);
      }
      await upsertState(festivalId, { forcedPhaseId: phaseId });
    },

    async forceFaction(festivalId: string, factionId: string | null): Promise<void> {
      const def = requireFestival(festivalId);
      if (factionId !== null && !def.factions?.some((faction) => faction.id === factionId)) {
        throw new Error(`节日 ${festivalId} 没有阵营: ${factionId}`);
      }
      await upsertState(festivalId, { forcedFactionId: factionId });
    },

    async contribute(input): Promise<ContributeResult> {
      const resolved = resolve(await loadStates(), input.now);
      if (!resolved) throw new Error("当前没有生效的节日");
      if (resolved.showcase) throw new Error("节日活动已经结束，不能再贡献");
      const { def } = resolved;
      const targetFaction = def.factions?.find((item) => item.id === input.factionId);
      if (!targetFaction) throw new Error(`节日 ${def.id} 没有阵营: ${input.factionId}`);
      const item = targetFaction.items.find((entry) => entry.id === input.itemId);
      if (!item) throw new Error(`阵营 ${targetFaction.id} 没有物品: ${input.itemId}`);

      const [minPoints, maxPoints] = item.pointsRange ?? [0, 0];
      const points = item.pointsRange
        ? Math.min(
            maxPoints,
            Math.max(minPoints, Math.floor(random() * (maxPoints - minPoints + 1)) + minPoints),
          )
        : item.points;
      const reason = `节日贡献:${def.name}·${targetFaction.name}·${item.name}`;
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ balance: balances.balance })
          .from(balances)
          .where(eq(balances.userId, input.userId))
          .limit(1)
          .for("update");
        if (!row || row.balance < item.price) {
          return { ok: false, reason: "insufficient" } as const;
        }
        const balance = row.balance - item.price;
        await tx
          .update(balances)
          .set({ balance, updatedAt: input.now })
          .where(eq(balances.userId, input.userId));
        await tx.insert(transactions).values({
          userId: input.userId,
          amount: -item.price,
          reason,
          timestamp: input.now,
        });
        await tx.insert(festivalContributions).values({
          festivalId: def.id,
          factionId: targetFaction.id,
          userId: input.userId,
          itemId: item.id,
          points,
          createdAt: input.now,
        });
        return { ok: true, points, balance } as const;
      });
    },

    leaderboard(festivalId: string): Promise<FestivalLeaderboardEntry[]> {
      requireFestival(festivalId);
      return leaderboardFor(festivalId);
    },

    settleDue(now: Date): Promise<SettledFestival[]> {
      return settleDue(now);
    },
  };
}
