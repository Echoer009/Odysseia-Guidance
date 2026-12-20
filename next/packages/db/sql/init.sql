-- 生产库在跑 drizzle 迁移前先执行本文件。
CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS paradedb;
CREATE EXTENSION IF NOT EXISTS pg_search WITH SCHEMA paradedb;

-- BM25 索引依赖 pg_search，见 paradedb.sql。
