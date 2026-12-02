# -*- coding: utf-8 -*-
"""
Discord 表情统一归一化。

目标（对所有进入模型输入/离开模型的文本生效的唯一规则）：
- 模型输入: 任何 Discord 自定义表情形态 (<:name:id> / <a:name:id> / __EMOJI_name__ /
  [表情: name]) 一律转成 `<中文占位符>`（已知名字时）或 `<name>`（未知名字时）。
- 模型输出: 安全网把模型可能产生的各种变体 (<:惊讶> / :jing_ya: / <表情>惊讶 / ...)
  收敛回白名单占位符，无法识别的表情类 token 直接删除，保证最终消息里
  只会出现 replace_emojis 能渲染的占位符。

反向映射全部由 emoji_config.EMOJI_MAPPINGS + FACTION_EMOJI_MAPPINGS +
各活动 emoji.json 派生，禁止在此硬编码表情名。
"""

import logging
import re
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from src.chat.config.emoji_config import EMOJI_MAPPINGS, FACTION_EMOJI_MAPPINGS
from src.chat.services.event_service import event_service

log = logging.getLogger(__name__)

# Discord 自定义表情形态: <:name:id> / <a:name:id>（id 位置为数字或残缺串 <:jing_ya:anyid>）
_BROKEN_CUSTOM_EMOJI_RE = re.compile(r"<a?:([a-zA-Z0-9_+-]{1,32}):([^<>:\s]{1,32})>")
# 图片占位符（message_processor 生成，prompt_service 织入图片用）
_IMAGE_PLACEHOLDER_RE = re.compile(r"__EMOJI_([a-zA-Z0-9_+-]{1,32})__")
# 文本描述形态
_DESC_EMOJI_RE = re.compile(r"\[表情[:：]\s*([^\[\]\s]{1,32})\]")
# 输出侧变体: <:惊讶> / <:惊讶:> / <:jing_ya> / <:jing_ya:>
_ANGLE_COLON_TOKEN_RE = re.compile(r"<:([^<>:\s]{1,12}):?>")
# 输出侧变体: <表情>惊讶 / <表情:惊讶> / <表情占位符:惊讶> / <表情：惊讶（分隔符为 > 或冒号）
_ANGLE_BIAOQING_RE = re.compile(
    r"<表情(?:占位符)?(?:[:：]\s*|>\s*)([^<>\[\]\s:：]{1,12})?\s*>?"
)
# 输出侧变体: <jing_ya>。已知表情名 → 占位符；未知 <name> 默认删除
# （外部服务器表情名，如 <Capoo22>），HTML/markup 标签除外。
# name 为表情名字符集 [A-Za-z0-9_]{2,32}，不含属性/斜杠。
_ANGLE_NAME_TOKEN_RE = re.compile(r"<([A-Za-z0-9_]{2,32})>")
# 输出侧 :shortcode:。仅当前置是 ASCII 字母/数字/下划线或 / 时阻止
# （保护 12:30:45、URL）；CJK/标点后必须识别（修复 好害羞:shy: 类变体）。
_SHORTCODE_RE = re.compile(r"(?<![A-Za-z0-9_/])(:[a-zA-Z0-9_+-]{2,32}:)(?![A-Za-z0-9_])")
# 输出侧: <中文> 形态占位符（1-6 个汉字/数字）
_CJK_PLACEHOLDER_RE = re.compile(r"<([\u4e00-\u9fff][\u4e00-\u9fff0-9]{0,5})>")

# ---------------------------------------------------------------------------
# Unicode emoji 删除策略（仅删"图形"字符，保留中文排版与颜文字常用符号）。
# 依据真实语料（replies.jsonl / ab_replies_glm_pre.jsonl）中出现的字符校准：
# 删: U+1F000-1FBFF 全部增补图形区(含国旗/肤色/ZWJ 序列各字符/🃏/🎵emoji音符)、
#     U+2600-2604/2607-265F/2670-26FF（☀⚠⚡⚫⚪及黄道/性别符号；保留 ☆★ 和
#     U+2660-266F 扑克/音乐文本符号 ♠♡♪♫♬）、
#     dingbats 中的图形符号（✂✈✉✊-✒✅✨❌❤➕➖➗➡ 等）、
#     ⬛⬜⭐⭕、⌚⌛⏩-⏳、‼⁉、ℹ、Ⓜ、VS16(FE0F)、ZWJ(200D)、组合键帽(20E3)。
# 留: 全部 CJK 标点（，。！？～…〰〽等）、几何图形区 25A0-25FF（△▽ 等颜文字用）、
#     箭头 2190-21FF/2900+（→⬆ 等）、⌒、✓✗、✦✧、✿❀、❨-❿ 装饰括号/带圈数字、
#     ➔➤ 等文本箭头、♠♥♦♣♪♫♬☆★、©®™。
_EMOJI_CHAR_CLASS = (
    "\U0001F000-\U0001FBFF"
    "\u2600-\u2604\u2607-\u265F\u2670-\u26FF"
    "\u2700-\u2712\u2714-\u2716\u2718-\u2725\u2728-\u273E\u2741-\u2764"
    "\u2795-\u2797\u27A1"
    "\u2B1A\u2B1B\u2B50\u2B55"
    "\u231A\u231B\u23E9-\u23F3"
    "\u203C\u2049\u2139\u24C2"
    "\u20E3\uFE0F\u200D"
)
_UNICODE_EMOJI_RE = re.compile(f"[{_EMOJI_CHAR_CLASS}]")
_KEYCAP_SEQUENCE_RE = re.compile(r"[0-9#*]\uFE0F?\u20E3")

# ---------------------------------------------------------------------------
# 输出安全网中必须原样保留的片段：代码块/行内代码、URL、Discord 时间戳
_PROTECT_PATTERNS = (
    re.compile(r"```+[\s\S]*?(?:```+|$)"),  # 代码块（含未闭合的）
    re.compile(r"``[^`\n]*``"),  # 双反引号行内代码（字面反引号），需在单反引号之前
    re.compile(r"`[^`\n]*`"),  # 行内代码
    re.compile(r"<https?://[^>\s]+>"),  # <链接>
    re.compile(r"https?://[^\s<>]+"),  # 裸链接
    re.compile(r"<t:\d+:[tTdDfFR]>"),  # Discord 时间戳
)
_PROTECT_TOKEN = "\ue000{index}\ue001"
# 删除标记（PUA）：标记删除点，收尾时只在删除点附近清理空格
_DELETE_MARK = "\ue003"

# 常见 HTML/markup 标签名（大小写不敏感）：未知 <name> 删除时的白名单
_HTML_TAG_NAMES = frozenset(
    {
        "details", "summary", "br", "hr", "b", "i", "u", "s", "p", "code",
        "pre", "sub", "sup", "span", "div", "img", "a", "ul", "ol", "li",
        "table", "tr", "td", "th", "blockquote",
    }
)


def _placeholder_of(pattern: re.Pattern) -> str:
    """从 EMOJI_MAPPINGS 的正则（形如 \\<微笑\\>）提取占位符文本（微笑）。"""
    return pattern.pattern.replace("\\<", "").replace("\\>", "")


def _iter_all_mappings() -> Iterable[Tuple[re.Pattern, List[str]]]:
    """按优先级顺序产出：默认包 → 各活动硬编码包 → 各活动 emoji.json 覆盖。"""
    yield from EMOJI_MAPPINGS
    for event_id, factions in FACTION_EMOJI_MAPPINGS.items():
        for faction_mappings in factions.values():
            yield from faction_mappings
        # emoji.json 中的活动配置（结构同构，配置覆盖同名占位符）
        try:
            configured = event_service.get_faction_emoji_mappings(event_id)
        except Exception as e:  # pragma: no cover - 防御性
            log.warning(f"读取活动 {event_id} 的 emoji.json 映射失败: {e}")
            continue
        for faction_mappings in configured.values():
            yield from faction_mappings


_NAME_TO_PLACEHOLDER: Dict[str, str] = {}
_ID_TO_PLACEHOLDER: Dict[str, str] = {}
_ALL_PLACEHOLDERS: Set[str] = set()
_BASE_PLACEHOLDERS: Set[str] = set()


def _build_reverse_maps() -> None:
    for pattern, replacements in _iter_all_mappings():
        placeholder = _placeholder_of(pattern)
        _ALL_PLACEHOLDERS.add(placeholder)
        for replacement in replacements or []:
            m = re.match(r"^<a?:([a-zA-Z0-9_+-]{1,32}):(\d{1,20})>$", replacement)
            if not m:
                continue
            name, emoji_id = m.group(1), m.group(2)
            existing = _NAME_TO_PLACEHOLDER.get(name)
            if existing is not None and existing != placeholder:
                # 同名表情被多个占位符复用（如 ji_dong_wolf 同时对应 激动/开心），先到先得
                log.debug(
                    f"表情名 '{name}' 同时映射到 '{existing}' 和 '{placeholder}'，保留先到的 '{existing}'。"
                )
            else:
                _NAME_TO_PLACEHOLDER[name] = placeholder
            _ID_TO_PLACEHOLDER.setdefault(emoji_id, placeholder)


_build_reverse_maps()
for _p, _ in EMOJI_MAPPINGS:
    _BASE_PLACEHOLDERS.add(_placeholder_of(_p))


def emoji_name_to_placeholder(name: str) -> Optional[str]:
    """已知的表情名（拼音/英文）→ 中文占位符；未知返回 None。"""
    return _NAME_TO_PLACEHOLDER.get(name)


def _lookup(name: str, emoji_id: Optional[str] = None) -> Optional[str]:
    """id 优先（Discord 改名不改 id），其次按名字。"""
    if emoji_id:
        placeholder = _ID_TO_PLACEHOLDER.get(emoji_id)
        if placeholder:
            return placeholder
    return _NAME_TO_PLACEHOLDER.get(name)


def normalize_emojis_for_model(
    text: Optional[str], *, keep_image_placeholders: bool = False
) -> Optional[str]:
    """
    输入侧归一化：把一切 Discord 自定义表情形态统一为 `<中文>`（已知）/ `<name>`（未知）。

    keep_image_placeholders=True 时保留 __EMOJI_name__ 不动
    （当前消息的图片织入流程依赖该占位符，织入时会转成 `<中文>` 文本 token + 图片）。
    """
    if not text:
        return text

    def _token(name: str, emoji_id: Optional[str] = None) -> str:
        placeholder = _lookup(name, emoji_id)
        return f"<{placeholder or name}>"

    # <:name:id> / <a:name:id>（含残缺形态 <:jing_ya:anyid>，id 为数字时按 id 优先反查）
    text = _BROKEN_CUSTOM_EMOJI_RE.sub(
        lambda m: _token(m.group(1), m.group(2) if m.group(2).isdigit() else None),
        text,
    )
    # [表情: name]
    text = _DESC_EMOJI_RE.sub(lambda m: _token(m.group(1)), text)
    if not keep_image_placeholders:
        # __EMOJI_name__
        text = _IMAGE_PLACEHOLDER_RE.sub(
            lambda m: _token(m.group(1)), text
        )
    return text


def normalize_emoji_values(obj: Any) -> Any:
    """递归归一化工具结果中的所有字符串（dict/list/str），供模型输入前使用。"""
    if isinstance(obj, str):
        return normalize_emojis_for_model(obj)
    if isinstance(obj, dict):
        return {k: normalize_emoji_values(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        seq = [normalize_emoji_values(v) for v in obj]
        return type(obj)(seq) if isinstance(obj, tuple) else seq
    return obj


def _active_faction_placeholders() -> Set[str]:
    """当前活动/派系可渲染的占位符集合（无活动时为空）。"""
    from src.chat.utils.prompt_utils import _get_faction_emoji_map

    faction_info = event_service.get_selected_faction_info()
    if not faction_info:
        return set()
    event_id = faction_info.get("event_id")
    faction_id = faction_info.get("faction_id")
    if not event_id or not faction_id:
        return set()
    try:
        return {
            _placeholder_of(pattern)
            for pattern, _ in _get_faction_emoji_map(event_id, faction_id)
        }
    except Exception as e:  # pragma: no cover - 防御性
        log.warning(f"获取当前派系表情占位符失败: {e}")
        return set()


_PROTECTED: List[str] = []


def _protect(text: str) -> str:
    _PROTECTED.clear()

    def _stash(m: re.Match) -> str:
        _PROTECTED.append(m.group(0))
        return _PROTECT_TOKEN.format(index=len(_PROTECTED) - 1)

    for pattern in _PROTECT_PATTERNS:
        text = pattern.sub(_stash, text)
    return text


def _restore(text: str) -> str:
    for index, chunk in enumerate(_PROTECTED):
        text = text.replace(_PROTECT_TOKEN.format(index=index), chunk)
    return text


def sanitize_emojis_for_discord(text: str) -> str:
    """
    输出侧安全网（在 replace_emojis 之前调用）：

    1. 可识别变体 → 白名单占位符：
       <:惊讶> <:惊讶:> <表情>惊讶 [表情:惊讶] <jing_ya> :jing_ya:
       <:jing_ya:anyid> <:tou_xiao:1425170902370484304>（按 id/名反查）
    2. 删除无法渲染的表情类 token：
       未知自定义表情标签 <a?:x:id>、未知 :shortcode:、非白名单 <中文>（如 <难过>）、
       未知 <name>（外部服务器表情名，如 <Capoo22>；HTML/markup 标签及有 </name>
       闭合配对的标记保留）、<表情> 残留、全部 Unicode emoji 图形字符。
    3. 不碰: @提及/#频道、<t:时间戳>、URL、代码块/行内代码、markdown、||剧透||、
       颜文字、CJK 标点、☆★♪♫♬♠♥♦♣✓✗、箭头/几何图形等文本符号。
    4. 收敛删除遗留的连续空格。
    """
    if not text:
        return text

    renderable = _BASE_PLACEHOLDERS | _active_faction_placeholders()
    text = _protect(text)

    # 1. 自定义表情标签（含 id / 残缺 id / 已知名）→ 占位符；未知 → 删除
    def _tag_repl(m: re.Match) -> str:
        placeholder = _lookup(m.group(1), m.group(2) if m.group(2).isdigit() else None)
        return f"<{placeholder}>" if placeholder else _DELETE_MARK

    text = _BROKEN_CUSTOM_EMOJI_RE.sub(_tag_repl, text)

    # 2. <:惊讶> / <:惊讶:> / <:jing_ya> / <:jing_ya:>
    def _angle_colon_repl(m: re.Match) -> str:
        token = m.group(1)
        if token in _ALL_PLACEHOLDERS:
            return f"<{token}>"
        placeholder = _NAME_TO_PLACEHOLDER.get(token)
        return f"<{placeholder}>" if placeholder else _DELETE_MARK

    text = _ANGLE_COLON_TOKEN_RE.sub(_angle_colon_repl, text)

    # 2.5 <jing_ya>（精确已知名）→ 占位符；未知 <name>：HTML/markup 标签或
    #     存在配对 </name> 闭合标签的原样保留，其余（外部服务器表情名）删除
    def _angle_name_repl(m: re.Match) -> str:
        name = m.group(1)
        placeholder = _NAME_TO_PLACEHOLDER.get(name)
        if placeholder:
            return f"<{placeholder}>"
        if name.lower() in _HTML_TAG_NAMES or f"</{name}>" in text:
            return m.group(0)
        return _DELETE_MARK

    text = _ANGLE_NAME_TOKEN_RE.sub(_angle_name_repl, text)

    # __EMOJI_name__：已知 → 占位符；未知 → 删除
    def _img_ph_repl(m: re.Match) -> str:
        placeholder = _NAME_TO_PLACEHOLDER.get(m.group(1))
        return f"<{placeholder}>" if placeholder else _DELETE_MARK

    text = _IMAGE_PLACEHOLDER_RE.sub(_img_ph_repl, text)

    # 3. <表情>惊讶 / <表情:jing_ya>；仅当后缀可识别时转占位符，否则只删标记、保留原文本
    def _biaoqing_repl(m: re.Match) -> str:
        token = m.group(1)
        if not token:
            return _DELETE_MARK
        if token in _ALL_PLACEHOLDERS:
            return f"<{token}>"
        placeholder = _NAME_TO_PLACEHOLDER.get(token)
        return f"<{placeholder}>" if placeholder else token

    text = _ANGLE_BIAOQING_RE.sub(_biaoqing_repl, text)

    # 4. [表情: x]
    def _desc_repl(m: re.Match) -> str:
        token = m.group(1)
        if token in _ALL_PLACEHOLDERS:
            return f"<{token}>"
        placeholder = _NAME_TO_PLACEHOLDER.get(token)
        return f"<{placeholder}>" if placeholder else _DELETE_MARK

    text = _DESC_EMOJI_RE.sub(_desc_repl, text)

    # 5. :shortcode:（已知 → 占位符；未知 → 删除）
    def _shortcode_repl(m: re.Match) -> str:
        name = m.group(1)[1:-1]
        placeholder = _NAME_TO_PLACEHOLDER.get(name)
        return f"<{placeholder}>" if placeholder else _DELETE_MARK

    text = _SHORTCODE_RE.sub(_shortcode_repl, text)

    # 6. 非白名单 <中文> 占位符（如 <难过>）→ 删除；活动期间当前派系可渲染的保留
    def _cjk_repl(m: re.Match) -> str:
        return m.group(0) if m.group(1) in renderable else _DELETE_MARK

    text = _CJK_PLACEHOLDER_RE.sub(_cjk_repl, text)

    # 7. Unicode emoji 图形字符
    text = _KEYCAP_SEQUENCE_RE.sub(_DELETE_MARK, text)
    text = _UNICODE_EMOJI_RE.sub(_DELETE_MARK, text)

    # 8. 只在删除点附近收敛空格：两侧均有空格保留一个，否则连同至多一个前导空格移除。
    #    不做全局空格压缩，避免破坏 markdown 缩进（列表/代码块对齐）。
    text = re.sub(r"(?:[ \t]*\ue003){2,}", "\ue003", text)
    text = re.sub(r" \ue003 ", " ", text)
    text = re.sub(r"[ \t]?\ue003", "", text)

    return _restore(text)
