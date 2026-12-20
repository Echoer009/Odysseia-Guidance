import {
  BUILTIN_FINAL_INSTRUCTION,
  BUILTIN_MODEL_PROMPTS,
  BUILTIN_PERSONAS,
} from "./builtin.ts";

export { BUILTIN_FINAL_INSTRUCTION, BUILTIN_PERSONAS };

/** 旧系统 config/bot.yaml 的 identity 段；字段名转成 TS 风格。 */
export interface Identity {
  botName: string;
  botSelfIntroduction: string;
  communityName: string;
  communityType: string;
  currencyName: string;
  mascotTitle: string;
  nickname: string;
}

export const DEFAULT_IDENTITY: Identity = {
  botName: "类脑娘",
  botSelfIntroduction: "我是类脑娘~",
  communityName: "类脑",
  communityType: "nsfw的airp社区",
  currencyName: "类脑币",
  mascotTitle: "看板娘",
  nickname: "宝宝",
};

/**
 * 照搬旧 prompt_service._apply_identity_overrides。
 * 模板以默认身份（类脑娘/类脑/看板娘/宝宝/AIRP）写死，只有身份被改过时才做替换。
 */
export function applyIdentity(template: string, identity: Identity): string {
  let result = template;

  if (identity.botName && identity.botName !== DEFAULT_IDENTITY.botName) {
    result = result.replaceAll(DEFAULT_IDENTITY.botName, identity.botName);
    result = result.replaceAll("类脑娘", identity.botName);
  }

  if (identity.communityName && identity.communityName !== DEFAULT_IDENTITY.communityName) {
    result = result.replaceAll(DEFAULT_IDENTITY.communityName, identity.communityName);
    result = result.replaceAll(
      "类脑是一个nsfw的airp社区",
      `${identity.communityName}是一个${identity.communityType || "airp"}社区`,
    );
    result = result.replaceAll("类脑社区", `${identity.communityName}社区`);
    result = result.replaceAll("分裂类脑的人", `分裂${identity.communityName}的人`);
    result = result.replaceAll("类脑是一个", `${identity.communityName}是一个`);
  }

  if (identity.mascotTitle && identity.mascotTitle !== DEFAULT_IDENTITY.mascotTitle) {
    result = result.replaceAll(DEFAULT_IDENTITY.mascotTitle, identity.mascotTitle);
    result = result.replaceAll("看板娘", identity.mascotTitle);
  }

  if (identity.nickname && identity.nickname !== DEFAULT_IDENTITY.nickname) {
    result = result.replaceAll(DEFAULT_IDENTITY.nickname, identity.nickname);
  }

  if (identity.communityType && identity.communityType !== DEFAULT_IDENTITY.communityType) {
    result = result.replaceAll("AIRP", identity.communityType);
  }

  return result;
}

/**
 * 内置人设提示词（db 的 PromptRepo 在数据库没有覆盖时回落到这里）。
 * 查找顺序照搬旧系统：PERSONA_VARIANTS[style][modelId] → PERSONA_VARIANTS[style].default →
 * PROMPT_CONFIG[modelId] → PROMPT_CONFIG.default。
 */
export function builtinPersonaPrompt(style: string, modelId: string): string {
  const variants = BUILTIN_PERSONAS[style];
  if (style !== "default" && variants) {
    const persona = variants[modelId] ?? variants.default;
    if (persona) return persona;
  }
  return BUILTIN_MODEL_PROMPTS[modelId] ?? BUILTIN_PERSONAS.default!.default!;
}
