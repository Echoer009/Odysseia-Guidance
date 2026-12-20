import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["users", "economy", "chat", "knowledge", "forum", "games", "admin"],
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://localhost:5432/brain_girl",
  },
  verbose: true,
  strict: true,
});
