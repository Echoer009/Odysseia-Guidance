import type { PanelPage } from "../types.ts";
import { adminPage, DATABASE_PANEL, SETTINGS_PANEL } from "./admin.ts";
import type { PageDeps } from "./deps.ts";
import { festivalPage } from "./festival.ts";
import { affectionPage, homePage } from "./home.ts";
import { ledgerPage, memoryPage, mePage, notesPage, postsPage } from "./me.ts";
import { shopPage } from "./shop.ts";
import { threadPage } from "./thread.ts";
import { boardPage, workPage } from "./work.ts";

export type { PageDeps } from "./deps.ts";

/** 每个命令一个面板；面板内的子页都在同一条消息里跳转。 */
export const PANEL_ENTRIES = [
  { name: "类脑商店", description: "打开类脑商店", root: "home" },
  { name: "好感度", description: "查看你和我的好感度", root: "affection" },
  { name: "聊天设置", description: "管理聊天开关、频道规则、节日", root: "settings" },
  { name: "数据库管理面板", description: "管理用户、知识库、打工事件", root: "database" },
] as const;

export function createPages(deps: PageDeps): PanelPage[] {
  return [
    homePage(deps),
    shopPage(deps),
    workPage(deps),
    boardPage(deps),
    affectionPage(deps),
    mePage(deps),
    ledgerPage(deps),
    memoryPage(deps),
    notesPage(deps),
    postsPage(deps),
    threadPage(deps),
    festivalPage(deps),
    adminPage(deps, SETTINGS_PANEL),
    adminPage(deps, DATABASE_PANEL),
  ];
}
