export * from "./users.ts";
export * from "./economy.ts";
export * from "./chat.ts";
export * from "./knowledge.ts";
export * from "./forum.ts";
export * from "./games.ts";
export * from "./admin.ts";

import { usersTables } from "./users.ts";
import { economyTables } from "./economy.ts";
import { chatTables } from "./chat.ts";
import { knowledgeTables } from "./knowledge.ts";
import { forumTables } from "./forum.ts";
import { gamesTables } from "./games.ts";
import { adminTables } from "./admin.ts";

/** drizzle 关系/迁移用的扁平表集合。 */
export const schema = {
  ...usersTables,
  ...economyTables,
  ...chatTables,
  ...knowledgeTables,
  ...forumTables,
  ...gamesTables,
  ...adminTables,
};

export type Schema = typeof schema;
