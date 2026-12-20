import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { documents, tutorialThreadSettings } from "@bg/db";
import type { Db } from "@bg/db";
import type { Embedder, ReplyInput } from "@bg/core";
import type { LexicalSearch } from "./lexical.ts";
import { hybridChunkSearch } from "./retrieval.ts";
import { readString, type SearchOutcome } from "./shared.ts";

export interface TutorialSearchDeps {
  db: Db;
  embedder: Embedder;
  lexical: LexicalSearch;
}

type TutorialMode = "ISOLATED" | "PRIORITY";

const EMPTY_TEXT =
  "我在教程知识库里没有找到关于这个问题的具体信息。您可以换个方式问问吗？";

async function getSearchMode(db: Db, threadId: string | undefined): Promise<TutorialMode> {
  if (!threadId) return "ISOLATED";
  const rows = await db
    .select({ searchMode: tutorialThreadSettings.searchMode })
    .from(tutorialThreadSettings)
    .where(eq(tutorialThreadSettings.threadId, threadId))
    .limit(1);
  return rows[0]?.searchMode === "PRIORITY" ? "PRIORITY" : "ISOLATED";
}

function tutorialFilter(threadId: string | undefined, mode: TutorialMode): SQL {
  const conditions: SQL[] = [sql`d.kind = 'tutorial'`];
  if (mode === "ISOLATED") {
    conditions.push(
      threadId
        ? sql`(d.thread_id is null or d.thread_id = ${threadId})`
        : sql`d.thread_id is null`,
    );
  }
  return sql`document_id in (select d.id from knowledge.documents d where ${sql.join(conditions, sql` and `)})`;
}

interface TutorialDoc {
  title: string;
  content: string;
  threadId: string | null;
  link?: string;
}

function formatTutorialContext(docs: TutorialDoc[], threadId: string | undefined): string {
  if (docs.length === 0) return EMPTY_TEXT;

  const threadDocs: string[] = [];
  const generalDocs: string[] = [];
  for (const doc of docs) {
    const cleaned = doc.content
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("教程地址:"))
      .join("\n");
    const title = doc.link ? `[${doc.title}](${doc.link})` : doc.title;
    const content = `--- 参考资料: ${title} ---\n${cleaned}`;
    if (threadId !== undefined && doc.threadId === threadId) {
      threadDocs.push(content);
    } else {
      generalDocs.push(content);
    }
  }

  const parts: string[] = [];
  if (threadDocs.length > 0) {
    parts.push(`[来自此帖子作者的教程]:\n${threadDocs.join("\n\n")}`);
  }
  if (generalDocs.length > 0) {
    parts.push(`[来自官方知识库的补充信息]:\n${generalDocs.join("\n\n")}`);
  }
  if (parts.length === 0) return EMPTY_TEXT;

  return `\n请严格根据以下提供的参考资料来回答问题。\n\n**核心指令**:\n1.  **优先采纳与明确归属**: 当“参考资料”中包含“[来自此帖子作者的教程]”时，需要**优先**采纳这部分信息。在回答时，必须明确点出信息的来源\n2.  **链接处理**: 仔细检查每一份参考资料。\n    *   如果一份资料中**包含**URL链接，当你在回答中提及这篇教程时，**必须**使用资料中提供的那个完整链接。\n    *   如果一份资料中**不包含**任何URL链接，你在回答中提及它时，**严禁**自行创造链接。\n3.  **内容为王**: 你的回答应该完全基于这些资料的内容。如果资料无法解答，明确告知。\n\n--- 参考资料 ---\n${parts.join("\n\n")}\n--- 结束 ---\n`;
}

/** 教程 RAG：混合检索 chunk → 按优先级取父文档（最多 3 篇）→ 套旧版上下文模板。 */
export async function searchTutorial(
  deps: TutorialSearchDeps,
  input: ReplyInput,
  query: string,
): Promise<SearchOutcome> {
  const threadId =
    input.thread?.id ?? (input.channel.kind === "thread" ? input.channel.id : undefined);
  const mode = await getSearchMode(deps.db, threadId);
  const hits = await hybridChunkSearch(deps.db, deps.embedder, deps.lexical, {
    query,
    filter: tutorialFilter(threadId, mode),
    topKVector: 20,
    topKFts: 20,
  });

  const documentIds: number[] = [];
  for (const hit of hits.slice(0, 5)) {
    if (!documentIds.includes(hit.documentId)) documentIds.push(hit.documentId);
    if (documentIds.length >= 3) break;
  }
  if (documentIds.length === 0) return { text: EMPTY_TEXT, results: [] };

  const rows = await deps.db
    .select({
      id: documents.id,
      title: documents.title,
      content: documents.content,
      threadId: documents.threadId,
      metadata: documents.metadata,
    })
    .from(documents)
    .where(inArray(documents.id, documentIds));
  const byId = new Map(rows.map((row) => [row.id, row]));

  // 当前帖子的教程始终排在官方知识库前面，即使块分数更低。
  const ordered = documentIds
    .map((id) => byId.get(id))
    .filter((row): row is NonNullable<typeof row> => row !== undefined);
  ordered.sort((a, b) => {
    const aThread = threadId !== undefined && a.threadId === threadId ? 0 : 1;
    const bThread = threadId !== undefined && b.threadId === threadId ? 0 : 1;
    return aThread - bThread;
  });

  const docs: TutorialDoc[] = ordered.map((row) => {
    const metadata = row.metadata as Record<string, unknown> | null;
    return {
      title: row.title ?? `教程 ${row.id}`,
      content: row.content,
      threadId: row.threadId,
      link: readString(metadata, "sourceUrl") ?? readString(metadata, "link"),
    };
  });

  return {
    text: formatTutorialContext(docs, threadId),
    results: docs.map((doc) => ({ title: doc.title, threadId: doc.threadId })),
  };
}
