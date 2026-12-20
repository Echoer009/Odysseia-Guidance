/**
 * 过滤搜索结果里的非官方 AI API 中转/贩卖站点。
 * 规则沿旧 src/chat/features/web_search/services/url_filter.py。
 */

const UNOFFICIAL_AI_DOMAIN_PATTERNS: RegExp[] = [
  /api[-_]?(中转|代理|转发|zhongzhuan|proxy|relay)/i,
  /(key|api)[-_]?(批发|零售|代充|小店|店铺|商城|商店|shop|store|sell|buy)/i,
  /(openai|gpt|claude|gemini|deepseek)[-_]?(代理|中转|转发|zhuan|daili)/i,
  /(卖|售|出)(key|api|账号|account)/i,
  /(低价|便宜|白嫖|免费|福利)(api|key|gpt|claude|gemini)/i,
  /api[-_]?(站|平台|hub|portal)/i,
  /(openai|gpt|claude)[-_]?mirror/i,
  /aisdk|apihub|aigc.*(mall|shop|store)/i,
];

const UNOFFICIAL_AI_DOMAINS: Record<string, true> = {
  "api.acytoo.com": true,
  "ai.acytoo.com": true,
  "chat.acytoo.com": true,
  "api.openai-proxy.com": true,
  "api.chatanywhere.tech": true,
  "api.chatanywhere.com.cn": true,
  "api.ohmygpt.com": true,
  "api2d.com": true,
  "api.forchange.cn": true,
  "api.qaqgpt.com": true,
  "api.gpt.ge": true,
  "api.aigc2d.com": true,
  "api.openai-sb.com": true,
  "api.gptsapi.net": true,
  "api.gptapi.us": true,
  "api.taobigang.com": true,
  "api.token-ai.cn": true,
  "api.xyhelper.cn": true,
  "api.cubeyun.cn": true,
  "api.zhizengzeng.com": true,
  "api.xiaoai.plus": true,
  "api.1rmb.tk": true,
  "api.mnzdna.xyz": true,
  "api.wisdgod.com": true,
  "api.aiask.icu": true,
  "api.pro365.space": true,
  "api.ailiaili.lat": true,
  "api.openai-hk.com": true,
  "api.openai365.net": true,
  "api.v36.cm": true,
  "api.jujustack.com": true,
  "api.yiweigpt.top": true,
  "api.luebana.eu.org": true,
  "api.chatnio.net": true,
  "api.bianxie.ai": true,
  "api.nextapi.fun": true,
  "api.tcip.top": true,
  "api.aiit.cc": true,
  "api.veesandbox.xyz": true,
  "freeapi.iqyi.us.kg": true,
  "api.g4f.icu": true,
  "api.autoexbot.com": true,
  "api.jchlu.cn": true,
  "api.nova-ai.top": true,
  "api.lks360.xyz": true,
  "api.godofai.xyz": true,
  "api.gpt8080.com": true,
  "api.xbbapi.xyz": true,
  "api.xtyxy.xyz": true,
  "api.waterai.eu.org": true,
  "api.aa1.cn": true,
  "api.kaie.work": true,
  "api.xiehuan.org": true,};

const UNOFFICIAL_URL_PATH_KEYWORDS = [
  "中转",
  "代理",
  "zhongzhuan",
  "proxy",
  "relay",
  "批发",
  "零售",
  "代充",
  "折扣",
  "discount",
  "cheap",
  "白嫖",
  "免费api",
  "免费key",
  "free-api",
  "free-key",
];

export function isUnofficialAiApiSite(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (UNOFFICIAL_AI_DOMAINS[hostname]) return true;
  if (UNOFFICIAL_AI_DOMAIN_PATTERNS.some((pattern) => pattern.test(hostname))) {
    return true;
  }
  // URL 会把中文路径转成百分号编码，先还原才能匹配旧系统的中文关键词。
  const path = decodeURIComponent(parsed.pathname).toLowerCase();
  return UNOFFICIAL_URL_PATH_KEYWORDS.some((keyword) => path.includes(keyword));
}

export function filterAiApiResults<T extends { url: string }>(items: T[]): T[] {
  return items.filter((item) => !isUnofficialAiApiSite(item.url));
}
