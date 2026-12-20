import type {
  FestivalProvider,
  PromptRepo,
  ReplyEngine,
  ReplyInput,
  ReplyOutput,
  ScopeInstructionRepo,
  UserContextRepo,
} from "@bg/core";
import { logger } from "@bg/core";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Model, Models } from "@earendil-works/pi-ai";
import { toToolDeclaration } from "@earendil-works/pi-ai";
import { assembleContext, systemMessageFor } from "./context.ts";
import { inspectGarbled } from "./garbled.ts";
import { formatReply } from "./postprocess.ts";
import { applyIdentity, type Identity } from "./prompts/index.ts";

export interface ReplyEngineDeps {
  models: Models;
  model: Model<any>;
  prompts: PromptRepo;
  scopes: ScopeInstructionRepo;
  users: UserContextRepo;
  /** 工具集按位置/帖主设置动态决定，可能需要查库 */
  tools: (input: ReplyInput) => Promise<AgentTool<any>[]>;
  identity: Identity;
  festival?: FestivalProvider;
  /** 早于该时间的频道历史小类旧回复不喂给模型 */
  contextCutoffAt?: Date;
}

/** 连续两次都是乱码时不再硬发垃圾，给一句兜底。 */
const GARBLED_FALLBACK = "诶，刚才卡了一下，等我缓缓再回你。";

function scopeChannelIds(input: ReplyInput): string[] {
  const ids = [input.channel.id, input.channel.parentId, input.channel.categoryId]
    .filter((id): id is string => Boolean(id));
  return [...new Set(ids)];
}

function isAssistantMessage(message: { role: string }): message is AssistantMessage {
  return message.role === "assistant";
}

interface AttemptResult {
  text: string;
  toolsCalled: string[];
  modelRounds: number[];
  promptTokens: number;
  toolMs: Record<string, number>;
  slowTools: string[];
  promptMs: number;
  roundTrace: unknown[];
  requestPayload?: Record<string, unknown>;
}

export function createReplyEngine(deps: ReplyEngineDeps): ReplyEngine {
  return {
    async reply(input: ReplyInput, signal?: AbortSignal): Promise<ReplyOutput> {
      const [instructions, user, festival] = await Promise.all([
        deps.scopes.listFor({
          guildId: input.guildId,
          channelIds: scopeChannelIds(input),
          threadId: input.thread?.id,
        }),
        deps.users.load(input.author.id),
        deps.festival ? deps.festival.current(input.now) : Promise.resolve(undefined),
      ]);
      // 人设风格属于用户上下文，拿到它之后才能取对应人设。
      const persona = await deps.prompts.getPersonaPrompt(user.personaStyle, deps.model.id);

      const assembleStartedAt = Date.now();
      const context = assembleContext(input, {
        persona: applyIdentity(persona, deps.identity),
        instructions,
        user,
        identity: deps.identity,
        festival,
        contextCutoffAt: deps.contextCutoffAt,
      });

      const assembleMs = Date.now() - assembleStartedAt;
      const prepStartedAt = Date.now();
      const systemMessage = systemMessageFor(context, input.now.getTime());
      const tools = await deps.tools(input);
      if (tools.length > 0) systemMessage.toolsAdded = tools.map(toToolDeclaration);
      const prepMs = Date.now() - prepStartedAt;
      const promptMessage = context.messages.at(-1);
      if (!promptMessage) throw new Error("assembleContext 没有生成用户消息");

      /** 一次完整的 agent 往返（含工具循环）。乱码重试时整体重来。 */
      const runAttempt = async (): Promise<AttemptResult> => {
        const toolsCalled: string[] = [];
        const seenTools = new Set<string>();
        const toolMs: Record<string, number> = {};
        const toolStartedAt = new Map<string, number>();
        const slowTools: string[] = [];
        const roundTrace: unknown[] = [];
        let requestPayload: Record<string, unknown> | undefined;
        const promptStartedAtRef = { value: Date.now() };
        const modelRounds: number[] = [];
        let promptTokens = 0;
        let roundStartedAt = 0;

        const initialMessages = [systemMessage, ...context.messages.slice(0, -1)];
        const agent = new Agent({
          initialState: {
            systemPrompt: context.systemPrompt,
            model: deps.model,
            tools,
            messages: initialMessages,
          },
          streamFn: deps.models.streamSimple.bind(deps.models),
          onPayload: (payload) => {
            if (!requestPayload) {
              const p = payload as Record<string, unknown>;
              requestPayload = {
                messages: (p.messages as unknown[])?.length ?? 0,
                tools: (p.tools as unknown[])?.length ?? 0,
                bytes: JSON.stringify(payload).length,
                keys: Object.keys(p),
                sampling: {
                  temperature: p.temperature,
                  top_p: p.top_p,
                  reasoning_effort: p.reasoning_effort,
                  max_tokens: p.max_tokens,
                  stream: p.stream,
                },
              };
            }
            return undefined;
          },
          sessionId: input.channel.id,
        });

        const unsubscribe = agent.subscribe((event) => {
          if (event.type === "message_start") {
            roundStartedAt = Date.now();
            roundTrace.push({ start: roundStartedAt - promptStartedAtRef.value, kind: "start" });
            return;
          }
          if (event.type === "message_end") {
            const message = event.message as AssistantMessage;
            if (message.role !== "assistant") return;
            const roundMs = Date.now() - roundStartedAt;
            modelRounds.push(roundMs);
            promptTokens += message.usage?.input ?? 0;
            roundTrace.push({
              start: roundStartedAt - promptStartedAtRef.value,
              roundMs,
              in: message.usage?.input ?? 0,
              out: message.usage?.output ?? 0,
              stop: message.stopReason,
              kind: "end",
            });
            return;
          }
          if (event.type === "tool_execution_start") {
            toolStartedAt.set(event.toolCallId, Date.now());
            if (!seenTools.has(event.toolName)) {
              seenTools.add(event.toolName);
              toolsCalled.push(event.toolName);
            }
            return;
          }
          if (event.type === "tool_execution_end") {
            const begin = toolStartedAt.get(event.toolCallId);
            if (begin === undefined) return;
            const elapsed = Date.now() - begin;
            toolMs[event.toolName] = (toolMs[event.toolName] ?? 0) + elapsed;
            if (elapsed >= 2_000) slowTools.push(`${event.toolName}:${elapsed}`);
          }
        });

        const onAbort = () => agent.abort();
        signal?.addEventListener("abort", onAbort, { once: true });

        let promptMs = 0;
        const promptStartedAt = Date.now();
        promptStartedAtRef.value = promptStartedAt;
        try {
          if (signal?.aborted) throw new DOMException("回复已取消", "AbortError");
          await agent.prompt(promptMessage);
          promptMs = Date.now() - promptStartedAt;
        } finally {
          signal?.removeEventListener("abort", onAbort);
          unsubscribe();
        }

        const finalAssistant = agent.state.messages
          .slice(initialMessages.length)
          .filter(isAssistantMessage)
          .at(-1);
        if (!finalAssistant) throw new Error("模型没有返回回复");

        if (finalAssistant.stopReason === "error") {
          throw new Error(finalAssistant.errorMessage ?? "模型调用失败");
        }
        if (finalAssistant.stopReason === "aborted") {
          throw new DOMException(finalAssistant.errorMessage ?? "模型调用已中止", "AbortError");
        }

        const text = finalAssistant.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("");

        return {
          text,
          toolsCalled,
          modelRounds,
          promptTokens,
          toolMs,
          slowTools,
          promptMs,
          roundTrace,
          requestPayload,
        };
      };

      let attempt = await runAttempt();
      let retriedForGarbled = false;
      if (inspectGarbled(attempt.text).garbled && !signal?.aborted) {
        retriedForGarbled = true;
        logger.warn(
          { guildId: input.guildId, channelId: input.channel.id, authorId: input.author.id, preview: attempt.text.slice(0, 120) },
          "模型输出疑似乱码，重试一次",
        );
        attempt = await runAttempt();
        if (inspectGarbled(attempt.text).garbled) {
          logger.error(
            { guildId: input.guildId, channelId: input.channel.id, authorId: input.author.id, preview: attempt.text.slice(0, 120) },
            "重试后仍是乱码，改用兜底回复",
          );
          attempt = { ...attempt, text: GARBLED_FALLBACK };
        }
      }

      const formatStartedAt = Date.now();
      const formatted = formatReply(attempt.text, deps.identity.botName, festival?.emoji);
      const formatMs = Date.now() - formatStartedAt;
      return {
        text: formatted,
        toolsCalled: attempt.toolsCalled,
        modelRounds: attempt.modelRounds,
        prepMs,
        promptTokens: attempt.promptTokens,
        toolMs: attempt.toolMs,
        slowTools: attempt.slowTools,
        assembleMs,
        promptMs: attempt.promptMs,
        formatMs,
        roundTrace: attempt.roundTrace,
        requestPayload: attempt.requestPayload,
        retriedForGarbled,
      };
    },
  };
}
