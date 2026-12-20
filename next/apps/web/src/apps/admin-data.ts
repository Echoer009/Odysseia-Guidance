import { and, asc, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import {
  affection,
  auditLog,
  balances,
  conversationBlocks,
  documents,
  loans,
  memoryNotes,
  personaPreferences,
  shopItems,
  transactions,
  warnings,
  workEvents,
  type Db,
} from "@bg/db";
import { HttpError, json, readJson, type Route } from "../http.ts";
import type { AdminAuth } from "./admin-auth.ts";

export type FieldType = "string" | "text" | "int" | "float" | "bool" | "datetime" | "json";

export interface FieldSpec {
  name: string;
  label: string;
  type: FieldType;
  editable?: boolean;
  column: PgColumn;
}

export interface ResourceSpec {
  name: string;
  label: string;
  table: PgTable;
  pk: string;
  pkType: "int" | "string";
  fields: FieldSpec[];
  searchable: string[];
  exactSearch: string[];
  sortable: string[];
  defaultSort: string;
  defaultOrder: "asc" | "desc";
  readOnly?: boolean;
  fixedWhere?: SQL;
  fixedInsert?: Record<string, unknown>;
  softDelete?: { field: string; column: PgColumn; value: boolean };
}

function f(name: string, label: string, type: FieldType, column: PgColumn, editable = false): FieldSpec {
  return { name, label, type, editable, column };
}

export const DATA_RESOURCES: readonly ResourceSpec[] = [
  {
    name: "member_profiles",
    label: "成员名片",
    table: documents,
    pk: "id",
    pkType: "int",
    fixedWhere: eq(documents.kind, "member"),
    fixedInsert: { kind: "member" },
    fields: [
      f("id", "ID", "int", documents.id),
      f("externalId", "外部 ID", "string", documents.externalId, true),
      f("authorId", "Discord ID", "string", documents.authorId, true),
      f("title", "头衔", "string", documents.title, true),
      f("content", "名片全文", "text", documents.content, true),
      f("metadata", "元数据", "json", documents.metadata, true),
      f("createdAt", "创建时间", "datetime", documents.createdAt),
      f("updatedAt", "更新时间", "datetime", documents.updatedAt),
    ],
    searchable: ["externalId", "authorId", "title", "content"],
    exactSearch: ["id", "authorId"],
    sortable: ["id", "externalId", "createdAt", "updatedAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "knowledge_documents",
    label: "通用知识库",
    table: documents,
    pk: "id",
    pkType: "int",
    fixedWhere: eq(documents.kind, "general"),
    fixedInsert: { kind: "general" },
    fields: [
      f("id", "ID", "int", documents.id),
      f("externalId", "外部 ID", "string", documents.externalId, true),
      f("title", "标题", "string", documents.title, true),
      f("content", "全文", "text", documents.content, true),
      f("metadata", "元数据", "json", documents.metadata, true),
      f("createdAt", "创建时间", "datetime", documents.createdAt),
      f("updatedAt", "更新时间", "datetime", documents.updatedAt),
    ],
    searchable: ["externalId", "title", "content"],
    exactSearch: ["id"],
    sortable: ["id", "title", "createdAt", "updatedAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "tutorials",
    label: "帖子教程库",
    table: documents,
    pk: "id",
    pkType: "int",
    fixedWhere: eq(documents.kind, "tutorial"),
    fixedInsert: { kind: "tutorial" },
    fields: [
      f("id", "ID", "int", documents.id),
      f("externalId", "外部 ID", "string", documents.externalId, true),
      f("threadId", "帖子 ID", "string", documents.threadId, true),
      f("authorId", "作者 ID", "string", documents.authorId, true),
      f("title", "标题", "string", documents.title, true),
      f("content", "全文", "text", documents.content, true),
      f("createdAt", "创建时间", "datetime", documents.createdAt),
      f("updatedAt", "更新时间", "datetime", documents.updatedAt),
    ],
    searchable: ["title", "content", "threadId"],
    exactSearch: ["id", "threadId", "authorId"],
    sortable: ["id", "title", "createdAt", "updatedAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "forum_threads",
    label: "论坛帖子",
    table: documents,
    pk: "id",
    pkType: "int",
    fixedWhere: eq(documents.kind, "forum_thread"),
    fixedInsert: { kind: "forum_thread" },
    fields: [
      f("id", "ID", "int", documents.id),
      f("threadId", "帖子 ID", "string", documents.threadId),
      f("title", "标题", "string", documents.title, true),
      f("content", "内容", "text", documents.content, true),
      f("authorId", "作者 ID", "string", documents.authorId),
      f("channelId", "频道 ID", "string", documents.channelId),
      f("guildId", "服务器 ID", "string", documents.guildId),
      f("metadata", "元数据", "json", documents.metadata, true),
      f("createdAt", "入库时间", "datetime", documents.createdAt),
      f("updatedAt", "更新时间", "datetime", documents.updatedAt),
    ],
    searchable: ["title", "content", "threadId", "authorId"],
    exactSearch: ["id", "threadId", "authorId", "channelId"],
    sortable: ["id", "title", "createdAt", "updatedAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "memory_notes",
    label: "记忆笔记",
    table: memoryNotes,
    pk: "id",
    pkType: "int",
    fields: [
      f("id", "ID", "int", memoryNotes.id),
      f("userId", "用户 ID", "string", memoryNotes.userId, true),
      f("category", "类别", "string", memoryNotes.category, true),
      f("content", "内容", "text", memoryNotes.content, true),
      f("createdAt", "创建时间", "datetime", memoryNotes.createdAt),
      f("updatedAt", "更新时间", "datetime", memoryNotes.updatedAt),
    ],
    searchable: ["userId", "category", "content"],
    exactSearch: ["id", "userId"],
    sortable: ["id", "userId", "category", "createdAt", "updatedAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "conversation_blocks",
    label: "对话记忆块",
    table: conversationBlocks,
    pk: "id",
    pkType: "int",
    fields: [
      f("id", "ID", "int", conversationBlocks.id),
      f("discordId", "用户 ID", "string", conversationBlocks.discordId, true),
      f("conversationText", "对话内容", "text", conversationBlocks.conversationText, true),
      f("messageCount", "消息数", "int", conversationBlocks.messageCount, true),
      f("startTime", "开始时间", "datetime", conversationBlocks.startTime),
      f("endTime", "结束时间", "datetime", conversationBlocks.endTime),
      f("createdAt", "创建时间", "datetime", conversationBlocks.createdAt),
    ],
    searchable: ["discordId", "conversationText"],
    exactSearch: ["id", "discordId"],
    sortable: ["id", "discordId", "startTime", "endTime", "createdAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "balances",
    label: "用户余额",
    table: balances,
    pk: "userId",
    pkType: "string",
    fields: [
      f("userId", "用户 ID", "string", balances.userId, true),
      f("balance", "余额", "int", balances.balance, true),
      f("lastDailyMessageDate", "每日奖励日期", "string", balances.lastDailyMessageDate, true),
      f("lastRedEnvelopeDate", "红包日期", "string", balances.lastRedEnvelopeDate, true),
      f("coffeeEffectExpiresAt", "咖啡到期", "datetime", balances.coffeeEffectExpiresAt),
      f("createdAt", "创建时间", "datetime", balances.createdAt),
      f("updatedAt", "更新时间", "datetime", balances.updatedAt),
    ],
    searchable: ["userId"],
    exactSearch: ["userId"],
    sortable: ["userId", "balance", "updatedAt"],
    defaultSort: "balance",
    defaultOrder: "desc",
  },
  {
    name: "transactions",
    label: "金币流水",
    table: transactions,
    pk: "id",
    pkType: "int",
    readOnly: true,
    fields: [
      f("id", "ID", "int", transactions.id),
      f("userId", "用户 ID", "string", transactions.userId),
      f("amount", "金额", "int", transactions.amount),
      f("reason", "原因", "string", transactions.reason),
      f("timestamp", "时间", "datetime", transactions.timestamp),
    ],
    searchable: ["userId", "reason"],
    exactSearch: ["id", "userId"],
    sortable: ["id", "userId", "amount", "timestamp"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "loans",
    label: "金币贷款",
    table: loans,
    pk: "id",
    pkType: "int",
    fields: [
      f("id", "ID", "int", loans.id),
      f("userId", "用户 ID", "string", loans.userId, true),
      f("amount", "金额", "int", loans.amount, true),
      f("status", "状态", "string", loans.status, true),
      f("createdAt", "借款时间", "datetime", loans.createdAt),
      f("paidAt", "还款时间", "datetime", loans.paidAt, true),
    ],
    searchable: ["userId", "status"],
    exactSearch: ["id", "userId"],
    sortable: ["id", "userId", "amount", "status", "createdAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "affection",
    label: "用户好感度",
    table: affection,
    pk: "userId",
    pkType: "string",
    fields: [
      f("userId", "用户 ID", "string", affection.userId, true),
      f("points", "好感度", "int", affection.points, true),
      f("dailyGain", "今日增量", "int", affection.dailyGain, true),
      f("lastUpdateDate", "上次更新", "string", affection.lastUpdateDate),
      f("lastInteractionDate", "上次互动", "string", affection.lastInteractionDate),
      f("updatedAt", "更新时间", "datetime", affection.updatedAt),
    ],
    searchable: ["userId"],
    exactSearch: ["userId"],
    sortable: ["userId", "points", "updatedAt"],
    defaultSort: "points",
    defaultOrder: "desc",
  },
  {
    name: "warnings",
    label: "用户警告",
    table: warnings,
    pk: "id",
    pkType: "int",
    readOnly: true,
    fields: [
      f("id", "ID", "int", warnings.id),
      f("userId", "用户 ID", "string", warnings.userId),
      f("guildId", "服务器 ID", "string", warnings.guildId),
      f("count", "警告次数", "int", warnings.count),
      f("updatedAt", "更新时间", "datetime", warnings.updatedAt),
    ],
    searchable: ["userId", "guildId"],
    exactSearch: ["id", "userId", "guildId"],
    sortable: ["id", "userId", "count", "updatedAt"],
    defaultSort: "id",
    defaultOrder: "desc",
  },
  {
    name: "shop_items",
    label: "商店商品",
    table: shopItems,
    pk: "id",
    pkType: "int",
    softDelete: { field: "available", column: shopItems.available, value: false },
    fields: [
      f("id", "ID", "int", shopItems.id),
      f("name", "名称", "string", shopItems.name, true),
      f("description", "描述", "text", shopItems.description, true),
      f("price", "价格", "int", shopItems.price, true),
      f("category", "类别", "string", shopItems.category, true),
      f("target", "目标", "string", shopItems.target, true),
      f("effectId", "效果 ID", "string", shopItems.effectId, true),
      f("cgUrl", "CG 链接", "json", shopItems.cgUrl, true),
      f("available", "上架", "bool", shopItems.available, true),
      f("createdAt", "创建时间", "datetime", shopItems.createdAt),
      f("updatedAt", "更新时间", "datetime", shopItems.updatedAt),
    ],
    searchable: ["name", "category", "description"],
    exactSearch: ["id"],
    sortable: ["id", "name", "price", "category", "available"],
    defaultSort: "id",
    defaultOrder: "asc",
  },
  {
    name: "work_events",
    label: "打工事件",
    table: workEvents,
    pk: "id",
    pkType: "int",
    softDelete: { field: "enabled", column: workEvents.enabled, value: false },
    fields: [
      f("id", "ID", "int", workEvents.id),
      f("eventType", "类型", "string", workEvents.eventType, true),
      f("name", "名称", "string", workEvents.name, true),
      f("description", "描述", "text", workEvents.description, true),
      f("rewardRangeMin", "最低奖励", "int", workEvents.rewardRangeMin, true),
      f("rewardRangeMax", "最高奖励", "int", workEvents.rewardRangeMax, true),
      f("goodEventDescription", "好事件描述", "text", workEvents.goodEventDescription, true),
      f("goodEventModifier", "好事件修正", "float", workEvents.goodEventModifier, true),
      f("badEventDescription", "坏事件描述", "text", workEvents.badEventDescription, true),
      f("badEventModifier", "坏事件修正", "float", workEvents.badEventModifier, true),
      f("enabled", "启用", "bool", workEvents.enabled, true),
      f("createdBy", "投稿者 ID", "string", workEvents.createdBy),
      f("createdAt", "创建时间", "datetime", workEvents.createdAt),
    ],
    searchable: ["name", "description", "eventType"],
    exactSearch: ["id", "createdBy"],
    sortable: ["id", "eventType", "name", "rewardRangeMin", "rewardRangeMax", "enabled"],
    defaultSort: "id",
    defaultOrder: "asc",
  },
  {
    name: "persona_preferences",
    label: "人设偏好",
    table: personaPreferences,
    pk: "userId",
    pkType: "string",
    fields: [
      f("userId", "用户 ID", "string", personaPreferences.userId, true),
      f("style", "人设风格", "string", personaPreferences.style, true),
      f("createdAt", "创建时间", "datetime", personaPreferences.createdAt),
      f("updatedAt", "更新时间", "datetime", personaPreferences.updatedAt),
    ],
    searchable: ["userId", "style"],
    exactSearch: ["userId"],
    sortable: ["userId", "style", "updatedAt"],
    defaultSort: "updatedAt",
    defaultOrder: "desc",
  },
];

const RESOURCE_MAP = new Map(DATA_RESOURCES.map((r) => [r.name, r]));

function getSpec(name: string): ResourceSpec {
  const spec = RESOURCE_MAP.get(name);
  if (!spec) throw new HttpError(404, `未知的数据资源: ${name}`);
  return spec;
}

function fieldMapOf(spec: ResourceSpec): Map<string, FieldSpec> {
  return new Map(spec.fields.map((item) => [item.name, item]));
}

function coerceValue(spec: FieldSpec, value: unknown): unknown {
  if (value === null || value === "") {
    if (spec.type === "string" || spec.type === "text") return value === null ? null : "";
    return null;
  }
  switch (spec.type) {
    case "int": {
      const n = Number(value);
      if (!Number.isInteger(n)) throw new HttpError(400, `字段 ${spec.name} 需要整数`);
      return n;
    }
    case "float": {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new HttpError(400, `字段 ${spec.name} 需要数字`);
      return n;
    }
    case "bool":
      if (typeof value === "boolean") return value;
      if (value === "true" || value === 1) return true;
      if (value === "false" || value === 0) return false;
      throw new HttpError(400, `字段 ${spec.name} 需要布尔值`);
    case "datetime": {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) throw new HttpError(400, `字段 ${spec.name} 时间格式无效`);
      return d;
    }
    case "json":
      if (typeof value === "string") {
        try {
          return JSON.parse(value);
        } catch {
          throw new HttpError(400, `字段 ${spec.name} JSON 格式无效`);
        }
      }
      return value;
    default:
      return String(value);
  }
}

function serializeRow(spec: ResourceSpec, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of spec.fields) {
    const val = row[field.name];
    if (val instanceof Date) out[field.name] = val.toISOString();
    else out[field.name] = val ?? null;
  }
  return out;
}

function parsePk(spec: ResourceSpec, raw: string): number | string {
  if (spec.pkType === "int") {
    const n = Number(raw);
    if (!Number.isInteger(n)) throw new HttpError(404, "记录不存在");
    return n;
  }
  if (!raw) throw new HttpError(404, "记录不存在");
  return raw;
}

function validatePatchBody(
  spec: ResourceSpec,
  body: Record<string, unknown>,
  isCreate: boolean,
): Record<string, unknown> {
  if (spec.readOnly) throw new HttpError(400, "该资源只读");
  const fields = fieldMapOf(spec);
  const values: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(body)) {
    const field = fields.get(key);
    if (!field) throw new HttpError(400, `未知字段: ${key}`);
    if (!field.editable) throw new HttpError(400, `字段不可编辑: ${key}`);
    if (!isCreate && key === spec.pk) continue;
    values[key] = coerceValue(field, val);
  }
  return values;
}

function buildSearchWhere(spec: ResourceSpec, q: string): SQL | undefined {
  const trimmed = q.trim();
  if (!trimmed) return spec.fixedWhere;
  const fields = fieldMapOf(spec);
  const parts: SQL[] = [];
  for (const name of spec.searchable) {
    const col = fields.get(name)?.column;
    if (col) parts.push(ilike(col, `%${trimmed}%`));
  }
  if (/^\d+$/.test(trimmed)) {
    for (const name of spec.exactSearch) {
      const field = fields.get(name);
      if (!field) continue;
      parts.push(eq(field.column, field.type === "int" ? Number(trimmed) : trimmed));
    }
  }
  const searchCond = parts.length > 0 ? or(...parts) : undefined;
  if (spec.fixedWhere && searchCond) return and(spec.fixedWhere, searchCond);
  return spec.fixedWhere ?? searchCond;
}

export function createDataRoutes(db: Db, auth: AdminAuth, writeAudit: (userId: string, action: string, targetType: string, targetId: string, detail?: unknown) => Promise<void>): Route[] {
  return [
    {
      method: "GET",
      path: "/api/data",
      handler: auth.protect(() =>
        json({
          resources: DATA_RESOURCES.map((r) => ({
            name: r.name,
            label: r.label,
            pk: r.pk,
            readOnly: Boolean(r.readOnly),
          })),
        }),
      ),
    },
    {
      method: "GET",
      path: "/api/data/:resource",
      handler: auth.protect(async (req, params) => {
        const spec = getSpec(params.resource!);
        const url = new URL(req.url);
        const q = url.searchParams.get("q") ?? "";
        const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
        const pageSize = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get("page_size") ?? "20", 10) || 20));
        const sortParam = url.searchParams.get("sort") ?? "";
        const orderParam = url.searchParams.get("order") ?? "";
        const sortName = spec.sortable.includes(sortParam) ? sortParam : spec.defaultSort;
        const orderDir = orderParam === "asc" || orderParam === "desc" ? orderParam : spec.defaultOrder;

        const fields = fieldMapOf(spec);
        const sortCol = fields.get(sortName)!.column;
        const where = buildSearchWhere(spec, q);

        const selectCols: Record<string, PgColumn> = {};
        for (const field of spec.fields) selectCols[field.name] = field.column;

        const countQuery = db.select({ c: sql<number>`count(*)::int` }).from(spec.table);
        const countRows = where ? await countQuery.where(where) : await countQuery;
        const total = Number(countRows[0]?.c ?? 0);

        const dataQuery = db.select(selectCols).from(spec.table);
        const rows = await (where ? dataQuery.where(where) : dataQuery)
          .orderBy(orderDir === "desc" ? desc(sortCol) : asc(sortCol))
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        return json({
          items: rows.map((row) => serializeRow(spec, row as Record<string, unknown>)),
          total,
          page,
          page_size: pageSize,
          pk: spec.pk,
          readOnly: Boolean(spec.readOnly),
          fields: spec.fields.map((item) => ({
            name: item.name,
            label: item.label,
            type: item.type,
            editable: Boolean(item.editable),
          })),
        });
      }),
    },
    {
      method: "POST",
      path: "/api/data/:resource",
      handler: auth.protect(async (req, params, adminUserId) => {
        const spec = getSpec(params.resource!);
        const body = await readJson<Record<string, unknown>>(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new HttpError(400, "请求体必须是对象");
        }
        const values = { ...spec.fixedInsert, ...validatePatchBody(spec, body, true) };
        if (Object.keys(values).length === 0) throw new HttpError(400, "请求体不能为空");
        try {
          const [inserted] = await db.insert(spec.table).values(values as never).returning();
          const row = serializeRow(spec, inserted as Record<string, unknown>);
          await writeAudit(adminUserId, "create", spec.name, String(row[spec.pk] ?? ""), values);
          return json(row, 201);
        } catch (err) {
          throw new HttpError(400, `创建失败: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    },
    {
      method: "PUT",
      path: "/api/data/:resource/:id",
      handler: auth.protect(async (req, params, adminUserId) => {
        const spec = getSpec(params.resource!);
        const pkVal = parsePk(spec, params.id!);
        const body = await readJson<Record<string, unknown>>(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new HttpError(400, "请求体必须是对象");
        }
        const values = validatePatchBody(spec, body, false);
        if (Object.keys(values).length === 0) throw new HttpError(400, "没有可更新的字段");
        const fields = fieldMapOf(spec);
        if (fields.has("updatedAt")) values.updatedAt = new Date();

        const pkCol = fields.get(spec.pk)!.column;
        const where = spec.fixedWhere ? and(spec.fixedWhere, eq(pkCol, pkVal)) : eq(pkCol, pkVal);
        try {
          const [updated] = await db.update(spec.table).set(values as never).where(where).returning();
          if (!updated) throw new HttpError(404, "记录不存在");
          const row = serializeRow(spec, updated as Record<string, unknown>);
          await writeAudit(adminUserId, "update", spec.name, String(pkVal), values);
          return json(row);
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, `更新失败: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    },
    {
      method: "DELETE",
      path: "/api/data/:resource/:id",
      handler: auth.protect(async (_req, params, adminUserId) => {
        const spec = getSpec(params.resource!);
        if (spec.readOnly) throw new HttpError(400, "该资源只读");
        const pkVal = parsePk(spec, params.id!);
        const fields = fieldMapOf(spec);
        const pkCol = fields.get(spec.pk)!.column;
        const where = spec.fixedWhere ? and(spec.fixedWhere, eq(pkCol, pkVal)) : eq(pkCol, pkVal);

        if (spec.softDelete) {
          const patch: Record<string, unknown> = { [spec.softDelete.field]: spec.softDelete.value };
          if (fields.has("updatedAt")) patch.updatedAt = new Date();
          const [updated] = await db.update(spec.table).set(patch as never).where(where).returning();
          if (!updated) throw new HttpError(404, "记录不存在");
          await writeAudit(adminUserId, "delete", spec.name, String(pkVal), { mode: "soft" });
          return json({ success: true });
        }

        const [deleted] = await db.delete(spec.table).where(where).returning();
        if (!deleted) throw new HttpError(404, "记录不存在");
        await writeAudit(adminUserId, "delete", spec.name, String(pkVal), { mode: "hard" });
        return json({ success: true });
      }),
    },
  ];
}

export async function recordAudit(
  db: Db,
  userId: string,
  action: string,
  targetType: string,
  targetId: string,
  detail?: unknown,
): Promise<void> {
  await db.insert(auditLog).values({
    userId,
    action,
    targetType,
    targetId,
    detail: detail ?? null,
  });
}
