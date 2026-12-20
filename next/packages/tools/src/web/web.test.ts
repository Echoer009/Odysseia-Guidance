import { describe, expect, it } from "bun:test";
import { makeInput } from "../search/test-helpers.ts";
import {
  createReadWebpageTool,
  createWebSearchTool,
  isUnofficialAiApiSite,
} from "./index.ts";

function resultItems(result: { details: unknown }): unknown[] {
  const details = result.details;
  if (!details || typeof details !== "object" || !("results" in details)) {
    throw new Error("details 缺少 results");
  }
  if (!Array.isArray(details.results)) throw new Error("details.results 不是数组");
  return details.results;
}

function fakeFetch(
  payload: unknown,
  onRequest?: (url: string, body: unknown) => void,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    onRequest?.(url, init?.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("url filter", () => {
  it("rejects known resale domains, suspicious hostnames and path keywords", () => {
    expect(isUnofficialAiApiSite("https://api.ohmygpt.com/v1/chat")).toBe(true);
    expect(isUnofficialAiApiSite("https://api-proxy.example.com/docs")).toBe(true);
    expect(isUnofficialAiApiSite("https://example.com/中转/key")).toBe(true);
    expect(isUnofficialAiApiSite("https://api.openai.com/docs")).toBe(false);
    expect(isUnofficialAiApiSite("https://platform.deepseek.com/api-docs")).toBe(false);
  });
});

describe("web_search", () => {
  it("filters resale sites, caps count and truncates page content", async () => {
    let requestUrl = "";
    let requestBody: unknown;
    const payload = {
      results: [
        {
          title: "官方文档",
          url: "https://api.openai.com/docs",
          snippet: "官方摘要",
          summary: "",
          content: "0123456789ABCDEF",
          date: "2026-01-02T00:00:00Z",
        },
        {
          title: "中转站",
          url: "https://api.ohmygpt.com/v1",
          snippet: "不该出现",
          content: "贩卖",
        },
        { title: "没有链接", snippet: "跳过" },
      ],
    };
    const tool = createWebSearchTool({
      apiKey: "test-key",
      fetch: fakeFetch(payload, (url, body) => {
        requestUrl = url;
        requestBody = body;
      }),
      contentMaxLength: 10,
    })(makeInput());
    if (!tool) throw new Error("web_search 工具未创建");

    const result = await tool.execute("call", { query: "OpenAI API", max_results: 9 });
    const text = result.content.map((content) => (content.type === "text" ? content.text : "")).join("");

    expect(requestUrl).toBe("https://api.deepseek.com/v1/tools/search");
    expect(requestBody).toMatchObject({
      query: "OpenAI API",
      count: 5,
      need_content: true,
      ori_question: "OpenAI API",
    });
    expect(resultItems(result)).toHaveLength(1);
    expect(text).toContain("标题: 官方文档");
    expect(text).toContain("链接: https://api.openai.com/docs");
    expect(text).toContain("0123456789");
    expect(text).not.toContain("ABCDEF");
    expect(text).not.toContain("中转站");
  });
});

describe("read_webpage", () => {
  it("truncates content but reports the original length", async () => {
    let requestUrl = "";
    const tool = createReadWebpageTool({
      apiKey: "test-key",
      fetch: fakeFetch(
        { title: "页面标题", content: "0123456789ABCDEFGHIJKLMNO" },
        (url) => {
          requestUrl = url;
        },
      ),
      fetchMaxLength: 10,
    })(makeInput());
    if (!tool) throw new Error("read_webpage 工具未创建");

    const result = await tool.execute("call", { url: "https://example.com/post" });
    const text = result.content.map((content) => (content.type === "text" ? content.text : "")).join("");

    expect(requestUrl).toBe("https://api.deepseek.com/v1/tools/fetch");
    expect(text).toContain("标题: 页面标题");
    expect(text).toContain("URL: https://example.com/post");
    expect(text).toContain("原始内容 25 字符，已截断");
    expect(text).toContain("0123456789");
    expect(text).not.toContain("ABCDEF");
  });

  it("does not expose web tools without an API key", () => {
    const deps = {
      apiKey: "",
      fetch: fakeFetch({}),
    };
    expect(createWebSearchTool(deps)(makeInput())).toBeUndefined();
    expect(createReadWebpageTool(deps)(makeInput())).toBeUndefined();
  });
});
