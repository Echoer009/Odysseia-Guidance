import { eq } from "drizzle-orm";
import type { PromptRepo } from "@bg/core";
import type { Db } from "../client.ts";
import { configOverrides } from "../schema/index.ts";

/**
 * 旧 prompt_service._get_persona_system_prompt_async 的覆盖键：
 * persona.variant.<style>.<model>.system_prompt
 * persona.variant.<style>.default.system_prompt
 * 值必须是字符串，否则回落到代码内置版本。
 */
export function createPromptRepo(
  db: Db,
  builtin: (style: string, modelId: string) => string,
): PromptRepo {
  return {
    async getPersonaPrompt(personaStyle: string, modelId: string): Promise<string> {
      if (personaStyle !== "default") {
        const keys = [
          modelId && modelId !== "default"
            ? `persona.variant.${personaStyle}.${modelId}.system_prompt`
            : null,
          `persona.variant.${personaStyle}.default.system_prompt`,
        ].filter((key): key is string => key !== null);

        for (const key of keys) {
          const rows = await db
            .select({ value: configOverrides.value })
            .from(configOverrides)
            .where(eq(configOverrides.key, key))
            .limit(1);
          const value = rows[0]?.value;
          if (typeof value === "string" && value.length > 0) return value;
        }
      }
      return builtin(personaStyle, modelId);
    },
  };
}
