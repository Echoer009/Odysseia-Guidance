import type { AdminService, ReviewService, SubmissionsService } from "@bg/admin";
import type { EconomyService } from "@bg/economy";
import type { FestivalService } from "@bg/festival";
import type { ScopeInstructionEditor } from "@bg/db";
import type { PlayService } from "@bg/play";
import type { ReviewPost } from "../../chat-features/review-vote.ts";

/** 所有面板页共享的服务。页面只做展示与调用，业务规则都在这些服务里。 */
export interface PageDeps {
  economy: EconomyService;
  play: PlayService;
  admin: AdminService;
  submissions: SubmissionsService;
  review: ReviewService;
  festivals: FestivalService;
  /** 帖子/频道/服务器提示词 */
  instructions: ScopeInstructionEditor;
  identity: { botName: string; currencyName: string };
  /** 启动 Activity 前记下用户要去的小应用 */
  setIntent(userId: string, intent: string, now: Date): Promise<void>;
  /** 用户可以自己开关的工具 */
  toolNames: readonly string[];
  /** 投稿发出后，把公开投票消息发到频道 */
  postReview(pendingId: number, channelId: string, post: ReviewPost): Promise<void>;
}

export const money = (deps: PageDeps, amount: number) => `${amount} ${deps.identity.currencyName}`;
