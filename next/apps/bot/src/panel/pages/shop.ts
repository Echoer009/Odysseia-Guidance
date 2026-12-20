import { WORLD_BOOK_CATEGORIES } from "@bg/admin";
import { UserError } from "@bg/core";
import type { PurchaseOutcome, ShopItem } from "@bg/economy";
import { act, nav, openModal } from "../custom-id.ts";
import { form } from "../form.ts";
import type { ActionResult, PanelContext, PanelPage } from "../types.ts";
import { buttons, gallery, row, select, text, type PanelNode } from "../view.ts";

/** 每行商品占 3 个组件，一页 8 件才不会超过一条消息 40 个组件的上限。 */
const ITEMS_PER_PAGE = 8;
import type { ReviewPost } from "../../chat-features/review-vote.ts";
import { money, type PageDeps } from "./deps.ts";

type FormKind = Extract<PurchaseOutcome, { kind: "form" }>["form"];

/** 需要填表的商品：点“购买”直接弹表，提交时才扣款。 */
const FORM_OF: Partial<Record<NonNullable<ShopItem["effect"]>, FormKind>> = {
  unlock_personal_memory: "profile",
  contribute_to_world_book: "world_book",
  submit_sell_body_event: "sell_body_event",
};

/** “1.5 客人很满意” → 倍率 + 文案；留空表示不设。 */
function parseOutcome(raw: string, label: string): { modifier: number; text: string } | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  const match = /^(-?\d+(?:\.\d+)?)\s+(.+)$/s.exec(value);
  if (!match) throw new UserError(`“${label}”格式是：倍率 空格 描述，例如 1.5 客人很满意`);
  return { modifier: Number(match[1]), text: match[2]!.trim() };
}

function outcomeResult(outcome: PurchaseOutcome, category: string, deps: PageDeps): ActionResult {
  switch (outcome.kind) {
    case "done":
      return {
        kind: "render",
        page: "shop",
        args: [category],
        toast: `余额 ${money(deps, outcome.balance)}`,
        notice: [
          ...(outcome.message ? [text(outcome.message)] : []),
          ...(outcome.imageUrl ? [gallery([outcome.imageUrl])] : []),
        ],
      };
    case "notes":
      return {
        kind: "render",
        page: "shop",
        args: [category],
        toast: `余额 ${money(deps, outcome.balance)}`,
        notice: [text(outcome.message), text(outcome.notes.slice(0, 2500))],
      };
    case "memory_pass":
      return { kind: "render", page: "memory", args: [String(outcome.transactionId)], toast: "记忆消除器已就绪，30 分钟内有效" };
    case "thread_cooldown":
      return { kind: "render", page: "posts", toast: outcome.message };
    case "form":
      // 填表商品的按钮直接弹表，不会走到这里。
      throw new Error(`填表商品走了购买动作: ${outcome.form}`);
  }
}

async function submitted(
  ctx: PanelContext,
  deps: PageDeps,
  result: number | "added",
  post: ReviewPost,
): Promise<ActionResult> {
  if (result === "added") return { kind: "render", page: "shop", toast: "已直接写入世界书" };
  await deps.postReview(result, ctx.channelId, post);
  return { kind: "render", page: "shop", toast: "已提交，社区投票通过后生效；未通过会自动退款" };
}

export function shopPage(deps: PageDeps): PanelPage {
  const itemOf = async (id: string | undefined) => {
    const item = id ? await deps.economy.shop.item(Number(id)) : undefined;
    if (!item) throw new UserError("这件商品已经不在了");
    return item;
  };

  return {
    id: "shop",
    title: "商店",
    icon: "🛒",
    parent: "home",
    async render(ctx, [category, pageArg]) {
      const [balance, categories] = await Promise.all([
        deps.economy.balance(ctx.userId),
        deps.economy.shop.categories(),
      ]);
      if (categories.length === 0) return { body: [text("商店还没有上架商品")] };
      const body: PanelNode[] = [
        text(`💰 ${money(deps, balance)}`),
        select(
          act("shop", "category"),
          "选择分类",
          categories.map((entry) => ({
            value: entry.name,
            label: entry.name,
            description: `${entry.count} 件`,
            default: entry.name === category,
          })),
        ),
      ];
      if (!category) return { body };
      const items = await deps.economy.shop.items(category);
      const pages = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
      const page = Math.min(pages, Math.max(1, Number(pageArg) || 1));
      for (const item of items.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE)) {
        const formKind = item.effect ? FORM_OF[item.effect] : undefined;
        const price = item.price === 0 ? "免费" : money(deps, item.price);
        body.push(row(`**${item.name}** · ${price}\n-# ${item.description}`, {
          id: formKind ? openModal("shop", formKind, String(item.id)) : act("shop", "buy", category, String(item.id)),
          label: "购买",
          style: "primary",
          disabled: item.price > balance,
        }));
      }
      if (pages > 1) {
        body.push(...buttons([
          { id: nav("shop", category, String(page - 1)), label: "上一页", disabled: page <= 1 },
          { id: nav("shop", category, String(page + 1)), label: `下一页 ${page}/${pages}`, disabled: page >= pages },
        ]));
      }
      return { body };
    },
    actions: {
      category: {
        async run(_ctx, _args, [category]) {
          return { kind: "render", page: "shop", args: category ? [category] : [] };
        },
      },
      buy: {
        async run(ctx, [category, itemId]) {
          const outcome = await deps.economy.shop.purchase(ctx.userId, Number(itemId), ctx.now);
          return outcomeResult(outcome, category!, deps);
        },
      },
    },
    modals: {
      profile: {
        async build(ctx) {
          const card = await deps.play.profile.get(ctx.userId);
          return form("社区名片", [
            { kind: "text", id: "name", label: "称呼", value: card?.name ?? ctx.displayName, max: 50 },
            { kind: "text", id: "personality", label: "性格特点", value: card?.personality, long: true, max: 500 },
            { kind: "text", id: "background", label: "背景", value: card?.background, long: true, required: false, max: 1000 },
            { kind: "text", id: "preferences", label: "喜好", value: card?.preferences, long: true, required: false, max: 500 },
          ]);
        },
        async submit(ctx, [itemId], fields) {
          const item = await itemOf(itemId);
          const input = {
            name: fields.getTextInputValue("name"),
            personality: fields.getTextInputValue("personality"),
            background: fields.getTextInputValue("background"),
            preferences: fields.getTextInputValue("preferences"),
          };
          const pendingId = await deps.submissions.profile({
            ...input,
            userId: ctx.userId,
            userName: ctx.displayName,
            price: item.price,
            now: ctx.now,
          });
          return submitted(ctx, deps, pendingId, {
            type: "community_member",
            authorId: ctx.userId,
            title: input.name,
            body: [`**性格** ${input.personality}`, input.background && `**背景** ${input.background}`, input.preferences && `**喜好** ${input.preferences}`]
              .filter(Boolean)
              .join("\n"),
          });
        },
      },
      world_book: {
        build() {
          return form("知识纸条", [
            {
              kind: "choice",
              id: "category",
              label: "类别",
              options: WORLD_BOOK_CATEGORIES.map((name) => ({ value: name, label: name })),
            },
            { kind: "text", id: "title", label: "标题", max: 100 },
            { kind: "text", id: "content", label: "内容", long: true, max: 2000 },
          ]);
        },
        async submit(ctx, [itemId], fields) {
          const item = await itemOf(itemId);
          const input = {
            category: fields.getStringSelectValues("category")[0] ?? "",
            title: fields.getTextInputValue("title"),
            content: fields.getTextInputValue("content"),
          };
          const result = await deps.submissions.worldBook({
            ...input,
            userId: ctx.userId,
            userName: ctx.displayName,
            price: item.price,
            now: ctx.now,
            direct: ctx.isDeveloper,
          });
          return submitted(ctx, deps, result, {
            type: "general_knowledge",
            authorId: ctx.userId,
            title: `[${input.category}] ${input.title}`,
            body: input.content,
          });
        },
      },
      sell_body_event: {
        build() {
          return form("拉皮条", [
            { kind: "text", id: "name", label: "服务项目", max: 50 },
            { kind: "text", id: "description", label: "服务描述", long: true, max: 1000 },
            { kind: "text", id: "range", label: "基础肉金（200-500）", placeholder: "200-500", max: 9 },
            { kind: "text", id: "good", label: "客人很满意（可选）", placeholder: "1.5 客人很满意，多给了小费", required: false, max: 300 },
            { kind: "text", id: "bad", label: "服务翻车了（可选）", placeholder: "-0.5 被投诉，倒贴了钱", required: false, max: 300 },
          ]);
        },
        async submit(ctx, _args, fields) {
          const range = /^\s*(\d+)\s*[-~～]\s*(\d+)\s*$/.exec(fields.getTextInputValue("range"));
          if (!range) throw new UserError("基础肉金格式是：最小-最大，例如 200-500");
          const input = {
            name: fields.getTextInputValue("name"),
            description: fields.getTextInputValue("description"),
            rewardMin: Number(range[1]),
            rewardMax: Number(range[2]),
            good: parseOutcome(fields.getTextInputValue("good"), "客人很满意"),
            bad: parseOutcome(fields.getTextInputValue("bad"), "服务翻车了"),
          };
          const pendingId = await deps.submissions.workEvent({
            ...input,
            userId: ctx.userId,
            userName: ctx.displayName,
            now: ctx.now,
          });
          const outcome = (label: string, value?: { modifier: number; text: string }) =>
            value ? `**${label}** ×${value.modifier} ${value.text}` : "";
          return submitted(ctx, deps, pendingId, {
            type: "work_event",
            authorId: ctx.userId,
            title: input.name,
            body: [input.description, `**肉金** ${input.rewardMin}~${input.rewardMax}`, outcome("客人很满意", input.good), outcome("服务翻车了", input.bad)]
              .filter(Boolean)
              .join("\n"),
          });
        },
      },
    },
  };
}
