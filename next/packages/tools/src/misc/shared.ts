import type { AgentToolResult } from "@earendil-works/pi-agent-core";

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DISCORD_EPOCH_MS = 1_420_070_400_000n;

/** 工具只依赖 Identity 的这几个展示字段，避免依赖 @bg/agent。 */
export interface ToolIdentity {
  botName: string;
  communityName: string;
  currencyName: string;
}

export const DEFAULT_TOOL_IDENTITY: ToolIdentity = {
  botName: "类脑娘",
  communityName: "类脑",
  currencyName: "类脑币",
};

export function resolveIdentity(identity?: Partial<ToolIdentity>): ToolIdentity {
  return { ...DEFAULT_TOOL_IDENTITY, ...identity };
}

export function beijingDate(now: Date): string {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatBeijingDateTime(date: Date): string {
  return new Date(date.getTime() + BEIJING_OFFSET_MS)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

/** 严格解析北京时间；返回 undefined 表示格式不对，由调用方决定报错。 */
export function parseBeijingDateTime(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(
    value.trim(),
  );
  if (!match) return undefined;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = hourText === undefined ? 0 : Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  const utc = Date.UTC(year, month - 1, day, hour, minute) - BEIJING_OFFSET_MS;
  const date = new Date(utc);
  // Date.UTC 会把 2025-02-31 自动进位，这里拒绝这种输入。
  const check = new Date(utc + BEIJING_OFFSET_MS);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  ) {
    return undefined;
  }
  return date;
}

export function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/** Discord 搜索接口只接受 snowflake；用时间戳换算得到边界。 */
export function dateToSnowflake(date: Date): string {
  const offset = BigInt(date.getTime()) - DISCORD_EPOCH_MS;
  return (offset > 0n ? offset << 22n : 0n).toString();
}

export function toolResult<TDetails>(
  text: string,
  details: TDetails,
): AgentToolResult<TDetails> {
  return { content: [{ type: "text", text }], details };
}
