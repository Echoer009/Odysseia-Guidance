import { BUILTIN_PERSONAS, DEFAULT_IDENTITY } from "@bg/agent";
import { DEFAULT_REVIEW_SETTINGS } from "@bg/admin";
import { DEFAULT_PROTECTED_TOOLS } from "@bg/admin";

export interface ConfigEntry {
  key: string;
  group: string;
  label: string;
  description: string;
  defaultValue: unknown;
}

export interface PersonaEntry {
  key: string;
  group: "人设变体" | "功能文案";
  label: string;
  defaultValue: unknown;
  kind: "text" | "json";
}

export interface ToolCatalogEntry {
  name: string;
  description: string;
}

/** 新版 bot 实际注册的工具清单（与 apps/bot/src/main.ts TOOL_NAMES 对齐）。 */
export const TOOL_CATALOG: readonly ToolCatalogEntry[] = [
  { name: "search", description: "搜索社区知识库、论坛帖子、频道历史、教程与个人记忆" },
  { name: "web_search", description: "联网搜索外部网页信息" },
  { name: "read_webpage", description: "抓取并阅读指定网页正文" },
  { name: "get_user_profile", description: "读取指定用户的社区名片与个人摘要" },
  { name: "issue_user_warning", description: "对违规发言发出警告并在达到阈值时封禁" },
  { name: "manage_memory", description: "增删改查用户的个人记忆笔记" },
  { name: "gather_context", description: "拉取当前频道更多上下文消息" },
  { name: "tarot_reading", description: "塔罗牌抽牌与解读" },
  { name: "summarize_channel", description: "总结指定时间或条数范围内的频道聊天" },
  { name: "get_yearly_summary", description: "生成用户的年度社区互动总结" },
  { name: "spring_festival_red_envelope", description: "春节期间发放随机类脑币红包" },
];

export const PROTECTED_TOOLS_DEFAULT: readonly string[] = DEFAULT_PROTECTED_TOOLS;

/** 新版代码实际读取的 config_overrides 调参注册表。 */
export const CONFIG_REGISTRY: readonly ConfigEntry[] = [
  {
    key: "affection.config",
    group: "好感与记忆",
    label: "好感度配置",
    description: "触发概率、增量、每日上限与每日浮动区间",
    defaultValue: {
      INCREASE_CHANCE: 0.5,
      INCREASE_AMOUNT: 1,
      DAILY_CHAT_AFFECTION_CAP: 20,
      DAILY_FLUCTUATION: [-3, 8],
    },
  },
  {
    key: "rag.conversation_memory.config",
    group: "好感与记忆",
    label: "对话记忆块配置",
    description: "个人对话记忆归档开关、每块轮数与单人最大块数",
    defaultValue: {
      enabled: true,
      block_size: 10,
      max_blocks_per_user: 100,
    },
  },
  {
    key: "economy.coin.config",
    group: "经济与游戏",
    label: "类脑币配置",
    description: "每日首聊奖励、发帖奖励、借款上限与转账税率",
    defaultValue: {
      DAILY_FIRST_CHAT_REWARD: 50,
      FORUM_POST_REWARD: 100,
      MAX_LOAN_AMOUNT: 1000,
      TRANSFER_TAX_RATE: 0.05,
    },
  },
  {
    key: "economy.blackjack.config",
    group: "经济与游戏",
    label: "21 点配置",
    description: "荷官赌注档位阈值",
    defaultValue: {
      dealer_bet_thresholds: { low: 100, high: 1000 },
    },
  },
  {
    key: "feature.feeding_cooldown",
    group: "冷却与频道",
    label: "投喂冷却（秒）",
    description: "两次投喂之间的冷却时间",
    defaultValue: 300,
  },
  {
    key: "feature.confession_cooldown",
    group: "冷却与频道",
    label: "忏悔冷却（秒）",
    description: "两次忏悔之间的冷却时间",
    defaultValue: 300,
  },
  {
    key: "reply.dm_threshold",
    group: "冷却与频道",
    label: "长回复转私信字数阈值",
    description: "超过该字数时在非豁免频道改为私信发送",
    defaultValue: 600,
  },
  {
    key: "channels.disabled_interaction_ids",
    group: "冷却与频道",
    label: "交互禁用频道",
    description: "在这些频道禁用投喂/忏悔等交互",
    defaultValue: [],
  },
  {
    key: "channels.unrestricted_ids",
    group: "冷却与频道",
    label: "限制豁免频道",
    description: "解除长回复私信与禁言投票限制的频道 ID 列表",
    defaultValue: [],
  },
  {
    key: "mute.vote_config",
    group: "审核与安全",
    label: "禁言投票配置",
    description: "闭嘴投票所需票数、投票时长与禁言时长（分钟）",
    defaultValue: {
      VOTE_THRESHOLD: 5,
      VOTE_DURATION_MINUTES: 3,
      MUTE_DURATION_MINUTES: 30,
    },
  },
  {
    key: "review.config",
    group: "审核与安全",
    label: "投稿审核配置",
    description: "世界书、个人名片与打工事件的投票审核阈值",
    defaultValue: DEFAULT_REVIEW_SETTINGS,
  },
];

const STYLE_LABELS: Record<string, string> = {
  default: "默认人设",
  gentle: "温柔风格",
  frank: "直爽风格",
};

/** 新版 PromptRepo 实际读取的人设变体覆盖键 + 暖贴文案覆盖键。 */
export function buildPersonaEntries(): PersonaEntry[] {
  const entries: PersonaEntry[] = [];
  for (const [style, models] of Object.entries(BUILTIN_PERSONAS)) {
    const styleLabel = STYLE_LABELS[style] ?? style;
    for (const [modelId, prompt] of Object.entries(models)) {
      const modelLabel = modelId === "default" ? "通用默认" : modelId;
      entries.push({
        key: `persona.variant.${style}.${modelId}.system_prompt`,
        group: "人设变体",
        label: `${styleLabel}（${modelLabel}）`,
        defaultValue: prompt,
        kind: "text",
      });
    }
  }
  entries.push({
    key: "feature.warmup_messages",
    group: "功能文案",
    label: "暖贴默认文案集合",
    defaultValue: {
      consentPrompt: `${DEFAULT_IDENTITY.botName}可以顺手帮你暖一下新帖子吗？`,
    },
    kind: "json",
  });
  return entries;
}
