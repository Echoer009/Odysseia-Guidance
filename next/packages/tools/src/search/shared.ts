/** 论坛两路检索统一后的结果。 */
export interface SearchResult {
  source: "index" | "discord";
  threadId?: string;
  title: string;
  snippet: string;
  url: string;
  author: string;
  createdAt: Date;
  score: number;
}

export interface SearchOutcome {
  text: string;
  /** 给 details/日志的结构化结果，模型只看到 text */
  results: unknown[];
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 社区都以北京时间展示；不依赖运行时 TZ。 */
export function formatBeijing(date: Date): string {
  return new Date(date.getTime() + BEIJING_OFFSET_MS)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

export function formatDate(date: Date): string {
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** 索引块文本以「标题\n」开头；回给模型时去掉重复标题。 */
export function stripTitlePrefix(text: string, title: string | null): string {
  if (!title) return text;
  const prefix = `${title}\n`;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

export function clampLimit(limit: number | undefined, fallback = 5): number {
  const value = limit ?? fallback;
  return Math.min(Math.max(value, 1), 20);
}

export function toDate(value: unknown, fallback: Date): Date {
  if (typeof value === "string" || value instanceof Date) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return fallback;
}

export function readString(
  metadata: Record<string, unknown> | null,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
