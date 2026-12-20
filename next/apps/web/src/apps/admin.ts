import { join, normalize, sep } from "node:path";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import {
  auditLog,
  blacklists,
  channelSettings,
  createContentFilterRepo,
  createSettingsRepo,
  dailyReplyStats,
  documents,
  festivalContributions,
  festivalState,
  guildSettings,
  lockUser,
  mutedChannels,
  postBalance,
  readBalance,
  scopeInstructions,
  shopItems,
  warmupChannels,
  type Db,
} from "@bg/db";
import { FESTIVALS, createFestivalService } from "@bg/festival";
import { HttpError, json, readJson, type Route, type WebApp } from "../http.ts";
import { createAdminAuth, type AdminAuthDeps } from "./admin-auth.ts";
import { createDataRoutes, recordAudit } from "./admin-data.ts";
import {
  CONFIG_REGISTRY,
  PROTECTED_TOOLS_DEFAULT,
  TOOL_CATALOG,
  buildPersonaEntries,
} from "./admin-registry.ts";

export interface AdminAppDeps {
  db: Db;
  auth: AdminAuthDeps;
  /** 允许查看/编辑冷却和暖贴的服务器列表，第一个为主服务器 */
  guildIds: readonly string[];
  /** 公开法律页目录（含 terms-of-service.html / privacy-policy.html）；可为空 */
  legalDir?: string;
  /** 覆盖后台前端静态目录（默认使用仓内 apps/admin-ui） */
  staticDir?: string;
  now?: () => Date;
}

const LEGAL_FILES: Record<string, string> = {
  "terms-of-service": "terms-of-service.html",
  "privacy-policy": "privacy-policy.html",
};

const VALID_SCOPES: Record<string, true> = {
  global: true,
  guild: true,
  channel: true,
  thread: true,
};

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ["true", "1", "yes", "on"].includes(value.toLowerCase());
}

function splitCsv(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set(value.split(",").map((s) => s.trim()).filter(Boolean))];
}

function createLegalRoutes(legalDir?: string): Route[] {
  if (!legalDir) return [];
  const root = normalize(legalDir);
  const serve = async (page: string): Promise<Response> => {
    const filename = LEGAL_FILES[page];
    if (!filename) throw new HttpError(404, "Not Found");
    const target = normalize(join(root, filename));
    if (!target.startsWith(root + sep)) throw new HttpError(404, "Not Found");
    const file = Bun.file(target);
    if (!(await file.exists())) throw new HttpError(404, "Not Found");
    return new Response(file, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  };
  const paths = ["/legal/:page", "/legal/:app/:page", "/admin/legal/:page"];
  const routes: Route[] = [];
  for (const path of paths) {
    routes.push({ method: "GET", path, handler: (_req, p) => serve(p.page!) });
    routes.push({ method: "HEAD", path, handler: (_req, p) => serve(p.page!) });
  }
  return routes;
}

export function createAdminApp(deps: AdminAppDeps): WebApp {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const primaryGuildId = deps.guildIds[0] ?? deps.auth.primaryGuildId;
  const auth = createAdminAuth(deps.auth);
  const settings = createSettingsRepo(db);
  const contentFilter = createContentFilterRepo(db, { cacheTtlMs: 0 });
  const festivals = createFestivalService({ db, stateTtlMs: 0 });
  const personaEntries = buildPersonaEntries();
  const personaMap = new Map(personaEntries.map((entry) => [entry.key, entry]));
  const configMap = new Map(CONFIG_REGISTRY.map((entry) => [entry.key, entry]));
  const toolCatalogMap = new Map(TOOL_CATALOG.map((t) => [t.name, t]));

  const writeAudit = (
    userId: string,
    action: string,
    targetType: string,
    targetId: string,
    detail?: unknown,
  ) => recordAudit(db, userId, action, targetType, targetId, detail);

  async function readGlobalSettings() {
    const [chatRaw, feedingRaw, delayRaw, guildRow] = await Promise.all([
      settings.getGlobal("chat_enabled"),
      settings.getGlobal("feeding_command_enabled"),
      settings.getGlobal("reply_delay_seconds"),
      primaryGuildId
        ? db
            .select({ warmupEnabled: guildSettings.warmupEnabled })
            .from(guildSettings)
            .where(eq(guildSettings.guildId, primaryGuildId))
            .limit(1)
        : Promise.resolve([]),
    ]);
    const parsedDelay = delayRaw === undefined ? 30 : Number.parseInt(delayRaw, 10);
    return {
      chat_enabled: parseBool(chatRaw, true),
      feeding_command_enabled: parseBool(feedingRaw, true),
      warm_up_enabled: guildRow[0]?.warmupEnabled ?? true,
      reply_delay_seconds: Number.isFinite(parsedDelay) ? parsedDelay : 30,
    };
  }

  async function readToolsStatus() {
    const [disabledRaw, protectedRaw] = await Promise.all([
      settings.getGlobal("disabled_tools"),
      settings.getGlobal("protected_tools"),
    ]);
    const disabledSet = new Set(splitCsv(disabledRaw));
    const protectedList = splitCsv(protectedRaw);
    const protectedSet = new Set(
      protectedList.length > 0 ? protectedList : PROTECTED_TOOLS_DEFAULT,
    );
    return TOOL_CATALOG.map((tool) => ({
      name: tool.name,
      description: tool.description,
      enabled: !disabledSet.has(tool.name),
      protected: protectedSet.has(tool.name),
    }));
  }

  async function readFilterKeywords() {
    const rows = await contentFilter.listWithStatus();
    const keywords: string[] = [];
    const ignore: string[] = [];
    for (const row of rows) {
      if (row.ignored) ignore.push(row.keyword);
      else keywords.push(row.keyword);
    }
    return { keywords, ignore };
  }

  const routes: Route[] = [
    ...auth.routes,

    // --- 概览与审计 ---
    {
      method: "GET",
      path: "/api/stats/overview",
      handler: auth.protect(async () => {
        const currentTime = now();
        const [
          memberCount,
          shopCount,
          blacklistCount,
          mutedCount,
          scopeCount,
          recentReplies,
          festivalStatus,
          globalCfg,
        ] = await Promise.all([
          db
            .select({ c: sql<number>`count(*)::int` })
            .from(documents)
            .where(eq(documents.kind, "member")),
          db.select({ c: sql<number>`count(*)::int` }).from(shopItems),
          db
            .select({ c: sql<number>`count(*)::int` })
            .from(blacklists)
            .where(gt(blacklists.expiresAt, currentTime)),
          db
            .select({ c: sql<number>`count(*)::int` })
            .from(mutedChannels)
            .where(gt(mutedChannels.mutedUntil, currentTime)),
          db
            .select({ c: sql<number>`count(*)::int` })
            .from(scopeInstructions)
            .where(eq(scopeInstructions.enabled, true)),
          db
            .select({
              statDate: dailyReplyStats.statDate,
              replyCount: dailyReplyStats.replyCount,
            })
            .from(dailyReplyStats)
            .orderBy(desc(dailyReplyStats.statDate))
            .limit(14),
          festivals.status(currentTime),
          readGlobalSettings(),
        ]);

        return json({
          member_count: Number(memberCount[0]?.c ?? 0),
          shop_items_count: Number(shopCount[0]?.c ?? 0),
          blacklist_count: Number(blacklistCount[0]?.c ?? 0),
          muted_count: Number(mutedCount[0]?.c ?? 0),
          scope_instructions_count: Number(scopeCount[0]?.c ?? 0),
          active_festival: festivalStatus.festival
            ? {
                id: festivalStatus.festival.id,
                name: festivalStatus.festival.name,
                phase: festivalStatus.phase?.name ?? null,
              }
            : null,
          global: globalCfg,
          daily_replies: recentReplies.reverse().map((r) => ({
            date: r.statDate,
            count: r.replyCount,
          })),
        });
      }),
    },
    {
      method: "GET",
      path: "/api/audit",
      handler: auth.protect(async (req) => {
        const url = new URL(req.url);
        const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
        const pageSize = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("page_size") ?? "50", 10) || 50));
        const targetType = url.searchParams.get("target_type")?.trim() || "";
        const where = targetType ? eq(auditLog.targetType, targetType) : undefined;

        const countQuery = db.select({ c: sql<number>`count(*)::int` }).from(auditLog);
        const total = Number((where ? await countQuery.where(where) : await countQuery)[0]?.c ?? 0);

        const listQuery = db.select().from(auditLog);
        const rows = await (where ? listQuery.where(where) : listQuery)
          .orderBy(desc(auditLog.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        return json({
          items: rows.map((row) => ({
            id: row.id,
            user_id: row.userId,
            action: row.action,
            target_type: row.targetType,
            target_id: row.targetId,
            detail: row.detail,
            created_at: row.createdAt.toISOString(),
          })),
          total,
          page,
          page_size: pageSize,
        });
      }),
    },

    // --- 全局开关 ---
    {
      method: "GET",
      path: "/api/settings/global",
      handler: auth.protect(async () => json(await readGlobalSettings())),
    },
    {
      method: "PUT",
      path: "/api/settings/global",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{
          chat_enabled?: boolean;
          feeding_command_enabled?: boolean;
          warm_up_enabled?: boolean;
          reply_delay_seconds?: number;
        }>(req);

        if (typeof body.chat_enabled === "boolean") {
          await settings.setGlobal("chat_enabled", body.chat_enabled ? "True" : "False");
        }
        if (typeof body.feeding_command_enabled === "boolean") {
          await settings.setGlobal(
            "feeding_command_enabled",
            body.feeding_command_enabled ? "True" : "False",
          );
        }
        if (typeof body.warm_up_enabled === "boolean" && primaryGuildId) {
          await db
            .insert(guildSettings)
            .values({ guildId: primaryGuildId, warmupEnabled: body.warm_up_enabled })
            .onConflictDoUpdate({
              target: guildSettings.guildId,
              set: { warmupEnabled: body.warm_up_enabled, updatedAt: now() },
            });
        }
        if (body.reply_delay_seconds !== undefined) {
          const val = Math.round(Number(body.reply_delay_seconds));
          if (!Number.isInteger(val) || val < 0 || val > 120) {
            throw new HttpError(400, "回复延迟必须在 0 到 120 秒之间");
          }
          await settings.setGlobal("reply_delay_seconds", String(val));
        }

        const updated = await readGlobalSettings();
        await writeAudit(adminUserId, "update", "global_settings", primaryGuildId || "global", updated);
        return json(updated);
      }),
    },

    // --- 频道冷却 ---
    {
      method: "GET",
      path: "/api/cooldown/channels",
      handler: auth.protect(async () => {
        const rows = await db
          .select()
          .from(channelSettings)
          .orderBy(asc(channelSettings.guildId), asc(channelSettings.entityId));
        return json(
          rows.map((row) => ({
            guild_id: row.guildId,
            entity_id: row.entityId,
            entity_type: row.entityType,
            chat_enabled: row.chatEnabled,
            cooldown_seconds: row.cooldownSeconds,
            cooldown_duration: row.cooldownDuration,
            cooldown_limit: row.cooldownLimit,
            updated_at: row.updatedAt.toISOString(),
          })),
        );
      }),
    },
    {
      method: "PUT",
      path: "/api/cooldown/channels",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{
          guild_id?: string;
          entity_id?: string;
          entity_type?: string;
          chat_enabled?: boolean | null;
          cooldown_seconds?: number | null;
          cooldown_duration?: number | null;
          cooldown_limit?: number | null;
        }>(req);

        const guildId = String(body.guild_id ?? primaryGuildId ?? "").trim();
        const entityId = String(body.entity_id ?? "").trim();
        if (!guildId || !entityId) throw new HttpError(400, "guild_id 与 entity_id 不能为空");

        const entityType = body.entity_type === "category" ? "category" : "channel";
        const cooldownSeconds =
          body.cooldown_seconds === null || body.cooldown_seconds === undefined
            ? null
            : Math.trunc(Number(body.cooldown_seconds));
        const cooldownDuration =
          body.cooldown_duration === null || body.cooldown_duration === undefined
            ? null
            : Math.trunc(Number(body.cooldown_duration));
        const cooldownLimit =
          body.cooldown_limit === null || body.cooldown_limit === undefined
            ? null
            : Math.trunc(Number(body.cooldown_limit));

        if (cooldownSeconds !== null && (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 0)) {
          throw new HttpError(400, "固定冷却秒数不能为负");
        }
        if ((cooldownDuration !== null) !== (cooldownLimit !== null)) {
          throw new HttpError(400, "频率冷却的时长与次数需同时设置或同时留空");
        }
        if (cooldownDuration !== null && (cooldownDuration <= 0 || cooldownLimit! <= 0)) {
          throw new HttpError(400, "频率冷却的时长与次数必须为正数");
        }

        const fields = {
          entityType,
          chatEnabled: body.chat_enabled ?? null,
          cooldownSeconds,
          cooldownDuration,
          cooldownLimit,
          updatedAt: now(),
        };
        await db
          .insert(channelSettings)
          .values({ guildId, entityId, ...fields })
          .onConflictDoUpdate({
            target: [channelSettings.guildId, channelSettings.entityId],
            set: fields,
          });
        await writeAudit(adminUserId, "update", "channel_cooldown", `${guildId}:${entityId}`, fields);
        return json({ success: true });
      }),
    },
    {
      method: "DELETE",
      path: "/api/cooldown/channels/:guildId/:entityId",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const deleted = await db
          .delete(channelSettings)
          .where(
            and(
              eq(channelSettings.guildId, params.guildId!),
              eq(channelSettings.entityId, params.entityId!),
            ),
          )
          .returning({ entityId: channelSettings.entityId });
        if (deleted.length === 0) throw new HttpError(404, "频道配置不存在");
        await writeAudit(
          adminUserId,
          "delete",
          "channel_cooldown",
          `${params.guildId}:${params.entityId}`,
        );
        return json({ success: true });
      }),
    },

    // --- 暖贴频道 ---
    {
      method: "GET",
      path: "/api/warmup/channels",
      handler: auth.protect(async () => {
        const rows = await db
          .select()
          .from(warmupChannels)
          .orderBy(asc(warmupChannels.guildId), asc(warmupChannels.channelId));
        return json({
          guild_id: primaryGuildId,
          channels: rows.map((r) => ({ guild_id: r.guildId, channel_id: r.channelId })),
        });
      }),
    },
    {
      method: "PUT",
      path: "/api/warmup/channels",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{ guild_id?: string; channel_ids?: string[] }>(req);
        const guildId = String(body.guild_id ?? primaryGuildId ?? "").trim();
        if (!guildId) throw new HttpError(400, "缺少 guild_id");
        const ids = [
          ...new Set(
            (Array.isArray(body.channel_ids) ? body.channel_ids : [])
              .map((s) => String(s).trim())
              .filter(Boolean),
          ),
        ];
        await db.transaction(async (tx) => {
          await tx.delete(warmupChannels).where(eq(warmupChannels.guildId, guildId));
          if (ids.length > 0) {
            await tx.insert(warmupChannels).values(ids.map((channelId) => ({ guildId, channelId })));
          }
        });
        await writeAudit(adminUserId, "update", "warmup_channels", guildId, { channel_ids: ids });
        return json({ guild_id: guildId, channel_ids: ids });
      }),
    },

    // --- AI 工具开关 ---
    {
      method: "GET",
      path: "/api/tools",
      handler: auth.protect(async () => json(await readToolsStatus())),
    },
    {
      method: "PUT",
      path: "/api/tools",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{ disabled_tools?: string[] }>(req);
        const requested = Array.isArray(body.disabled_tools)
          ? [...new Set(body.disabled_tools.map((s) => String(s).trim()).filter(Boolean))]
          : [];
        const unknown = requested.filter((name) => !toolCatalogMap.has(name));
        if (unknown.length > 0) {
          throw new HttpError(400, `未知的工具: ${unknown.join(", ")}`);
        }
        const protectedRaw = await settings.getGlobal("protected_tools");
        const protectedList = splitCsv(protectedRaw);
        const protectedSet = new Set(
          protectedList.length > 0 ? protectedList : PROTECTED_TOOLS_DEFAULT,
        );
        const blocked = requested.filter((name) => protectedSet.has(name));
        if (blocked.length > 0) {
          throw new HttpError(400, `不能禁用系统保留工具: ${blocked.join(", ")}`);
        }
        await settings.setGlobal("disabled_tools", requested.join(","));
        await writeAudit(adminUserId, "update", "tools", "global", { disabled_tools: requested });
        return json(await readToolsStatus());
      }),
    },

    // --- 敏感词过滤 ---
    {
      method: "GET",
      path: "/api/filter/keywords",
      handler: auth.protect(async () => json(await readFilterKeywords())),
    },
    {
      method: "POST",
      path: "/api/filter/keywords",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{ keyword?: string; ignore?: boolean }>(req);
        const keyword = String(body.keyword ?? "").trim().toLowerCase();
        if (!keyword) throw new HttpError(400, "关键词不能为空");
        await contentFilter.addKeyword(keyword);
        if (body.ignore) await contentFilter.ignoreKeywords([keyword]);
        else await contentFilter.unignoreKeyword(keyword);
        await writeAudit(adminUserId, "create", "filter_keyword", keyword, { ignore: Boolean(body.ignore) });
        return json(await readFilterKeywords());
      }),
    },
    {
      method: "DELETE",
      path: "/api/filter/keywords/:keyword",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const keyword = params.keyword!.trim().toLowerCase();
        const removed = await contentFilter.removeKeyword(keyword);
        if (!removed) throw new HttpError(404, "关键词不存在");
        await writeAudit(adminUserId, "delete", "filter_keyword", keyword);
        return json(await readFilterKeywords());
      }),
    },

    // --- 经济调整与商店公告 ---
    {
      method: "POST",
      path: "/api/economy/adjust",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{ user_id?: string | number; amount?: number; reason?: string }>(req);
        const userId = String(body.user_id ?? "").trim();
        const amount = Number(body.amount);
        const reason = String(body.reason ?? "").trim();
        if (!userId) throw new HttpError(400, "用户 ID 不能为空");
        if (!Number.isInteger(amount) || amount === 0) throw new HttpError(400, "调整金额必须为非零整数");
        if (!reason) throw new HttpError(400, "调整原因不能为空");

        const result = await db.transaction(async (tx) => {
          await lockUser(tx, userId);
          const current = await readBalance(tx, userId);
          if (amount < 0 && current + amount < 0) {
            throw new HttpError(400, `用户余额不足，当前余额 ${current}`);
          }
          return postBalance(tx, userId, amount, `[管理员调整] ${reason}`, now());
        });
        await writeAudit(adminUserId, "adjust_coins", "balances", userId, {
          amount,
          reason,
          new_balance: result.balance,
        });
        return json({ success: true, new_balance: result.balance });
      }),
    },
    {
      method: "GET",
      path: "/api/shop/announcement",
      handler: auth.protect(async () => {
        const content = (await settings.getGlobal("shop_announcement")) ?? "";
        return json({ content });
      }),
    },
    {
      method: "PUT",
      path: "/api/shop/announcement",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{ content?: string }>(req);
        if (typeof body.content !== "string") throw new HttpError(400, "content 必须是字符串");
        await settings.setGlobal("shop_announcement", body.content);
        await writeAudit(adminUserId, "update", "shop_announcement", "global", {
          length: body.content.length,
        });
        return json({ success: true });
      }),
    },

    // --- 封禁与禁言 ---
    {
      method: "GET",
      path: "/api/moderation/blacklist",
      handler: auth.protect(async () => {
        const rows = await db
          .select()
          .from(blacklists)
          .where(gt(blacklists.expiresAt, now()))
          .orderBy(desc(blacklists.createdAt));
        return json(
          rows.map((r) => ({
            id: r.id,
            user_id: r.userId,
            guild_id: r.guildId,
            scope: r.guildId === null ? "global" : "guild",
            expires_at: r.expiresAt.toISOString(),
            created_at: r.createdAt.toISOString(),
          })),
        );
      }),
    },
    {
      method: "POST",
      path: "/api/moderation/blacklist",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{
          user_id?: string | number;
          scope?: string;
          guild_id?: string | number | null;
          duration_minutes?: number | null;
        }>(req);
        const userId = String(body.user_id ?? "").trim();
        const scope = body.scope === "guild" ? "guild" : body.scope === "global" ? "global" : "";
        if (!userId) throw new HttpError(400, "用户 ID 不能为空");
        if (!scope) throw new HttpError(400, "scope 必须是 global 或 guild");
        const guildId = scope === "guild" ? String(body.guild_id ?? primaryGuildId ?? "").trim() : null;
        if (scope === "guild" && !guildId) throw new HttpError(400, "服务器封禁必须指定 guild_id");

        const minutes = body.duration_minutes ? Number(body.duration_minutes) : 365 * 24 * 60;
        if (!Number.isFinite(minutes) || minutes <= 0) throw new HttpError(400, "封禁时长必须为正数");
        const expiresAt = new Date(now().getTime() + minutes * 60_000);

        await db.transaction(async (tx) => {
          const cond =
            guildId === null
              ? and(eq(blacklists.userId, userId), isNull(blacklists.guildId))
              : and(eq(blacklists.userId, userId), eq(blacklists.guildId, guildId));
          await tx.delete(blacklists).where(cond);
          await tx.insert(blacklists).values({ userId, guildId, expiresAt });
        });
        await writeAudit(adminUserId, "ban", "blacklist", userId, {
          scope,
          guild_id: guildId,
          expires_at: expiresAt.toISOString(),
        });
        return json({ success: true, expires_at: expiresAt.toISOString() });
      }),
    },
    {
      method: "DELETE",
      path: "/api/moderation/blacklist/:id",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const id = Number(params.id);
        if (!Number.isInteger(id)) throw new HttpError(404, "封禁记录不存在");
        const [deleted] = await db
          .delete(blacklists)
          .where(eq(blacklists.id, id))
          .returning();
        if (!deleted) throw new HttpError(404, "封禁记录不存在");
        await writeAudit(adminUserId, "unban", "blacklist", deleted.userId, {
          guild_id: deleted.guildId,
        });
        return json({ success: true });
      }),
    },
    {
      method: "GET",
      path: "/api/moderation/muted",
      handler: auth.protect(async () => {
        const rows = await db
          .select()
          .from(mutedChannels)
          .where(gt(mutedChannels.mutedUntil, now()))
          .orderBy(desc(mutedChannels.mutedAt));
        return json(
          rows.map((r) => ({
            channel_id: r.channelId,
            muted_at: r.mutedAt.toISOString(),
            muted_until: r.mutedUntil?.toISOString() ?? null,
          })),
        );
      }),
    },
    {
      method: "POST",
      path: "/api/moderation/muted",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{ channel_id?: string | number; duration_minutes?: number }>(req);
        const channelId = String(body.channel_id ?? "").trim();
        const minutes = Number(body.duration_minutes ?? 60);
        if (!channelId) throw new HttpError(400, "频道 ID 不能为空");
        if (!Number.isFinite(minutes) || minutes <= 0) throw new HttpError(400, "禁言时长必须为正数");
        const currentTime = now();
        const mutedUntil = new Date(currentTime.getTime() + minutes * 60_000);
        await db
          .insert(mutedChannels)
          .values({ channelId, mutedAt: currentTime, mutedUntil })
          .onConflictDoUpdate({
            target: mutedChannels.channelId,
            set: { mutedAt: currentTime, mutedUntil },
          });
        await writeAudit(adminUserId, "mute", "muted_channel", channelId, {
          duration_minutes: minutes,
          muted_until: mutedUntil.toISOString(),
        });
        return json({ success: true, muted_until: mutedUntil.toISOString() });
      }),
    },
    {
      method: "DELETE",
      path: "/api/moderation/muted/:channelId",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const [deleted] = await db
          .delete(mutedChannels)
          .where(eq(mutedChannels.channelId, params.channelId!))
          .returning();
        if (!deleted) throw new HttpError(404, "该频道不在禁言列表中");
        await writeAudit(adminUserId, "unmute", "muted_channel", params.channelId!);
        return json({ success: true });
      }),
    },

    // --- 帖子 / 频道专属指令（scope_instructions）---
    {
      method: "GET",
      path: "/api/instructions",
      handler: auth.protect(async () => {
        const rows = await db
          .select()
          .from(scopeInstructions)
          .orderBy(desc(scopeInstructions.updatedAt));
        return json(
          rows.map((r) => ({
            id: r.id,
            scope_type: r.scopeType,
            scope_id: r.scopeId,
            content: r.content,
            enabled: r.enabled,
            updated_by: r.updatedBy,
            updated_at: r.updatedAt.toISOString(),
          })),
        );
      }),
    },
    {
      method: "POST",
      path: "/api/instructions",
      handler: auth.protect(async (req, _params, adminUserId) => {
        const body = await readJson<{
          scope_type?: string;
          scope_id?: string;
          content?: string;
          enabled?: boolean;
        }>(req);
        const scopeType = String(body.scope_type ?? "").trim();
        const scopeId = String(body.scope_id ?? "").trim();
        const content = String(body.content ?? "").trim();
        if (!VALID_SCOPES[scopeType]) {
          throw new HttpError(400, "scope_type 必须是 global / guild / channel / thread");
        }
        if (!scopeId) throw new HttpError(400, "scope_id 不能为空");
        if (!content) throw new HttpError(400, "指令内容不能为空");
        const enabled = body.enabled ?? true;
        const [inserted] = await db
          .insert(scopeInstructions)
          .values({ scopeType, scopeId, content, enabled, updatedBy: adminUserId, updatedAt: now() })
          .returning();
        await writeAudit(adminUserId, "create", "scope_instruction", String(inserted!.id), {
          scope_type: scopeType,
          scope_id: scopeId,
        });
        return json(
          {
            id: inserted!.id,
            scope_type: inserted!.scopeType,
            scope_id: inserted!.scopeId,
            content: inserted!.content,
            enabled: inserted!.enabled,
            updated_by: inserted!.updatedBy,
            updated_at: inserted!.updatedAt.toISOString(),
          },
          201,
        );
      }),
    },
    {
      method: "PUT",
      path: "/api/instructions/:id",
      handler: auth.protect(async (req, params, adminUserId) => {
        const id = Number(params.id);
        if (!Number.isInteger(id)) throw new HttpError(404, "指令不存在");
        const body = await readJson<{
          scope_type?: string;
          scope_id?: string;
          content?: string;
          enabled?: boolean;
        }>(req);
        const patch: Partial<typeof scopeInstructions.$inferInsert> = {
          updatedBy: adminUserId,
          updatedAt: now(),
        };
        if (body.scope_type !== undefined) {
          if (!VALID_SCOPES[body.scope_type]) {
            throw new HttpError(400, "scope_type 无效");
          }
          patch.scopeType = body.scope_type;
        }
        if (body.scope_id !== undefined) {
          const v = body.scope_id.trim();
          if (!v) throw new HttpError(400, "scope_id 不能为空");
          patch.scopeId = v;
        }
        if (body.content !== undefined) {
          const v = body.content.trim();
          if (!v) throw new HttpError(400, "指令内容不能为空");
          patch.content = v;
        }
        if (typeof body.enabled === "boolean") patch.enabled = body.enabled;

        const [updated] = await db
          .update(scopeInstructions)
          .set(patch)
          .where(eq(scopeInstructions.id, id))
          .returning();
        if (!updated) throw new HttpError(404, "指令不存在");
        await writeAudit(adminUserId, "update", "scope_instruction", String(id), patch);
        return json({
          id: updated.id,
          scope_type: updated.scopeType,
          scope_id: updated.scopeId,
          content: updated.content,
          enabled: updated.enabled,
          updated_by: updated.updatedBy,
          updated_at: updated.updatedAt.toISOString(),
        });
      }),
    },
    {
      method: "DELETE",
      path: "/api/instructions/:id",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const id = Number(params.id);
        if (!Number.isInteger(id)) throw new HttpError(404, "指令不存在");
        const [deleted] = await db
          .delete(scopeInstructions)
          .where(eq(scopeInstructions.id, id))
          .returning();
        if (!deleted) throw new HttpError(404, "指令不存在");
        await writeAudit(adminUserId, "delete", "scope_instruction", String(id));
        return json({ success: true });
      }),
    },

    // --- 节日管理（基于 packages/festival + chat.festival_state）---
    {
      method: "GET",
      path: "/api/festivals",
      handler: auth.protect(async () => {
        const currentTime = now();
        const [stateRows, status, contribStats] = await Promise.all([
          db.select().from(festivalState),
          festivals.status(currentTime),
          db
            .select({
              festivalId: festivalContributions.festivalId,
              participants: sql<number>`count(distinct ${festivalContributions.userId})::int`,
              totalPoints: sql<number>`coalesce(sum(${festivalContributions.points}), 0)::int`,
              entries: sql<number>`count(*)::int`,
            })
            .from(festivalContributions)
            .groupBy(festivalContributions.festivalId),
        ]);
        const stateMap = new Map(stateRows.map((row) => [row.festivalId, row]));
        const statsMap = new Map(contribStats.map((row) => [row.festivalId, row]));

        const items = await Promise.all(
          FESTIVALS.map(async (def) => {
            const st = stateMap.get(def.id);
            const stat = statsMap.get(def.id);
            const leaderboard = def.factions?.length ? await festivals.leaderboard(def.id) : [];
            return {
              id: def.id,
              name: def.name,
              description: def.description,
              start: def.start,
              end: def.end,
              is_current: status.festival?.id === def.id,
              phases: (def.phases ?? []).map((p) => ({
                id: p.id,
                name: p.name,
                start: p.start,
                end: p.end,
              })),
              factions: (def.factions ?? []).map((fa) => ({
                id: fa.id,
                name: fa.name,
                icon: fa.icon ?? null,
              })),
              state: {
                enabled: st?.enabled ?? null,
                forced_phase_id: st?.forcedPhaseId ?? null,
                forced_faction_id: st?.forcedFactionId ?? null,
                winner_faction_id: st?.winnerFactionId ?? null,
                settled_at: st?.settledAt?.toISOString() ?? null,
              },
              stats: {
                participants: Number(stat?.participants ?? 0),
                total_points: Number(stat?.totalPoints ?? 0),
                entries: Number(stat?.entries ?? 0),
              },
              leaderboard,
            };
          }),
        );
        return json({ items });
      }),
    },
    {
      method: "PATCH",
      path: "/api/festivals/:id/state",
      handler: auth.protect(async (req, params, adminUserId) => {
        const id = params.id!;
        const body = await readJson<{
          enabled?: boolean | null;
          forced_phase_id?: string | null;
          forced_faction_id?: string | null;
        }>(req);
        try {
          if ("enabled" in body) {
            await festivals.setEnabled(id, body.enabled ?? null);
          }
          if ("forced_phase_id" in body) {
            await festivals.forcePhase(id, body.forced_phase_id || null);
          }
          if ("forced_faction_id" in body) {
            await festivals.forceFaction(id, body.forced_faction_id || null);
          }
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
        await writeAudit(adminUserId, "update", "festival_state", id, body);
        return json({ success: true });
      }),
    },
    {
      method: "POST",
      path: "/api/festivals/:id/settle",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const id = params.id!;
        const def = FESTIVALS.find((item) => item.id === id);
        if (!def) throw new HttpError(404, `没有这个节日: ${id}`);
        if (!def.factions?.length) throw new HttpError(400, "该节日没有阵营，无法结算");
        const existing = await db
          .select()
          .from(festivalState)
          .where(eq(festivalState.festivalId, id))
          .limit(1);
        if (existing[0]?.settledAt) throw new HttpError(409, "该节日已经结算");
        const board = await festivals.leaderboard(id);
        const top = board[0];
        if (!top || top.points <= 0) throw new HttpError(400, "排行榜为空，无法结算");
        const settledAt = now();
        await db
          .insert(festivalState)
          .values({ festivalId: id, winnerFactionId: top.factionId, settledAt, updatedAt: settledAt })
          .onConflictDoUpdate({
            target: festivalState.festivalId,
            set: { winnerFactionId: top.factionId, settledAt, updatedAt: settledAt },
          });
        await writeAudit(adminUserId, "settle", "festival_state", id, {
          winner_faction_id: top.factionId,
          points: top.points,
        });
        return json({
          success: true,
          winner_faction_id: top.factionId,
          winner_name: top.name,
          points: top.points,
          settled_at: settledAt.toISOString(),
        });
      }),
    },

    // --- 人设文案覆盖 ---
    {
      method: "GET",
      path: "/api/persona",
      handler: auth.protect(async () => {
        const overrides = new Map(
          (await settings.listOverrides()).map((row) => [row.key, row.value]),
        );
        return json({
          items: personaEntries.map((entry) => {
            const hasOverride = overrides.has(entry.key);
            return {
              key: entry.key,
              group: entry.group,
              label: entry.label,
              kind: entry.kind,
              default: entry.defaultValue,
              value: hasOverride ? overrides.get(entry.key) : entry.defaultValue,
              overridden: hasOverride,
            };
          }),
        });
      }),
    },
    {
      method: "PUT",
      path: "/api/persona/:key",
      handler: auth.protect(async (req, params, adminUserId) => {
        const key = params.key!;
        const entry = personaMap.get(key);
        if (!entry) throw new HttpError(404, `未注册的人设键: ${key}`);
        const body = await readJson<{ value?: unknown }>(req);
        if (entry.kind === "text" && typeof body.value !== "string") {
          throw new HttpError(400, "该人设键的值必须是字符串");
        }
        if (entry.kind === "json" && (typeof body.value !== "object" || body.value === null)) {
          throw new HttpError(400, "该人设键的值必须是 JSON 对象");
        }
        await settings.setOverride(key, body.value);
        await writeAudit(adminUserId, "update", "persona", key);
        return json({ success: true, key, value: body.value });
      }),
    },
    {
      method: "DELETE",
      path: "/api/persona/:key",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const key = params.key!;
        if (!personaMap.has(key)) throw new HttpError(404, `未注册的人设键: ${key}`);
        const deleted = await settings.deleteOverride(key);
        if (!deleted) throw new HttpError(404, "该人设键当前没有自定义覆盖");
        await writeAudit(adminUserId, "delete", "persona", key);
        return json({ success: true });
      }),
    },

    // --- 数值调参（config_overrides）---
    {
      method: "GET",
      path: "/api/config/overrides",
      handler: auth.protect(async () => {
        const overrides = new Map(
          (await settings.listOverrides()).map((row) => [row.key, row]),
        );
        const items = CONFIG_REGISTRY.map((entry) => {
          const row = overrides.get(entry.key);
          return {
            key: entry.key,
            group: entry.group,
            label: entry.label,
            description: entry.description,
            default: entry.defaultValue,
            value: row ? row.value : null,
            effective: row ? row.value : entry.defaultValue,
            overridden: Boolean(row),
          };
        });
        return json({ items });
      }),
    },
    {
      method: "PUT",
      path: "/api/config/overrides/:key",
      handler: auth.protect(async (req, params, adminUserId) => {
        const key = params.key!;
        if (!configMap.has(key)) throw new HttpError(404, `未注册的配置键: ${key}`);
        const body = await readJson<{ value?: unknown }>(req);
        if (body.value === undefined) throw new HttpError(400, "缺少 value");
        await settings.setOverride(key, body.value);
        await writeAudit(adminUserId, "update", "config_override", key, { value: body.value });
        return json({ success: true, key, value: body.value });
      }),
    },
    {
      method: "DELETE",
      path: "/api/config/overrides/:key",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const key = params.key!;
        if (!configMap.has(key)) throw new HttpError(404, `未注册的配置键: ${key}`);
        const deleted = await settings.deleteOverride(key);
        if (!deleted) throw new HttpError(404, "该配置键没有覆盖值");
        await writeAudit(adminUserId, "delete", "config_override", key);
        return json({ success: true });
      }),
    },

    // --- 通用数据管理 CRUD ---
    ...createDataRoutes(db, auth, writeAudit),
  ];

  return {
    name: "admin",
    port: 8004,
    routes,
    extraRoutes: createLegalRoutes(deps.legalDir),
    staticDir: deps.staticDir ?? join(import.meta.dir, "../../../admin-ui"),
  };
}
