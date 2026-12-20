import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { and, asc, eq, sql } from "drizzle-orm";
import type { ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import { documents, memoryNotes } from "@bg/db";
import { toolResult } from "./shared.ts";

export const MANAGE_MEMORY_TOOL_NAME = "manage_memory";

const CATEGORIES = ["emotion", "status", "preference", "positive_event"] as const;
type MemoryCategory = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  emotion: "情感",
  status: "状态",
  preference: "偏好",
  positive_event: "正面事件",
};

export const CATEGORY_LIMITS: Record<MemoryCategory, number> = {
  emotion: 3,
  status: 3,
  preference: 5,
  positive_event: 5,
};

export const MAX_MEMORY_CONTENT_LENGTH = 150;

const BLOCKED_PATTERNS_GENERAL = [
  /文爱/i,
  /角色扮演.*(色|涩|黄|h)/i,
  /色情|涩情|搞黄|ghs/i,
];

const BLOCKED_PATTERNS_PREFERENCE = [
  /(主人|爸爸|老公|妈妈|老婆|daddy|master|husband|wife)/i,
  /(主人|爹地|妈咪|相公|娘子|大爷|奴)/i,
];

/** 旧 user_memory_note_service.validate_memory_content。 */
export function validateMemoryContent(
  category: MemoryCategory | undefined,
  content: string,
  botName = "类脑娘",
): string | undefined {
  if (!content.trim()) return "内容不能为空";
  if (content.length > MAX_MEMORY_CONTENT_LENGTH) {
    return `内容过长（${content.length}/${MAX_MEMORY_CONTENT_LENGTH}字），请精简`;
  }
  if (category && !(CATEGORIES as readonly string[]).includes(category)) {
    return `无效的类别：${category}，可选：${CATEGORIES.join(", ")}`;
  }
  if (BLOCKED_PATTERNS_GENERAL.some((pattern) => pattern.test(content))) {
    return "该内容包含不适当的内容，不予记录";
  }
  if (
    category === "preference" &&
    BLOCKED_PATTERNS_PREFERENCE.some((pattern) => pattern.test(content))
  ) {
    return `${botName}和用户是平等的好朋友关系，不支持上位/从属/亲密关系的称呼或偏好`;
  }
  return undefined;
}

export const manageMemoryParameters = obj({
  action: oneOf(["add", "update", "delete"], {
    description:
      "操作类型：" +
      "add=记住一条新信息（需要提供category和content）；" +
      "update=修改已有记忆的内容（需要提供note_id和content）；" +
      "delete=删除一条不再适用的记忆（需要提供note_id）。",
  }),
  category: opt(
    oneOf(CATEGORIES, {
      description:
        "记忆类别（仅add时需要）：" +
        "emotion=用户当前的情感/心情（如开心、压力大）；" +
        "status=用户的生活处境（如学生、正在找工作）；" +
        "preference=用户希望被怎么称呼、互动偏好（只接受平等的昵称，拒绝主人/爸爸/老公等上位称呼）；" +
        "positive_event=值得纪念的正面事件。",
    }),
  ),
  content: opt(
    str({
      description:
        "记忆内容（add/update时必填），简短精炼，不超过30字。" +
        "只记正面积极的内容，不记争吵/色情/过分要求。",
    }),
  ),
  note_id: opt(
    int({ description: "已有记忆条目的ID（仅update/delete时必填）。" }),
  ),
});

export interface ManageMemoryToolDeps {
  db: Db;
  /** 用于校验“有名片才有记忆功能”。 */
  botName?: string;
}

export function createManageMemoryTool(deps: ManageMemoryToolDeps) {
  return (input: ReplyInput): AgentTool<typeof manageMemoryParameters> => ({
    name: MANAGE_MEMORY_TOOL_NAME,
    label: "管理记忆",
    description:
      "什么时候该记：\n" +
      "- 用户明确要求你怎么称呼ta → add, category=preference\n" +
      "- 用户主动分享重要的生活变化（换了工作、开始考研等） → add, category=status\n" +
      "- 发生了值得纪念的正面事件 → add, category=positive_event\n\n" +
      "什么时候不该记：\n" +
      "- 普通闲聊、日常对话中的情绪流露 → 不要记\n" +
      "- 你自己推断或猜测的信息 → 不要记\n" +
      "- 用户没有明确表达、只是随口一提 → 不要记\n\n" +
      "每次对话最多调用一次。\n" +
      "preference类：不接受主人/爸爸/老公等上位称呼，类脑娘和用户是平等朋友。\n" +
      "不记录色情、文爱、过分要求、争吵冲突等负面内容。",
    parameters: manageMemoryParameters,
    execute: async (_toolCallId, params) => {
      const userId = input.author.id;
      const now = input.now;

      if (params.action === "add") {
        if (!params.category) throw new Error("add 操作需要提供 category");
        if (!params.content) throw new Error("add 操作需要提供 content");
        const category = params.category;
        const content = params.content.trim();
        const invalid = validateMemoryContent(category, content, deps.botName);
        if (invalid) throw new Error(invalid);

        const [profile] = await deps.db
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(eq(documents.kind, "member"), eq(documents.authorId, userId)),
          )
          .limit(1);
        if (!profile) throw new Error("该用户没有名片，无法记录记忆");

        const [duplicate] = await deps.db
          .select({ id: memoryNotes.id })
          .from(memoryNotes)
          .where(
            and(
              eq(memoryNotes.userId, userId),
              eq(memoryNotes.category, category),
              eq(memoryNotes.content, content),
            ),
          )
          .limit(1);
        if (duplicate) {
          return toolResult("这条记忆已经记过啦。", {
            success: true,
            note_id: duplicate.id,
            category: CATEGORY_LABELS[category],
            content,
            duplicate: true,
          });
        }

        const noteId = await deps.db.transaction(async (tx) => {
          const [counted] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(memoryNotes)
            .where(
              and(
                eq(memoryNotes.userId, userId),
                eq(memoryNotes.category, category),
              ),
            );
          const count = Number(counted?.count ?? 0);
          const limit = CATEGORY_LIMITS[category];
          if (count >= limit) {
            const [oldest] = await tx
              .select({ id: memoryNotes.id })
              .from(memoryNotes)
              .where(
                and(
                  eq(memoryNotes.userId, userId),
                  eq(memoryNotes.category, category),
                ),
              )
              .orderBy(asc(memoryNotes.createdAt))
              .limit(1);
            if (oldest) {
              await tx.delete(memoryNotes).where(eq(memoryNotes.id, oldest.id));
            }
          }
          const [inserted] = await tx
            .insert(memoryNotes)
            .values({ userId, category, content, createdAt: now, updatedAt: now })
            .returning({ id: memoryNotes.id });
          if (!inserted) throw new Error("写入记忆失败");
          return inserted.id;
        });

        return toolResult(
          `已记住（ID:${noteId}，${CATEGORY_LABELS[category]}）：${content}`,
          {
            success: true,
            note_id: noteId,
            category: CATEGORY_LABELS[category],
            content,
          },
        );
      }

      if (params.action === "update") {
        if (!params.note_id) throw new Error("update 操作需要提供 note_id");
        if (!params.content) throw new Error("update 操作需要提供 content");
        const content = params.content.trim();
        const invalid = validateMemoryContent(undefined, content, deps.botName);
        if (invalid) throw new Error(invalid);

        const [note] = await deps.db
          .select({ id: memoryNotes.id, category: memoryNotes.category })
          .from(memoryNotes)
          .where(
            and(
              eq(memoryNotes.id, params.note_id),
              eq(memoryNotes.userId, userId),
            ),
          )
          .limit(1);
        if (!note) throw new Error(`未找到ID为 ${params.note_id} 的记忆条目`);
        const invalidForCategory = validateMemoryContent(
          note.category as MemoryCategory,
          content,
          deps.botName,
        );
        if (invalidForCategory) throw new Error(invalidForCategory);

        await deps.db
          .update(memoryNotes)
          .set({ content, updatedAt: now })
          .where(
            and(
              eq(memoryNotes.id, params.note_id),
              eq(memoryNotes.userId, userId),
            ),
          );
        return toolResult(`已更新记忆 ID:${params.note_id}：${content}`, {
          success: true,
          note_id: params.note_id,
          content,
        });
      }

      if (!params.note_id) throw new Error("delete 操作需要提供 note_id");
      const [note] = await deps.db
        .select({ id: memoryNotes.id })
        .from(memoryNotes)
        .where(
          and(eq(memoryNotes.id, params.note_id), eq(memoryNotes.userId, userId)),
        )
        .limit(1);
      if (!note) throw new Error(`未找到ID为 ${params.note_id} 的记忆条目`);
      await deps.db
        .delete(memoryNotes)
        .where(
          and(eq(memoryNotes.id, params.note_id), eq(memoryNotes.userId, userId)),
        );
      return toolResult(`已删除记忆 ID:${params.note_id}`, {
        success: true,
        note_id: params.note_id,
      });
    },
  });
}
