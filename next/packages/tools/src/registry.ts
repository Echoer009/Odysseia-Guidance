import type { AgentTool } from "@earendil-works/pi-agent-core";
import { eq } from "drizzle-orm";
import type { ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import { globalSettings, toolSettings } from "@bg/db";

/** 旧 DEFAULT_PROTECTED_TOOLS：帖主不能把警告工具从自己帖子里关掉。 */
export const DEFAULT_PROTECTED_TOOLS = ["issue_user_warning"];

export interface ToolFactoryDeps {
  db: Db;
  /** 工具名 → builder；builder 返回 undefined 表示当前位置不提供。 */
  builders: Record<string, (input: ReplyInput) => AgentTool | undefined>;
  /** 环境变量 DISABLED_TOOLS 拆出来的全局禁用项。 */
  disabledByEnv: string[];
}

function splitSettings(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function readGlobalSetting(
  db: Db,
  key: string,
): Promise<string | undefined> {
  const rows = await db
    .select({ value: globalSettings.value })
    .from(globalSettings)
    .where(eq(globalSettings.key, key))
    .limit(1);
  return rows[0]?.value;
}

/**
 * 旧 tool_service.get_dynamic_tools_for_context + 两个工具设置服务：
 * 全局禁用的工具不提供给模型；帖子上下文中帖主关掉的工具也不提供，
 * 但系统保留工具不受帖主设置影响。
 */
export function createToolFactory(
  deps: ToolFactoryDeps,
): (input: ReplyInput) => Promise<AgentTool[]> {
  return async (input: ReplyInput): Promise<AgentTool[]> => {
    const knownNames = new Set(Object.keys(deps.builders));
    const dbDisabled = splitSettings(
      await readGlobalSetting(deps.db, "disabled_tools"),
    ).filter((name) => knownNames.has(name));
    const disabled = new Set([
      ...deps.disabledByEnv.map((name) => name.trim()).filter(Boolean),
      ...dbDisabled,
    ]);

    const protectedRaw = await readGlobalSetting(deps.db, "protected_tools");
    const protectedFromDb = splitSettings(protectedRaw);
    const protectedTools = new Set(
      protectedFromDb.length > 0 ? protectedFromDb : DEFAULT_PROTECTED_TOOLS,
    );

    let ownerEnabled: Set<string> | undefined;
    if (input.thread) {
      const rows = await deps.db
        .select({ enabledTools: toolSettings.enabledTools })
        .from(toolSettings)
        .where(eq(toolSettings.userId, input.thread.ownerId))
        .limit(1);
      const enabled = rows[0]?.enabledTools ?? [];
      // 旧逻辑：空列表表示没有限制。
      if (enabled.length > 0) ownerEnabled = new Set(enabled);
    }

    const tools: AgentTool[] = [];
    for (const [name, builder] of Object.entries(deps.builders)) {
      if (disabled.has(name)) continue;
      if (
        ownerEnabled &&
        !protectedTools.has(name) &&
        !ownerEnabled.has(name)
      ) {
        continue;
      }
      const tool = builder(input);
      if (tool) tools.push(tool);
    }
    return tools;
  };
}
