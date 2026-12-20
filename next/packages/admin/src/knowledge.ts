import { eq } from "drizzle-orm";
import { splitChunks, toVectorLiteral, type Embedder } from "@bg/core";
import { chunks, documents, type Db } from "@bg/db";

/** 名片资料；字段命名沿用旧 member_profiles.content。 */
export interface MemberProfile {
  name: string;
  discordId: string;
  personality: string;
  background?: string;
  preferences?: string;
}

export interface DocumentDraft {
  kind: "general" | "member";
  externalId: string;
  title: string;
  content: string;
  chunkSource: string;
  authorId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

/** 旧审核批准写入 member_profiles.full_text 的格式。 */
export function formatMemberContent(profile: MemberProfile): string {
  return [
    `名称: ${profile.name}`,
    `Discord ID: ${profile.discordId}`,
    `性格特点: ${profile.personality}`,
    `背景信息: ${profile.background ?? ""}`,
    `喜好偏好: ${profile.preferences ?? ""}`,
  ]
    .join("\n")
    .trim();
}

/** 旧审核批准写入 knowledge_documents.full_text 的格式。 */
export function formatGeneralContent(
  title: string,
  category: string,
  content: string,
): string {
  return `标题: ${title}\n类别: ${category}\n内容: ${content}`;
}

/** 迁移后的成员块文本（旧 build_document_text 的社区成员分支）。 */
export function memberChunkSource(profile: MemberProfile): string {
  const lines = [`类别: 社区成员`, `名称: ${profile.name}`];
  const info: string[] = [];
  if (profile.personality) info.push(` - 性格特点: ${profile.personality}`);
  if (profile.background) info.push(` - 背景信息: ${profile.background}`);
  if (profile.preferences) info.push(` - 喜好偏好: ${profile.preferences}`);
  if (info.length > 0) lines.push("人物信息:", ...info);
  return lines.join("\n");
}

/**
 * 迁移后的通用知识块文本：旧 incremental_rag 对所有 general 文档都把
 * 类别写成“通用知识”，这里保持一致，分类仍保存在文档 metadata。
 */
export function generalChunkSource(
  title: string,
  _category: string,
  content: string,
): string {
  return ["类别: 通用知识", `名称: ${title}`, "描述:", ` - ${content}`].join("\n");
}

/** 从旧格式 full_text（或开发者直写的 JSON）里还原编辑表单所需字段。 */
export function parseGeneralContent(raw: string): {
  title?: string;
  category?: string;
  content: string;
} {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      return {
        title: typeof parsed.title === "string" ? parsed.title : undefined,
        category:
          typeof parsed.category === "string" ? parsed.category : undefined,
        content:
          typeof parsed.description === "string"
            ? parsed.description
            : typeof parsed.content === "string"
              ? parsed.content
              : trimmed,
      };
    } catch {
      return { content: trimmed };
    }
  }
  const result: { title?: string; category?: string; content: string } = {
    content: trimmed,
  };
  const body: string[] = [];
  for (const line of trimmed.split("\n")) {
    if (line.startsWith("标题: ")) result.title = line.slice(4).trim();
    else if (line.startsWith("类别: ")) result.category = line.slice(4).trim();
    else if (line.startsWith("内容: ")) body.push(line.slice(4));
    else body.push(line);
  }
  result.content = body.join("\n").trim() || trimmed;
  return result;
}

async function embedChunks(
  embedder: Embedder,
  source: string,
): Promise<{ text: string; embedding: string }[]> {
  const texts = splitChunks(source);
  const vectors = await embedder.embed(texts);
  return texts.map((text, index) => ({
    text,
    embedding: toVectorLiteral(vectors[index]!),
  }));
}

export async function insertDocumentWithChunks(
  db: Db,
  embedder: Embedder,
  draft: DocumentDraft,
): Promise<number> {
  const embedded = await embedChunks(embedder, draft.chunkSource);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(documents)
      .values({
        kind: draft.kind,
        externalId: draft.externalId,
        authorId: draft.authorId ?? null,
        title: draft.title,
        content: draft.content,
        metadata: draft.metadata,
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
      })
      .returning({ id: documents.id });
    const id = row!.id;
    if (embedded.length > 0) {
      await tx.insert(chunks).values(
        embedded.map((chunk, index) => ({
          documentId: id,
          chunkIndex: index,
          text: chunk.text,
          embedding: chunk.embedding,
          createdAt: draft.createdAt,
        })),
      );
    }
    return id;
  });
}

export async function updateDocumentWithChunks(
  db: Db,
  embedder: Embedder,
  id: number,
  draft: DocumentDraft,
): Promise<void> {
  const embedded = await embedChunks(embedder, draft.chunkSource);
  await db.transaction(async (tx) => {
    await tx
      .update(documents)
      .set({
        externalId: draft.externalId,
        authorId: draft.authorId ?? null,
        title: draft.title,
        content: draft.content,
        metadata: draft.metadata,
        updatedAt: draft.updatedAt,
      })
      .where(eq(documents.id, id));
    await tx.delete(chunks).where(eq(chunks.documentId, id));
    if (embedded.length > 0) {
      await tx.insert(chunks).values(
        embedded.map((chunk, index) => ({
          documentId: id,
          chunkIndex: index,
          text: chunk.text,
          embedding: chunk.embedding,
          createdAt: draft.updatedAt,
        })),
      );
    }
  });
}
