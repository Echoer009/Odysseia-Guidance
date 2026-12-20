import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const economySchema = pgSchema("economy");

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const balances = economySchema.table("balances", {
  userId: text("user_id").primaryKey(),
  balance: bigint("balance", { mode: "number" }).notNull().default(0),
  lastDailyMessageDate: text("last_daily_message_date"),
  lastRedEnvelopeDate: text("last_red_envelope_date"),
  coffeeEffectExpiresAt: timestamp("coffee_effect_expires_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const transactions = economySchema.table(
  "transactions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("transactions_user_idx").on(t.userId),
    index("transactions_timestamp_idx").on(t.timestamp),
  ],
);

export const loans = economySchema.table(
  "loans",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [index("loans_user_idx").on(t.userId)],
);

export const shopItems = economySchema.table(
  "shop_items",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull().unique(),
    description: text("description"),
    price: bigint("price", { mode: "number" }).notNull(),
    category: text("category").notNull(),
    target: text("target").notNull().default("self"),
    effectId: text("effect_id"),
    cgUrl: jsonb("cg_url"),
    available: boolean("available").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("shop_items_category_idx").on(t.category)],
);

export const inventory = economySchema.table(
  "inventory",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    itemId: bigint("item_id", { mode: "number" })
      .notNull()
      .references(() => shopItems.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull().default(1),
  },
  (t) => [uniqueIndex("inventory_user_item_idx").on(t.userId, t.itemId)],
);

export const interactionLogs = economySchema.table(
  "interaction_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    type: text("type").notNull(),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("interaction_logs_user_type_idx").on(t.userId, t.type)],
);

export const economyTables = {
  balances,
  transactions,
  loans,
  shopItems,
  inventory,
  interactionLogs,
};
