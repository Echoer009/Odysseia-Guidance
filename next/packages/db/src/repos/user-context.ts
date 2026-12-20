import { and, asc, desc, eq, gte } from "drizzle-orm";
import type {
  AffectionStatus,
  Snowflake,
  UserContext,
  UserContextRepo,
} from "@bg/core";
import type { Db } from "../client.ts";
import {
  affection,
  documents,
  memberTurns,
  memoryNotes,
  personaPreferences,
} from "../schema/index.ts";

/** 旧 affection_levels.yml 的阈值；level 用 1 起的序号。 */
const AFFECTION_LEVELS: { min: number; name: string }[] = [
  { min: -100, name: "厌恶" },
  { min: -79, name: "不满" },
  { min: -59, name: "不悦" },
  { min: -39, name: "冷淡" },
  { min: -19, name: "中立" },
  { min: 0, name: "陌生" },
  { min: 20, name: "认识" },
  { min: 40, name: "熟悉" },
  { min: 60, name: "友好" },
  { min: 80, name: "亲密" },
  { min: 100, name: "信赖" },
];

const CATEGORY_LABELS: Record<string, string> = {
  emotion: "情感",
  status: "状态",
  preference: "偏好",
  positive_event: "正面事件",
};

export function affectionStatus(points: number): AffectionStatus {
  let index = 0;
  for (let i = 0; i < AFFECTION_LEVELS.length; i += 1) {
    if (points >= AFFECTION_LEVELS[i]!.min) index = i;
  }
  const level = AFFECTION_LEVELS[index]!;
  return { points, level: index + 1, levelName: level.name };
}

interface MemberMetadata {
  profile?: Record<string, unknown>;
  personalSummary?: string;
}

function readMetadata(value: unknown): MemberMetadata {
  return value && typeof value === "object" ? (value as MemberMetadata) : {};
}

function toProfile(value: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!value) return undefined;
  const profile: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" && entry.length > 0) profile[key] = entry;
  }
  return Object.keys(profile).length > 0 ? profile : undefined;
}

export interface UserContextRepoOptions {
  /** 早于该时间的 member_turns 不喂给模型（避免调参/改提示词后被旧回复风格污染） */
  recentChatCutoffAt?: Date;
}

export function createUserContextRepo(
  db: Db,
  options: UserContextRepoOptions = {},
): UserContextRepo {
  return {
    async load(userId: Snowflake): Promise<UserContext> {
      const memberRows = await db
        .select({ metadata: documents.metadata })
        .from(documents)
        .where(and(eq(documents.kind, "member"), eq(documents.authorId, userId)))
        .limit(1);
      const member = memberRows[0];
      const metadata = readMetadata(member?.metadata);
      const profile = member
        ? (toProfile(metadata.profile) ?? { discord_id: userId })
        : undefined;

      const [affectionRow] = await db
        .select({
          points: affection.points,
          lastUpdateDate: affection.lastUpdateDate,
        })
        .from(affection)
        .where(eq(affection.userId, userId))
        .limit(1);

      const personaRows = await db
        .select({ style: personaPreferences.style })
        .from(personaPreferences)
        .where(eq(personaPreferences.userId, userId))
        .limit(1);
      const personaStyle = personaRows[0]?.style;

      let notesText: string | undefined;
      if (profile) {
        const notes = await db
          .select({
            id: memoryNotes.id,
            category: memoryNotes.category,
            content: memoryNotes.content,
          })
          .from(memoryNotes)
          .where(eq(memoryNotes.userId, userId))
          .orderBy(asc(memoryNotes.category), asc(memoryNotes.createdAt));
        if (notes.length > 0) {
          notesText = notes
            .map(
              (note) =>
                `[${CATEGORY_LABELS[note.category] ?? note.category}] (ID:${note.id}) ${note.content}`,
            )
            .join("\n");
        }
      }

      let recentChat: UserContext["recentChat"] = [];
      if (profile) {
        // 未成块的最新对话在 member_turns；按 id 倒序取 10 条再翻回时间正序。
        const turnWhere = options.recentChatCutoffAt
          ? and(
              eq(memberTurns.userId, userId),
              gte(memberTurns.createdAt, options.recentChatCutoffAt),
            )
          : eq(memberTurns.userId, userId);
        const turns = await db
          .select({ role: memberTurns.role, text: memberTurns.text })
          .from(memberTurns)
          .where(turnWhere)
          .orderBy(desc(memberTurns.id))
          .limit(10);
        recentChat = turns.reverse().map((turn) => ({
          role: turn.role === "user" ? "user" : "assistant",
          text: turn.text,
        }));
      }

      return {
        profile,
        affection: affectionRow ? affectionStatus(affectionRow.points) : undefined,
        memoryNotes: notesText,
        personaStyle: personaStyle ?? "default",
        recentChat,
      };
    },
  };
}
