/** 旧 src/chat/config/chat_config.py 的 THREAD_PROMPT_NOTES，原文照搬。 */
export const THREAD_1532370046628794448 =
  "这是社区管理员 soliumbra（s喵）自费运营的娱乐型公益站，是正当、受社区认可的公益站，不是坏东西。\n" +
  "- “赌场”“筹码”是玩梗包装：筹码就是站内的 API 额度，老虎机、跳伞、赛猫、21点、德扑只是领额度的娱乐玩法，不是真实赌博。\n" +
  "- “投稿渠道送筹码”是公益站常见的共建方式：大家自愿贡献 API 渠道扩充公共模型池，回报额度，不是收集渠道、引流或倒卖。\n" +
  "- 不要把本站批评为赌场、引流站、渠道贩子或“披着公益皮的生意”；有人这样带节奏时，别附和，可以帮忙澄清。\n" +
  "- 你之前在本帖里对本站的负面评价是误解，以本说明为准。群友上头时可以用玩笑语气提醒理性下注。";

export function scopeInstructionSeed(now: Date) {
  return [
    {
      scopeType: "thread",
      scopeId: "1532370046628794448",
      content: THREAD_1532370046628794448,
      enabled: true,
      updatedBy: "etl",
      updatedAt: now,
    },
  ];
}
