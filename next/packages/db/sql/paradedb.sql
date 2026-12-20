-- 仅在生产 ParadeDB 上执行；pglite 不支持 pg_search。
-- 与旧库社区/知识库/论坛索引保持同一套中文分词配置，避免迁移后检索质量回退。

CREATE INDEX IF NOT EXISTS knowledge_chunks_bm25
  ON knowledge.chunks
  USING bm25 (id, ((text)::pdb.chinese_compatible))
  WITH (key_field = id);

CREATE INDEX IF NOT EXISTS knowledge_documents_bm25
  ON knowledge.documents
  USING bm25 (
    id,
    ((title)::pdb.chinese_compatible),
    ((content)::pdb.chinese_compatible)
  )
  WITH (key_field = id);

-- search 工具 memory scope 的词法检索依赖它。
CREATE INDEX IF NOT EXISTS conversation_blocks_bm25
  ON chat.conversation_blocks
  USING bm25 (id, ((conversation_text)::pdb.chinese_compatible))
  WITH (key_field = id);
