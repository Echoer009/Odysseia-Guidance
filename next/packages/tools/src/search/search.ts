import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { DiscordPort, Embedder, ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import type { LexicalSearch } from "./lexical.ts";
import { searchForum } from "./forum.ts";
import { searchChannel } from "./channel.ts";
import { searchTutorial } from "./tutorial.ts";
import { searchWorldBook } from "./world-book.ts";
import { searchMemory } from "./memory.ts";
import { clampLimit, type SearchOutcome } from "./shared.ts";
import { logger } from "@bg/core";

export const SEARCH_TOOL_NAME = "search";

export type SearchScope = "forum" | "channel" | "tutorial" | "world_book" | "memory";

export interface SearchToolDeps {
  db: Db;
  discord: DiscordPort;
  embedder: Embedder;
  lexical: LexicalSearch;
}

export const searchParameters = obj({
  query: str({ description: "搜索关键词。" }),
  scope: oneOf(["forum", "channel", "tutorial", "world_book", "memory"], {
    description:
      "搜索范围：" +
      "forum=论坛帖子, channel=服务器消息历史, tutorial=教程知识库, " +
      "world_book=社区成员名片和社区知识, memory=与当前用户的历史对话记忆。" +
      "只有用户明确问到社区成员、帖子内容、过往消息或社区设定，而你确实不知道答案时才搜；" +
      "日常闲聊、情绪接话、你已经知道的事都不要搜。",
  }),
  category_name: opt(
    str({ description: "论坛频道名称筛选（仅 scope 为 forum 时生效）。" }),
  ),
  author_id: opt(
    str({ description: "作者的 Discord ID，纯数字（仅 scope 为 forum 时生效）。" }),
  ),
  start_date: opt(
    str({ description: "开始日期，格式 YYYY-MM-DD（仅 scope 为 forum 时生效）。" }),
  ),
  end_date: opt(
    str({ description: "结束日期，格式 YYYY-MM-DD（仅 scope 为 forum 时生效）。" }),
  ),
  limit: opt(
    int({
      minimum: 1,
      maximum: 20,
      default: 5,
      description: "每个数据源返回结果的数量限制，最多20。",
    }),
  ),
});

/** 一条回复里最多调几次 search；防止模型靠反复搜索凑答案，把回复拖到几分钟。 */
export const MAX_SEARCH_CALLS_PER_REPLY = 3;

export function createSearchTool(
  deps: SearchToolDeps,
): (input: ReplyInput) => AgentTool<typeof searchParameters> | undefined {
  return (input) => {
    let calls = 0;
    return {
      name: SEARCH_TOOL_NAME,
      label: "搜索",
      description:
        "搜索社区论坛帖子、服务器消息历史、教程知识库、社区成员名片与知识、历史对话记忆",
      parameters: searchParameters,
      execute: async (_toolCallId, params) => {
        if (calls >= MAX_SEARCH_CALLS_PER_REPLY) {
          return {
            content: [
              {
                type: "text",
                text: `这条回复已经搜过 ${MAX_SEARCH_CALLS_PER_REPLY} 次，别再搜了，用手上已有的信息直接回答。`,
              },
            ],
            details: { scope: params.scope, results: [], capped: true },
          };
        }
        calls += 1;
        const startedAt = Date.now();
        const query = params.query.trim();
        if (!query) throw new Error("需要提供搜索关键词。");
        const limit = clampLimit(params.limit);

        let outcome: SearchOutcome;
        switch (params.scope) {
          case "forum":
            outcome = await searchForum(deps, input, query, {
              categoryName: params.category_name,
              authorId: params.author_id,
              startDate: params.start_date,
              endDate: params.end_date,
              limit,
            });
            break;
          case "channel":
            outcome = await searchChannel(deps.discord, input, query, limit);
            break;
          case "tutorial":
            outcome = await searchTutorial(deps, input, query);
            break;
          case "world_book":
            outcome = await searchWorldBook(deps, query);
            break;
          case "memory":
            outcome = await searchMemory(deps, input.author.id, query, input.now);
            break;
          default:
            throw new Error(`未知的搜索范围：${params.scope}`);
        }

        const elapsed = Date.now() - startedAt;
        if (elapsed >= 2_000) {
          logger.info(
            {
              scope: params.scope,
              elapsed,
              query: query.slice(0, 40),
              results: outcome.results.length,
            },
            "搜索耗时长",
          );
        }
        return {
          content: [{ type: "text", text: outcome.text }],
          details: {
            scope: params.scope,
            results: outcome.results,
            elapsedMs: elapsed,
            calls,
            query: query.slice(0, 40),
          },
        };
      },
    };
  };
}
