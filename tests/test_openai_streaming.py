# -*- coding: utf-8 -*-
"""OpenAI 兼容 Provider 的 SSE 流式拼装测试。"""

import json
import time

import pytest

from src.chat.services.ai.providers.base import GenerationConfig
from src.chat.services.ai.providers.openai_provider import OpenAICompatibleProvider


class _FakeResponse:
    def __init__(self, lines):
        self._lines = lines
        self.headers = {"content-type": "text/event-stream"}

    def raise_for_status(self):
        return None

    async def aiter_lines(self):
        for line in self._lines:
            yield line


class _FakeStream:
    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, *exc_info):
        return False


class _FakeClient:
    def __init__(self, lines):
        self._lines = lines
        self.request_body = None

    def stream(self, method, path, content=None, headers=None):
        self.request_body = json.loads(content)
        return _FakeStream(_FakeResponse(self._lines))


def _sse(payload):
    return f"data: {json.dumps(payload, ensure_ascii=False)}"


@pytest.mark.asyncio
async def test_stream_completion_accumulates_text_and_usage():
    provider = OpenAICompatibleProvider(
        api_key="test-key", base_url="https://example.test/v1"
    )
    lines = [
        ": keep-alive",
        _sse({"choices": [{"delta": {"content": "你"}}]}),
        "",
        _sse({"choices": [{"delta": {"content": "好"}}]}),
        _sse(
            {
                "choices": [{"delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 11, "completion_tokens": 2},
            }
        ),
        "data: [DONE]",
    ]

    data = await provider._stream_completion(
        client=_FakeClient(lines),
        body_bytes=b"{}",
        model_name="gemini-4-hydrogen",
        started_at=time.monotonic(),
    )

    message = data["choices"][0]["message"]
    assert message["content"] == "你好"
    assert data["choices"][0]["finish_reason"] == "stop"
    assert data["usage"] == {"prompt_tokens": 11, "completion_tokens": 2}


@pytest.mark.asyncio
async def test_stream_completion_assembles_tool_call_deltas():
    provider = OpenAICompatibleProvider(
        api_key="test-key", base_url="https://example.test/v1"
    )
    lines = [
        _sse(
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "id": "call_1",
                                    "type": "function",
                                    "function": {
                                        "name": "search",
                                        "arguments": '{"query": "',
                                    },
                                }
                            ]
                        }
                    }
                ]
            }
        ),
        _sse(
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "function": {"arguments": '类脑娘"}'},
                                }
                            ]
                        },
                        "finish_reason": "tool_calls",
                    }
                ]
            }
        ),
    ]

    data = await provider._stream_completion(
        client=_FakeClient(lines),
        body_bytes=b"{}",
        model_name="gemini-4-hydrogen",
        started_at=time.monotonic(),
    )

    call = data["choices"][0]["message"]["tool_calls"][0]
    assert call["id"] == "call_1"
    assert call["function"]["name"] == "search"
    assert json.loads(call["function"]["arguments"]) == {"query": "类脑娘"}
    assert data["choices"][0]["finish_reason"] == "tool_calls"


def test_request_body_requests_sse_stream():
    provider = OpenAICompatibleProvider(
        api_key="test-key", base_url="https://example.test/v1"
    )
    messages = [{"role": "user", "content": "hi"}]
    config = GenerationConfig()

    assert provider._build_request_body(messages, config, None, "m")["stream"] is True
    assert "stream" not in provider._build_request_body(
        messages, config, None, "m", stream=False
    )
