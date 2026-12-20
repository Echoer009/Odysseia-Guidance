import type { Row } from "../types.ts";

export function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  throw new Error(`expected scalar string, got ${typeof value}`);
}

/** 只拒绝 NULL：旧库里空字符串是真实数据（只发图的帖子、空条目），要原样迁移。 */
export function requireString(value: unknown, field: string): string {
  const s = asString(value);
  if (s === null) throw new Error(`missing required field ${field}`);
  return s;
}

export function asNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return fallback;
}

export function asBool(value: unknown, fallback = false): boolean {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const s = value.toString().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

/** 旧库 timestamp 没有时区，按 UTC 解释；SQLite 常见 "YYYY-MM-DD HH:MM:SS"。 */
export function parseTimestamp(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value;
  if (typeof value === "number") {
    return new Date(value > 1_000_000_000_000 ? value : value * 1000);
  }
  let s = String(value).trim();
  if (s === "") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s = `${s}T00:00:00Z`;
  else {
    s = s.replace(" ", "T");
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) s = `${s}Z`;
  }
  const date = new Date(s);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`invalid timestamp: ${String(value)}`);
  }
  return date;
}

/** date 列：统一成 YYYY-MM-DD；旧库也有把日期存成 ISO 时间串的。 */
export function parseDateOnly(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value).trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return match ? match[1]! : null;
}

export function parseJson(value: unknown): unknown {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") return JSON.parse(value);
  return value;
}

/** 旧黑名单/牌局里混有非 JSON 的纯文本（如 "player_turn"），按字符串存。 */
export function parseJsonOrText(value: unknown): unknown {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function jsonObject(value: unknown): Record<string, unknown> {
  const parsed = parseJson(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

/** 旧表把数组包在 {"enabled_tools": [...]} 里，也见过直接存数组。 */
export function stringList(value: unknown, wrapper: string): string[] {
  const parsed = parseJson(value);
  if (Array.isArray(parsed)) return parsed.map(String);
  if (parsed && typeof parsed === "object") {
    const inner = (parsed as Record<string, unknown>)[wrapper];
    if (Array.isArray(inner)) return inner.map(String);
  }
  return [];
}

/** pg 返回 halfvec 为字符串；测试内存里可能是 number[]。 */
export function embeddingString(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value);
}

export function pick(row: Row, ...keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) return row[key];
  }
  return null;
}

export function byKey(rows: Row[], key: string): Map<string, Row> {
  const map = new Map<string, Row>();
  for (const row of rows) map.set(requireString(row[key], key), row);
  return map;
}

export function groupBy(rows: Row[], key: string): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const k = requireString(row[key], key);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}
