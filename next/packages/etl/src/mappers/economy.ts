import type { balances, interactionLogs, loans, shopItems } from "@bg/db";
import type { Row } from "../types.ts";
import {
  asBool,
  asNumber,
  parseJson,
  parseTimestamp,
  requireString,
} from "./values.ts";

export function mapBalance(row: Row): typeof balances.$inferInsert {
  return {
    userId: requireString(row["user_id"], "user_id"),
    balance: asNumber(row["balance"]),
    lastDailyMessageDate: (row["last_daily_message_date"] as string | null) ?? null,
    lastRedEnvelopeDate: (row["last_red_envelope_date"] as string | null) ?? null,
    coffeeEffectExpiresAt: parseTimestamp(row["coffee_effect_expires_at"]),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

export function mapLoan(row: Row): typeof loans.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    amount: asNumber(row["amount"]),
    status: (row["status"] as string | null) ?? "active",
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    paidAt: parseTimestamp(row["paid_at"]),
  };
}

export function mapShopItem(row: Row): typeof shopItems.$inferInsert {
  return {
    id: asNumber(row["id"]),
    name: requireString(row["name"], "name"),
    description: (row["description"] as string | null) ?? null,
    price: asNumber(row["price"]),
    category: requireString(row["category"], "category"),
    target: (row["target"] as string | null) ?? "self",
    effectId: (row["effect_id"] as string | null) ?? null,
    cgUrl: parseJson(row["cg_url"]),
    available: asBool(row["is_available"], true),
    createdAt: parseTimestamp(row["created_at"]) ?? undefined,
    updatedAt: parseTimestamp(row["updated_at"]) ?? undefined,
  };
}

/** 旧 interaction_type 只有 feeding / confession。 */
export function mapInteractionLog(row: Row): typeof interactionLogs.$inferInsert {
  return {
    id: asNumber(row["id"]),
    userId: requireString(row["user_id"], "user_id"),
    type: requireString(row["interaction_type"], "interaction_type"),
    timestamp: parseTimestamp(row["timestamp"]) ?? new Date(0),
  };
}
