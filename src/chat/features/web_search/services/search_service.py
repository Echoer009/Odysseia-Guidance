# -*- coding: utf-8 -*-
"""
联网服务 - DeepSeek Search & Fetch API

- Search 接口按 query 搜索网页，正文随结果内联返回（need_content=true）
- Fetch 接口抓取单个网页，以 Markdown 文本返回页面内容

文档: https://api-docs.deepseek.com/zh-cn/guides/search/
计费: 仅成功请求计费（Search 需 results 非空，Fetch 需返回正文）
"""

import logging
from dataclasses import dataclass, field
from typing import List, Optional

import httpx

from src.chat.config.chat_config import WEB_SEARCH_CONFIG

log = logging.getLogger(__name__)


@dataclass
class SearchResult:
    title: str
    url: str
    snippet: str = ""
    summary: str = ""
    content: str = ""
    site_name: Optional[str] = None
    date: Optional[str] = None
    authority: int = -1
    rerank_score: float = 0.0
    engine: str = "deepseek"
    score: float = 0.0
    category: str = "general"


@dataclass
class SearchResponse:
    results: List[SearchResult] = field(default_factory=list)
    total_results: int = 0
    query: str = ""
    error: Optional[str] = None


@dataclass
class FetchResult:
    title: str
    url: str
    content: str
    content_length: int
    success: bool
    error: Optional[str] = None


# HTTP 状态码 → 用户可读提示（Search 与 Fetch 共用的部分）
_COMMON_ERROR_MESSAGES = {
    401: "搜索服务鉴权失败，请检查 API Key",
    402: "搜索服务账号余额不足，请充值",
    429: "搜索服务请求过于频繁，请稍后再试",
}

_FETCH_ERROR_MESSAGES = {
    403: "目标页面拒绝访问",
    404: "未能获取网页内容（URL 不可用、被站点拦截或无正文）",
}


class DeepSeekWebSearchService:
    """通过 DeepSeek Search & Fetch API 提供联网搜索与网页抓取"""

    def __init__(self, base_url: str, api_key: str):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self._client: Optional[httpx.AsyncClient] = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(timeout=WEB_SEARCH_CONFIG["TIMEOUT"])
        return self._client

    def _headers(self) -> dict:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    @staticmethod
    def _status_hint(status: int, extra: Optional[dict] = None) -> str:
        if status in _COMMON_ERROR_MESSAGES:
            return _COMMON_ERROR_MESSAGES[status]
        if status >= 500:
            return "搜索服务暂时不可用，请稍后再试"
        if extra and status in extra:
            return extra[status]
        return f"请求失败 (HTTP {status})"

    async def search(
        self,
        query: str,
        max_results: int = 5,
        ori_question: Optional[str] = None,
    ) -> SearchResponse:
        """按 query 搜索网页，正文随结果返回（need_content=true）"""
        if not self.api_key:
            return SearchResponse(
                query=query, error="未配置搜索 API Key (DEEPSEEK_SEARCH_API_KEY)"
            )

        body = {"query": query, "count": max_results, "need_content": True}
        if ori_question:
            body["ori_question"] = ori_question[:128]

        try:
            client = self._get_client()
            resp = await client.post(
                f"{self.base_url}/v1/tools/search",
                json=body,
                headers=self._headers(),
            )
            resp.raise_for_status()
            data = resp.json()
        except httpx.TimeoutException:
            log.warning(f"DeepSeek 搜索超时: query='{query}'")
            return SearchResponse(query=query, error="搜索超时，请稍后再试")
        except httpx.HTTPStatusError as e:
            status = e.response.status_code
            log.error(f"DeepSeek 搜索 HTTP 错误: {status}")
            return SearchResponse(
                query=query, error=self._status_hint(status)
            )
        except Exception as e:
            log.error(f"DeepSeek 搜索异常: {e}", exc_info=True)
            return SearchResponse(query=query, error=f"搜索服务不可用: {e}")

        results = []
        for item in data.get("results", []):
            url = item.get("url", "")
            if not url:
                continue
            results.append(
                SearchResult(
                    title=item.get("title", ""),
                    url=url,
                    snippet=item.get("snippet", ""),
                    summary=item.get("summary", ""),
                    content=item.get("content", ""),
                    site_name=item.get("site_name"),
                    date=item.get("date"),
                    authority=item.get("authority", -1),
                    rerank_score=item.get("rerank_score", 0.0),
                    score=item.get("rerank_score", 0.0),
                )
            )

        log.info(
            f"DeepSeek 搜索完成: query='{query}', 返回 {len(results)} 条"
        )
        return SearchResponse(
            results=results,
            total_results=len(results),
            query=query,
        )

    async def fetch(self, url: str, max_length: int = 5000) -> FetchResult:
        """抓取单个网页，返回 Markdown 正文（Fetch 接口）"""
        if not self.api_key:
            return FetchResult(
                title="",
                url=url,
                content="",
                content_length=0,
                success=False,
                error="未配置搜索 API Key (DEEPSEEK_SEARCH_API_KEY)",
            )

        try:
            client = self._get_client()
            resp = await client.post(
                f"{self.base_url}/v1/tools/fetch",
                json={"url": url},
                headers=self._headers(),
                timeout=WEB_SEARCH_CONFIG["FETCH_TIMEOUT"],
            )
            resp.raise_for_status()
            data = resp.json()
        except httpx.TimeoutException:
            log.warning(f"DeepSeek 抓取超时: url={url}")
            return FetchResult(
                title="",
                url=url,
                content="",
                content_length=0,
                success=False,
                error="抓取超时，请稍后再试",
            )
        except httpx.HTTPStatusError as e:
            status = e.response.status_code
            log.error(f"DeepSeek 抓取 HTTP 错误: {status}, url={url}")
            return FetchResult(
                title="",
                url=url,
                content="",
                content_length=0,
                success=False,
                error=self._status_hint(status, _FETCH_ERROR_MESSAGES),
            )
        except Exception as e:
            log.error(f"DeepSeek 抓取异常: {e}, url={url}", exc_info=True)
            return FetchResult(
                title="",
                url=url,
                content="",
                content_length=0,
                success=False,
                error=f"抓取服务不可用: {e}",
            )

        content = data.get("content", "")
        log.info(
            f"DeepSeek 抓取完成: url={url}, 正文 {len(content)} 字符"
        )
        return FetchResult(
            title=data.get("title", ""),
            url=url,
            content=content[:max_length],
            content_length=len(content),
            success=True,
        )

    async def close(self):
        if self._client and not self._client.is_closed:
            await self._client.aclose()
            self._client = None


web_search_service = DeepSeekWebSearchService(
    base_url=WEB_SEARCH_CONFIG["SEARCH_API_BASE"],
    api_key=WEB_SEARCH_CONFIG["SEARCH_API_KEY"],
)
