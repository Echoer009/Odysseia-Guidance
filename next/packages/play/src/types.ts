import type { Embedder, TextGenerator } from "@bg/core";
import type { Db } from "@bg/db";

export type PersonaStyle = "default" | "gentle" | "frank";

export interface PlayIdentity {
  botName: string;
  currencyName: string;
}

export interface PersonaPrompt {
  prompt: string;
  emoji?: Record<string, string[]>;
}

export interface PlayDeps {
  db: Db;
  embedder: Embedder;
  generator: TextGenerator;
  persona: () => Promise<PersonaPrompt>;
  /** 节日回应图；无节日返回 undefined，调用方再用默认图 */
  responseImage: (kind: "feeding" | "confession", now: Date) => Promise<string | undefined>;
  identity: PlayIdentity;
  random?: () => number;
}

export interface FeedResult {
  /** 已去掉模型输出里的标签，表情占位符保持原样 */
  text: string;
  affection: number;
  coins: number;
  imageUrl: string;
}

export interface ConfessResult {
  text: string;
  affectionChange: number;
  points: number;
  imageUrl: string;
}

export interface AffectionView {
  points: number;
  levelName: string;
  dailyGain: number;
  dailyCap: number;
}

export interface MemberCard {
  name: string;
  personality?: string;
  background?: string;
  preferences?: string;
  updatedAt: Date;
}

export interface MemoryBlockSummary {
  id: number;
  start: Date;
  end: Date;
  count: number;
  preview: string;
}

export interface MemoryBlockDetail {
  id: number;
  start: Date;
  end: Date;
  count: number;
  text: string;
}

export interface MemoryNote {
  id: number;
  category: string;
  content: string;
}

export interface TutorialSummary {
  id: number;
  title: string;
  threadId: string | null;
  createdAt: Date;
}

export interface TutorialDetail {
  id: number;
  title: string;
  content: string;
}
