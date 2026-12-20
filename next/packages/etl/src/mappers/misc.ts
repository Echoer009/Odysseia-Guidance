import type {
  auditLog,
  contentFilterKeywords,
} from "@bg/db";
import type { Row } from "../types.ts";
import { asBool, asNumber, asString, parseTimestamp, requireString } from "./values.ts";

export function mapAuditLog(row: Row): typeof auditLog.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    action: requireString(row["action"], "action"),
    targetType: requireString(row["target_type"], "target_type"),
    targetId: asString(row["target_id"]) ?? "",
    detail: row["detail"] ?? null,
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}

export function mapFilterKeyword(
  row: Row,
): typeof contentFilterKeywords.$inferInsert {
  return {
    id: asNumber(row["id"]),
    keyword: requireString(row["keyword"], "keyword"),
    ignored: asBool(row["is_ignored"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
  };
}
