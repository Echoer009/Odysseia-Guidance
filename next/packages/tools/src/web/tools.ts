import { int, obj, opt, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ReplyInput } from "@bg/core";
import { deepseekFetch, deepseekSearch, type DeepSeekClientConfig } from "./client.ts";
import { filterAiApiResults } from "./url-filter.ts";

export const WEB_SEARCH_TOOL_NAME = "web_search";
export const READ_WEBPAGE_TOOL_NAME = "read_webpage";

export interface WebToolDeps {
  apiKey: string;
  baseUrl?: string;
  fetch: typeof fetch;
  searchTimeoutMs?: number;
  fetchTimeoutMs?: number;
  maxResults?: number;
  contentMaxLength?: number;
  fetchMaxLength?: number;
}

export const webSearchParameters = obj({
  query: str({ description: "搜索关键词。用于查询互联网上的信息。" }),
  max_results: opt(
    int({
      minimum: 1,
      maximum: 5,
      default: 5,
      description: "返回结果数量限制，最多5条。",
    }),
  ),
});

export const readWebpageParameters = obj({
  url: str({ description: "要读取内容的网页 URL。必须以 http:// 或 https:// 开头。" }),
});

function formatSearchItem(
  item: {
    title: string;
    url: string;
    snippet: string;
    summary: string;
    content: string;
    date?: string;
  },
  contentMaxLength: number,
): string {
  const parts: string[] = [];
  if (item.title) parts.push(`标题: ${item.title}`);
  parts.push(`摘要: ${item.summary || item.snippet}`);
  parts.push(`链接: ${item.url}`);
  if (item.date) parts.push(`发布时间: ${item.date.slice(0, 10)}`);
  if (item.content) {
    parts.push(`\n--- 网页正文 ---\n${item.content.slice(0, contentMaxLength)}`);
  } else {
    parts.push("\n--- 网页正文未随结果返回 ---");
  }
  return parts.join("\n");
}

export function createWebSearchTool(
  deps: WebToolDeps,
): (input: ReplyInput) => AgentTool<typeof webSearchParameters> | undefined {
  if (!deps.apiKey) return () => undefined;
  const config: DeepSeekClientConfig = {
    apiKey: deps.apiKey,
    baseUrl: (deps.baseUrl ?? "https://api.deepseek.com").replace(/\/+$/, ""),
    searchTimeoutMs: deps.searchTimeoutMs ?? 15_000,
    fetchTimeoutMs: deps.fetchTimeoutMs ?? 20_000,
  };
  const contentMaxLength = deps.contentMaxLength ?? 3000;

  return () => ({
    name: WEB_SEARCH_TOOL_NAME,
    label: "联网搜索",
    description:
      "搜索互联网并自动读取网页正文内容。自动过滤非官方的API中转站和贩卖站点。",
    parameters: webSearchParameters,
    execute: async (_toolCallId, params) => {
      const query = params.query.trim();
      if (!query) throw new Error("搜索关键词不能为空");

      const requested = params.max_results ?? deps.maxResults ?? 5;
      const maxResults = Math.min(Math.max(requested, 1), 5);
      const items = await deepseekSearch(deps.fetch, config, query, maxResults);
      const filtered = filterAiApiResults(items);
      if (filtered.length === 0) {
        return {
          content: [{ type: "text", text: "没有找到相关结果。" }],
          details: { results: [] },
        };
      }

      const text = filtered
        .map((item) => formatSearchItem(item, contentMaxLength))
        .join("\n\n---\n\n");
      return { content: [{ type: "text", text }], details: { results: filtered } };
    },
  });
}

export function createReadWebpageTool(
  deps: WebToolDeps,
): (input: ReplyInput) => AgentTool<typeof readWebpageParameters> | undefined {
  if (!deps.apiKey) return () => undefined;
  const config: DeepSeekClientConfig = {
    apiKey: deps.apiKey,
    baseUrl: (deps.baseUrl ?? "https://api.deepseek.com").replace(/\/+$/, ""),
    searchTimeoutMs: deps.searchTimeoutMs ?? 15_000,
    fetchTimeoutMs: deps.fetchTimeoutMs ?? 20_000,
  };
  const fetchMaxLength = deps.fetchMaxLength ?? 5000;

  return () => ({
    name: READ_WEBPAGE_TOOL_NAME,
    label: "读取网页",
    description: "读取指定网页的正文内容，用于用户发送链接时深入了解该页面",
    parameters: readWebpageParameters,
    execute: async (_toolCallId, params) => {
      if (!/^https?:\/\//i.test(params.url)) {
        throw new Error("URL 必须以 http:// 或 https:// 开头");
      }
      const result = await deepseekFetch(deps.fetch, config, params.url, fetchMaxLength);
      const parts: string[] = [];
      if (result.title) parts.push(`标题: ${result.title}`);
      parts.push(`URL: ${result.url}`);
      if (result.contentLength > fetchMaxLength) {
        parts.push(`(原始内容 ${result.contentLength} 字符，已截断)`);
      }
      parts.push(`\n${result.content}`);
      return { content: [{ type: "text", text: parts.join("\n") }], details: result };
    },
  });
}
