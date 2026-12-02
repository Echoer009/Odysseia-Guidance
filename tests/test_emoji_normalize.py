# -*- coding: utf-8 -*-
"""emoji_normalize：输入归一化 + 输出安全网的聚焦测试。"""

import pytest

from src.chat.utils.emoji_normalize import (
    _ALL_PLACEHOLDERS,
    _BASE_PLACEHOLDERS,
    _ID_TO_PLACEHOLDER,
    _NAME_TO_PLACEHOLDER,
    normalize_emoji_values,
    normalize_emojis_for_model,
    sanitize_emojis_for_discord,
)


# ---------------------------------------------------------------------------
# 反向映射由配置派生
# ---------------------------------------------------------------------------


class TestReverseMaps:
    def test_maps_derived_from_config(self):
        assert _NAME_TO_PLACEHOLDER["jing_ya"] == "惊讶"
        assert _NAME_TO_PLACEHOLDER["tou_xiao"] == "偷笑"
        assert _NAME_TO_PLACEHOLDER["shy"] == "害羞"
        assert _NAME_TO_PLACEHOLDER["bi_xin"] == "比心"
        # 活动包（万圣节幽灵派）的拼音名也能反查
        assert _NAME_TO_PLACEHOLDER["hai_xiu"] == "害羞"
        # 不同名字可以指向同一占位符
        assert _NAME_TO_PLACEHOLDER["kai_xin"] == "开心"
        assert _NAME_TO_PLACEHOLDER["kai_xin_default"] == "开心"

    def test_id_map(self):
        assert _ID_TO_PLACEHOLDER["1496076132527902720"] == "惊讶"
        assert _ID_TO_PLACEHOLDER["1425170902370484304"] == "偷笑"

    def test_placeholders_are_superset_of_base(self):
        assert _BASE_PLACEHOLDERS <= _ALL_PLACEHOLDERS
        assert "微笑" in _BASE_PLACEHOLDERS
        # 活动专属占位符在全集里但不在基础白名单里
        assert "害怕" in _ALL_PLACEHOLDERS
        assert "害怕" not in _BASE_PLACEHOLDERS


# ---------------------------------------------------------------------------
# 输入归一化 normalize_emojis_for_model
# ---------------------------------------------------------------------------


class TestNormalizeForModel:
    def test_raw_custom_tags(self):
        assert (
            normalize_emojis_for_model("看<:jing_ya:1496076132527902720>和<a:tou_xiao:1425170902370484304>")
            == "看<惊讶>和<偷笑>"
        )

    def test_unknown_name_kept_as_name(self):
        assert normalize_emojis_for_model("<:foo:123456789>") == "<foo>"

    def test_image_placeholder(self):
        assert normalize_emojis_for_model("a __EMOJI_shy__ b") == "a <害羞> b"
        assert normalize_emojis_for_model("a __EMOJI_whatever__ b") == "a <whatever> b"

    def test_image_placeholder_keep_mode(self):
        # 当前消息的织入流程依赖 __EMOJI_x__ 占位符
        assert (
            normalize_emojis_for_model("a __EMOJI_shy__ b", keep_image_placeholders=True)
            == "a __EMOJI_shy__ b"
        )
        # keep 模式下其余形态仍然归一
        assert (
            normalize_emojis_for_model("a __EMOJI_shy__ <:jing_ya:1> b", keep_image_placeholders=True)
            == "a __EMOJI_shy__ <惊讶> b"
        )

    def test_desc_forms(self):
        assert normalize_emojis_for_model("[表情: bi_xin]") == "<比心>"
        assert normalize_emojis_for_model("[表情:惊讶]") == "<惊讶>"
        assert normalize_emojis_for_model("[表情： jing_ya]") == "<惊讶>"
        assert normalize_emojis_for_model("[表情: nope]") == "<nope>"

    def test_id_priority_over_name(self):
        # 名字对不上但 id 是已知的（模型拼错名/服务器改名），按 id 反查
        assert normalize_emojis_for_model("<:smirk:1425170954052440074>") == "<吃瓜>"

    def test_empty_and_none(self):
        assert normalize_emojis_for_model("") == ""
        assert normalize_emojis_for_model(None) is None

    def test_normalize_emoji_values_recursive(self):
        assert normalize_emoji_values(
            {"results": [{"content": "<:tou_xiao:1425170902370484304>"}, 3, None]}
        ) == {"results": [{"content": "<偷笑>"}, 3, None]}


# ---------------------------------------------------------------------------
# 输出安全网 sanitize_emojis_for_discord
# ---------------------------------------------------------------------------


class TestSanitizeVariantsToPlaceholder:
    @pytest.mark.parametrize(
        "bad,good",
        [
            ("<:惊讶>", "<惊讶>"),
            ("<:惊讶:>", "<惊讶>"),
            ("<表情>吃瓜", "<吃瓜>"),
            ("<表情:惊讶>", "<惊讶>"),
            ("[表情:惊讶]", "<惊讶>"),
            ("[表情: jing_ya]", "<惊讶>"),
            ("<jing_ya>", "<惊讶>"),
            (":jing_ya:", "<惊讶>"),
            (":shy:", "<害羞>"),
            (":bi_xin:", "<比心>"),
            ("<:jing_ya:anyid>", "<惊讶>"),
            ("<:tou_xiao:1425170902370484304>", "<偷笑>"),
            ("<a:tou_xiao:1425170902370484304>", "<偷笑>"),
            ("<:smirk:1425170954052440074>", "<吃瓜>"),  # id 优先
            ("x __EMOJI_shy__ y", "x <害羞> y"),
            ("<惊讶>", "<惊讶>"),  # 白名单占位符原样保留
            ("<思考>", "<思考>"),  # 基础包可渲染（ping_jing）
        ],
    )
    def test_variant_maps_to_whitelist(self, bad, good):
        assert sanitize_emojis_for_discord(bad) == good


class TestSanitizeDeletions:
    @pytest.mark.parametrize(
        "bad,good",
        [
            ("<:gui_face>", ""),  # 未知名残缺标签
            ("<a:whatever:123456789>", ""),  # 未知自定义表情
            (":surprise:", ""),  # 未知 shortcode
            (":-1:", ""),  # 未知 shortcode
            ("<难过>", ""),  # 非白名单中文占位符
            ("<驚訝>", ""),  # 繁体非白名单
            ("<表情>", ""),  # 裸 <表情> 残留
            ("好笑😭哈哈✨", "好笑哈哈"),
            ("⚠️注意", "注意"),
            ("✅完成", "完成"),
            ("1️⃣一键", "一键"),  # 键帽序列整体删除
            ("👨‍👩‍👧家人", "家人"),  # ZWJ 序列
            ("👍🏽好的", "好的"),  # 肤色修饰符
        ],
    )
    def test_unknown_emoji_deleted(self, bad, good):
        assert sanitize_emojis_for_discord(bad) == good

    def test_biaoqing_marker_deleted_but_text_kept(self):
        # 后缀不是表情名时只删 <表情> 标记，绝不吞正文
        assert sanitize_emojis_for_discord("<表情>是什么") == "是什么"

    @pytest.mark.parametrize(
        "bad,good",
        [
            ("好害羞:shy:", "好害羞<害羞>"),  # CJK 紧邻 shortcode（线上实况）
            ("我收下啦～:bi_xin:", "我收下啦～<比心>"),  # 全角标点后
            (":shy:的", "<害羞>的"),  # 尾部紧邻 CJK
            ("时间 12:30:45 不动", "时间 12:30:45 不动"),  # ASCII 数字仍受保护
        ],
    )
    def test_shortcode_adjacent_cjk(self, bad, good):
        assert sanitize_emojis_for_discord(bad) == good

    @pytest.mark.parametrize(
        "bad,good",
        [
            ("好可爱<Capoo22>", "好可爱"),  # 外部服务器表情名 → 删除
            ("跳个舞<catdance>", "跳个舞"),
            ("前 <Capoo22> 后", "前 后"),
            ("<Details>大小写不敏感</Details>", "<Details>大小写不敏感</Details>"),
            ('<div class="x">带属性的标签不匹配</div>', '<div class="x">带属性的标签不匹配</div>'),
            ("<color>未知但有闭合配对的标记保留</color>", "<color>未知但有闭合配对的标记保留</color>"),
        ],
    )
    def test_unknown_angle_name_deleted_unless_markup(self, bad, good):
        assert sanitize_emojis_for_discord(bad) == good

    def test_space_collapse_only_at_deletions(self):
        assert sanitize_emojis_for_discord("前 <:nope:1> 后") == "前 后"
        assert sanitize_emojis_for_discord("好 😭 笑") == "好 笑"
        assert sanitize_emojis_for_discord("A 😭😭 B") == "A B"
        # 没有删除时绝不压缩既有空格（markdown 缩进不受影响）
        assert sanitize_emojis_for_discord("a  b") == "a  b"
        assert sanitize_emojis_for_discord("1.  **日更**\n*   列表") == "1.  **日更**\n*   列表"
        assert sanitize_emojis_for_discord("```json\n  \"a\": 1\n```") == '```json\n  "a": 1\n```'


class TestSanitizeGuards:
    """不得误伤的非表情内容。"""

    @pytest.mark.parametrize(
        "text",
        [
            "提到 <@123456789012345678> 和 <@&998877665544332211> 频道 <#987654321098765432>",
            "时间 <t:1780212345:R> 与 <t:1780212345:F>",
            "看 https://example.com/a:b:c 和 <https://cdn.discordapp.com/emojis/1.png>",
            "<details><summary>标题</summary>正文</details>",
            "<UpdateVariable>affection+1</UpdateVariable>",
            "||剧透内容|| 和 **加粗** *斜体*",
            "（疑惑）(开心) 括号内容",
            "(´・ω・`)颜文字 ╮(╯▽╰)╭",
            "星星☆★♪♫♬♠♥♦♣✓✗保留",
            "箭头 →←↑↓⬆⬇ 保留",
            "CJK标点，。！？、～…「」『』全部保留",
            "©®™ 版权符号",
            "café 中文混排 ｗｗｗ",
        ],
    )
    def test_no_false_positives(self, text):
        assert sanitize_emojis_for_discord(text) == text

    def test_code_spans_untouched(self):
        text = "代码 `:tou_xiao:` 和 ```python\nx = :shy:\n``` 结束"
        assert sanitize_emojis_for_discord(text) == text

    def test_double_backtick_span_untouched(self):
        # ``<think>`` 是字面反引号包裹的行内代码，不得当作外部表情删除
        text = "思考标签没闭合（比如 ``<think>`` 只开了头没结尾）会吞正文"
        assert sanitize_emojis_for_discord(text) == text

    def test_url_with_shortcode_lookalike(self):
        assert (
            sanitize_emojis_for_discord("见 https://example.com/:shy:/path")
            == "见 https://example.com/:shy:/path"
        )

    def test_mention_adjacent_to_emoji(self):
        assert (
            sanitize_emojis_for_discord("<@123> :tou_xiao: 你好")
            == "<@123> <偷笑> 你好"
        )

    def test_plain_text_without_emoji_unchanged(self):
        text = "今天天气不错，出去走走吧～"
        assert sanitize_emojis_for_discord(text) == text


class TestSanitizeFactionPlaceholders:
    def test_faction_placeholder_deleted_without_event(self, monkeypatch):
        # 默认无活动：活动专属占位符不可渲染 → 删除
        from src.chat.utils import emoji_normalize

        monkeypatch.setattr(
            emoji_normalize.event_service, "get_selected_faction_info", lambda: None
        )
        assert sanitize_emojis_for_discord("<害怕>") == ""

    def test_faction_placeholder_kept_with_active_faction(self, monkeypatch):
        from src.chat.utils import emoji_normalize

        monkeypatch.setattr(
            emoji_normalize.event_service,
            "get_selected_faction_info",
            lambda: {"event_id": "halloween_2025", "faction_id": "ghost"},
        )
        assert sanitize_emojis_for_discord("<害怕>") == "<害怕>"
