export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
  summary: string;
  content: string;
  date?: string;
}

export interface FetchResult {
  title: string;
  url: string;
  content: string;
  contentLength: number;
}

export interface DeepSeekClientConfig {
  apiKey: string;
  baseUrl: string;
  searchTimeoutMs: number;
  fetchTimeoutMs: number;
}

const COMMON_ERROR_MESSAGES: Record<number, string> = {
  401: "搜索服务鉴权失败，请检查 API Key",
  402: "搜索服务账号余额不足，请充值",
  429: "搜索服务请求过于频繁，请稍后再试",
};

const FETCH_ERROR_MESSAGES: Record<number, string> = {
  403: "目标页面拒绝访问",
  404: "未能获取网页内容（URL 不可用、被站点拦截或无正文）",
};

function statusHint(status: number, extra: Record<number, string> = {}): string {
  return (
    COMMON_ERROR_MESSAGES[status] ??
    extra[status] ??
    (status >= 500 ? "搜索服务暂时不可用，请稍后再试" : `请求失败 (HTTP ${status})`)
  );
}

function timeoutMessage(action: "搜索" | "抓取"): string {
  return `${action}超时，请稍后再试`;
}

function isTimeout(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

async function post(
  fetchFn: typeof fetch,
  url: string,
  apiKey: string,
  body: unknown,
  timeoutMs: number,
  action: "搜索" | "抓取",
  extraErrors: Record<number, string> = {},
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isTimeout(error)) throw new Error(timeoutMessage(action));
    throw new Error(`${action}服务不可用：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    throw new Error(statusHint(response.status, extraErrors));
  }
  return response.json();
}

export async function deepseekSearch(
  fetchFn: typeof fetch,
  config: DeepSeekClientConfig,
  query: string,
  maxResults: number,
): Promise<WebSearchItem[]> {
  const data = (await post(
    fetchFn,
    `${config.baseUrl}/v1/tools/search`,
    config.apiKey,
    { query, count: maxResults, need_content: true, ori_question: query.slice(0, 128) },
    config.searchTimeoutMs,
    "搜索",
  )) as { results?: Record<string, unknown>[] };

  return (data.results ?? []).flatMap((item) => {
    const url = typeof item.url === "string" ? item.url : "";
    if (!url) return [];
    return [
      {
        title: typeof item.title === "string" ? item.title : "",
        url,
        snippet: typeof item.snippet === "string" ? item.snippet : "",
        summary: typeof item.summary === "string" ? item.summary : "",
        content: typeof item.content === "string" ? item.content : "",
        date: typeof item.date === "string" ? item.date : undefined,
      },
    ];
  });
}

export async function deepseekFetch(
  fetchFn: typeof fetch,
  config: DeepSeekClientConfig,
  url: string,
  maxLength: number,
): Promise<FetchResult> {
  const data = (await post(
    fetchFn,
    `${config.baseUrl}/v1/tools/fetch`,
    config.apiKey,
    { url },
    config.fetchTimeoutMs,
    "抓取",
    FETCH_ERROR_MESSAGES,
  )) as { title?: unknown; content?: unknown };

  const content = typeof data.content === "string" ? data.content : "";
  return {
    title: typeof data.title === "string" ? data.title : "",
    url,
    content: content.slice(0, maxLength),
    contentLength: content.length,
  };
}
