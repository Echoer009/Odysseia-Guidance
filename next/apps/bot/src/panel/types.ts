import type {
  ChatInputCommandInteraction,
  Client,
  GuildMember,
  MessageComponentInteraction,
  MessageCreateOptions,
  ModalBuilder,
  ModalSubmitInteraction,
} from "discord.js";
import type { PanelNode } from "./view.ts";

/** 一次面板交互的身份与位置；页面只依赖这些事实，不直接碰 interaction。 */
export interface PanelContext {
  client: Client;
  userId: string;
  displayName: string;
  avatarUrl: string;
  member?: GuildMember;
  guildId?: string;
  channelId: string;
  /** 在帖子里打开时才有 */
  thread?: { id: string; ownerId: string; parentId: string };
  isAdmin: boolean;
  isDeveloper: boolean;
  now: Date;
}

export interface PanelView {
  /** 容器左侧强调色；节日期间各页可用节日主题色 */
  accent?: number;
  body: PanelNode[];
}

/**
 * 动作执行完怎么刷新面板。toast 显示在页首一行小字；
 * notice 是这一次操作的结果（打工经过、闲谈笔记等），只在这次刷新里出现在标题下面。
 */
export type ActionResult =
  | { kind: "render"; page: string; args?: string[]; toast?: string; notice?: PanelNode[] }
  /** 公开结果（投喂回应等）发到频道，面板留在原页并提示 */
  | {
      kind: "announce";
      payload: MessageCreateOptions;
      page: string;
      args?: string[];
      toast?: string;
      notice?: PanelNode[];
    };

export interface PanelAction {
  run(ctx: PanelContext, args: string[], values: string[]): Promise<ActionResult>;
}

export interface PanelModal {
  build(ctx: PanelContext, args: string[]): Promise<ModalBuilder> | ModalBuilder;
  submit(ctx: PanelContext, args: string[], fields: ModalSubmitInteraction["fields"]): Promise<ActionResult>;
}

export interface PanelPage {
  id: string;
  title: string;
  /** 页首图标（单个 emoji） */
  icon: string;
  /** 返回键去哪；首页没有 */
  parent?: string;
  /** 不可见的页既不出现在导航里，直接点进来也会被拒绝 */
  visible?(ctx: PanelContext): boolean | Promise<boolean>;
  render(ctx: PanelContext, args: string[]): Promise<PanelView>;
  actions?: Record<string, PanelAction>;
  modals?: Record<string, PanelModal>;
  /** 启动 Discord Activity 前的准备（写 intent 等）；启动本身由框架完成 */
  activities?: Record<string, (ctx: PanelContext, args: string[]) => Promise<void>>;
}

export type PanelInteraction =
  | ChatInputCommandInteraction
  | MessageComponentInteraction
  | ModalSubmitInteraction;
