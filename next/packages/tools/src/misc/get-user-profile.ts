import { arr, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { DiscordPort, ReplyInput } from "@bg/core";
import type { Db } from "@bg/db";
import { getBalance } from "./coins.ts";
import { resolveIdentity, toolResult, type ToolIdentity } from "./shared.ts";

export const GET_USER_PROFILE_TOOL_NAME = "get_user_profile";

const QUERY_FIELDS = ["balance", "avatar", "roles"] as const;

export const userProfileParameters = obj({
  user_id: opt(
    str({
      description:
        "目标用户的标识。可以是: 1) Discord数字ID; 2) 'user'表示当前对话用户;系统会自动识别并替换为正确的ID。",
    }),
  ),
  queries: arr(oneOf(QUERY_FIELDS), {
    description: "需要查询的字段列表。可选值: 'balance', 'avatar', 'roles'。",
    minItems: 1,
  }),
});

export interface UserProfileToolDeps {
  db: Db;
  discord: DiscordPort;
  identity?: Partial<ToolIdentity>;
}

interface ProfileResult {
  user_id: string;
  queries_requested: string[];
  queries_successful: string[];
  profile: {
    balance?: { amount: number; name: string };
    avatar_url?: string;
    roles?: string[];
    display_name?: string;
  };
  errors: string[];
}

/** 旧 get_user_profile：按 queries 逐项查询余额、头像、身份组。 */
export function createGetUserProfileTool(deps: UserProfileToolDeps) {
  const identity = resolveIdentity(deps.identity);
  return (input: ReplyInput): AgentTool<typeof userProfileParameters> => ({
    name: GET_USER_PROFILE_TOOL_NAME,
    label: "查询资料",
    description: "查询用户的个人资料。按需在 queries 中指定要查询的字段。",
    parameters: userProfileParameters,
    execute: async (_toolCallId, params) => {
      let userId = params.user_id;
      if (userId === "user") userId = input.author.id;
      if (!userId || !/^\d+$/.test(userId)) {
        throw new Error("请提供有效的 Discord 用户 ID，或传 'user' 表示当前用户。");
      }

      const requested = [...params.queries];
      const querySet = new Set(requested);
      const result: ProfileResult = {
        user_id: userId,
        queries_requested: requested,
        queries_successful: [],
        profile: {},
        errors: [],
      };

      if (querySet.has("avatar") || querySet.has("roles")) {
        if (!input.guildId) {
          result.errors.push("不在服务器中，无法查询头像和身份组。");
        } else {
          const member = await deps.discord.fetchMember(input.guildId, userId);
          if (!member) {
            result.errors.push("该用户不在此服务器中。");
          } else {
            result.profile.display_name = member.displayName;
            if (querySet.has("avatar")) {
              result.profile.avatar_url = member.avatarUrl;
              result.queries_successful.push("avatar");
            }
            if (querySet.has("roles")) {
              result.profile.roles = member.roleNames;
              result.queries_successful.push("roles");
            }
          }
        }
      }

      if (querySet.has("balance")) {
        const amount = await getBalance(deps.db, userId);
        result.profile.balance = { amount, name: identity.currencyName };
        result.queries_successful.push("balance");
      }

      const lines = [`用户 ${userId} 的资料：`];
      if (result.profile.display_name) {
        lines.push(`- 昵称：${result.profile.display_name}`);
      }
      if (result.profile.balance) {
        lines.push(`- 余额：${result.profile.balance.amount} ${identity.currencyName}`);
      }
      if (result.profile.avatar_url) {
        lines.push(`- 头像：${result.profile.avatar_url}`);
      }
      if (result.profile.roles) {
        lines.push(
          result.profile.roles.length > 0
            ? `- 身份组：${result.profile.roles.join("、")}`
            : "- 身份组：无",
        );
      }
      for (const error of result.errors) lines.push(`- 未获取：${error}`);

      return toolResult(lines.join("\n"), result);
    },
  });
}
