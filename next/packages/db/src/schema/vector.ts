import { customType } from "drizzle-orm/pg-core";

/**
 * drizzle 内置 halfvec 的 TS 类型是 number[]，但 pgvector 在 SQL 层面接受
 * '[0.1,...]' 文本；迁移时原样复制旧字符串即可，避免解析再序列化。
 */
export const halfvec1024 = customType<{ data: string }>({
  dataType() {
    return "halfvec(1024)";
  },
});
