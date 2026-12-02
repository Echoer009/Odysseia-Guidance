# -*- coding: utf-8 -*-

import logging
from typing import Optional, Dict, List, Any
import discord
from discord.ext import commands
import re
from collections import OrderedDict
from src.chat.config import chat_config
from src.chat.config.emoji_config import EMOJI_MAPPINGS
from src.chat.utils.emoji_normalize import normalize_emojis_for_model
from src.chat.services.config_override_service import config_override_service

log = logging.getLogger(__name__)

# --- 括号表情归一化: 历史消息里 （疑惑）/(疑惑) -> <疑惑> ---
# 仅匹配括号内恰好是一个表情名(允许首尾空白)的情况,其余括号内容一律不动
_EMOTE_NAMES = [
    p.pattern.replace("\\<", "").replace("\\>", "")
    for p, _ in EMOJI_MAPPINGS
    if p.pattern.replace("\\<", "").replace("\\>", "")
]
_PAREN_EMOTE_RE = re.compile(
    r"[（(][\s　]*(" + "|".join(_EMOTE_NAMES) + r")[\s　]*[）)]"
)


def normalize_paren_emojis(text: str) -> str:
    """把括号包裹的表情名归一为占位符。括号内不是纯表情名时保持原样。"""
    if not text:
        return text
    return _PAREN_EMOTE_RE.sub(lambda m: "<" + m.group(1) + ">", text)


class ContextServiceTest:
    """上下文管理服务测试版本，用于对比新的上下文处理逻辑"""

    def __init__(self, bot: commands.Bot):
        self.bot = bot
        # 初始化一个有序字典作为LRU缓存，用于存储单条消息
        # 我们设定一个最大值，例如5000，以防止内存无限增长
        self.message_cache = OrderedDict()
        self.MAX_CACHE_SIZE = 5000
        if bot:
            log.info("ContextServiceTest 已通过构造函数设置 bot 实例。")
        else:
            log.warning("ContextServiceTest 初始化时未收到有效的 bot 实例。")

    async def get_formatted_channel_history_new(
        self,
        channel_id: int,
        user_id: int,
        guild_id: int,
        limit: Optional[int] = None,
        exclude_message_id: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """
        获取结构化的频道对话历史。
        此方法将用户的最新消息分离，以引导模型只回复最新内容。
        """
        if limit is None:
            channel_memory_cfg = await config_override_service.get_json(
                "rag.channel_memory.config", chat_config.CHANNEL_MEMORY_CONFIG
            )
            limit = int(channel_memory_cfg.get("formatted_history_limit", 35))
        if not self.bot:
            log.error("ContextServiceTest 的 bot 实例未设置，无法获取频道消息历史。")
            return []

        channel = self.bot.get_channel(channel_id)
        if not channel:
            try:
                # 作为备用方案，尝试通过API获取，这可以找到公开帖子
                channel = await self.bot.fetch_channel(channel_id)
                if isinstance(channel, (discord.abc.GuildChannel, discord.Thread)):
                    log.info(
                        f"通过 fetch_channel 成功获取到频道/帖子: {channel.name} (ID: {channel_id})"
                    )
                else:
                    log.info(f"通过 fetch_channel 成功获取到频道 (ID: {channel_id})")
            except (discord.NotFound, discord.Forbidden):
                log.warning(
                    f"无法通过 get_channel 或 fetch_channel 找到 ID 为 {channel_id} 的频道或帖子。"
                )
                return []

        # 检查是否是支持消息历史的类型
        if not isinstance(channel, (discord.TextChannel, discord.Thread)):
            log.warning(
                f"频道 ID {channel_id} 的类型为 {type(channel)}，不支持读取消息历史。"
            )
            return []

        history_parts = []
        try:
            history_messages = []

            # --- 混合读取逻辑 ---
            cached_msgs = []
            api_messages = []

            # 1. 从缓存中获取所有可用的当前频道消息
            if self.bot and self.bot.cached_messages:
                cached_msgs = [
                    m for m in self.bot.cached_messages if m.channel.id == channel_id
                ]
                # 确保缓存消息按时间从旧到新排序
                cached_msgs.sort(key=lambda m: m.created_at)

            # 2. 判断是否需要调用 API
            if len(cached_msgs) >= limit:
                # 缓存完全满足需求
                history_messages = cached_msgs[-limit:]
                log.info(
                    f"[上下文服务-Test] 缓存命中。从缓存中获取 {len(history_messages)} 条消息。API 调用: 0。"
                )
            else:
                # 缓存不足或为空，需要 API 补充
                remaining_limit = limit - len(cached_msgs)
                before_message = None
                if cached_msgs:
                    # 如果缓存中有消息，就从最老的一条消息之前开始获取
                    before_message = discord.Object(id=cached_msgs[0].id)

                log.info(
                    f"[上下文服务-Test] 缓存找到 {len(cached_msgs)} 条，需要从 API 获取 {remaining_limit} 条。"
                )

                # 从 API 获取缺失的消息
                api_messages = [
                    msg
                    async for msg in channel.history(
                        limit=remaining_limit, before=before_message
                    )
                ]
                # API 返回的是从新到旧，需要反转以匹配时间顺序
                api_messages.reverse()

                # 合并两部分消息
                history_messages = api_messages + cached_msgs
                log.info(
                    f"[上下文服务-Test] 本次获取: 缓存 {len(cached_msgs)} 条, API {len(api_messages)} 条。总计 {len(history_messages)} 条。"
                )

            # --- 新增：并发获取所有缺失的被引用消息 ---
            # 1. 收集所有在缓存中不存在的、有效的被引用消息ID
            ids_to_fetch = {
                msg.reference.message_id
                for msg in history_messages
                if msg.reference
                and msg.reference.message_id
                and msg.reference.message_id not in self.message_cache
            }

            # 2. 如果有需要获取的消息，则逐一获取
            if ids_to_fetch:
                log.info(
                    f"[单条消息缓存] 发现 {len(ids_to_fetch)} 条缺失的引用消息，开始逐一获取..."
                )
                successful_fetches = 0
                for msg_id in ids_to_fetch:
                    # 检查缓存，避免重复获取
                    if msg_id in self.message_cache:
                        continue
                    try:
                        message = await channel.fetch_message(msg_id)
                        if message:
                            self.message_cache[message.id] = message
                            successful_fetches += 1
                    except discord.NotFound:
                        log.warning(
                            f"[单条消息缓存] 找不到消息 {msg_id}，可能已被删除。"
                        )
                    except discord.Forbidden:
                        log.warning(f"[单条消息缓存] 没有权限获取消息 {msg_id}。")
                    except Exception as e:
                        log.error(
                            f"[单条消息缓存] 获取消息 {msg_id} 时发生未知错误: {e}",
                            exc_info=True,
                        )

                if successful_fetches > 0:
                    log.info(
                        f"[单条消息缓存] 获取完成: 共成功获取 {successful_fetches}/{len(ids_to_fetch)} 条消息。当前缓存大小: {len(self.message_cache)}/{self.MAX_CACHE_SIZE}。"
                    )

                # 3. 检查并清理超出容量的缓存
                while len(self.message_cache) > self.MAX_CACHE_SIZE:
                    removed_item = self.message_cache.popitem(last=False)
                    log.info(
                        f"[单条消息缓存] 清理: 缓存已满，移除最旧的消息 {removed_item[0]}。"
                    )

            # --- 处理历史消息 ---
            # 此时所有需要的被引用消息都应该在缓存中了
            for msg in history_messages:
                is_irrelevant_type = msg.type not in (
                    discord.MessageType.default,
                    discord.MessageType.reply,
                )
                if is_irrelevant_type or msg.id == exclude_message_id:
                    continue

                clean_content = self.clean_message_content(msg.content, msg.guild)
                if not clean_content and not msg.attachments:
                    continue

                reply_info = ""
                if msg.reference and msg.reference.message_id:
                    # 直接从缓存中获取，.get() 方法可以安全地处理获取失败的情况
                    ref_msg = self.message_cache.get(msg.reference.message_id)
                    if ref_msg and ref_msg.author:
                        reply_info = f"[回复 {ref_msg.author.display_name}]"

                # 强制在元信息（用户名和回复）后添加冒号，清晰地分割内容
                user_meta = f"[{msg.author.display_name}]{reply_info}"
                final_part = f"{user_meta}: {clean_content}"
                history_parts.append(final_part)

            # 构建最终的上下文列表
            final_context = []

            # 1. 将所有历史记录打包成一个 user 消息作为背景
            if history_parts:
                background_prompt = "这是本频道最近的对话记录:\n\n" + "\n\n".join(
                    history_parts
                )
                final_context.append({"role": "user", "parts": [background_prompt]})

            # 2. 添加一个确认收到历史背景的 model 回复，以维持对话轮次
            final_context.append({"role": "model", "parts": ["我已了解频道的历史对话"]})

            return final_context
        except discord.Forbidden:
            log.error(f"机器人没有权限读取频道 {channel_id} 的消息历史。")
            return []
        except Exception as e:
            log.error(f"获取并格式化频道 {channel_id} 消息历史时出错: {e}")
            return []

    def clean_message_content(
        self, content: str, guild: Optional[discord.Guild]
    ) -> str:
        """
        净化消息内容，移除或替换不适合模型处理的元素。
        """
        # 还原 Discord 为了 Markdown 显示而自动添加的转义
        content = content.replace("\\_", "_")

        content = re.sub(r"https?://cdn\.discordapp\.com\S+", "", content)
        if guild:

            def replace_mention(match):
                user_id = int(match.group(1))
                member = guild.get_member(user_id)
                return f"@{member.display_name}" if member else "@未知用户"

            content = re.sub(r"<@!?(\d+)>", replace_mention, content)
        # Discord 自定义表情统一转成 <中文占位符>/<name>（不再直接丢弃）
        content = normalize_emojis_for_model(content)
        # 归一化括号表情: （疑惑）/(疑惑) -> <疑惑> (仅括号内恰好是表情名)
        content = normalize_paren_emojis(content)
        return content.strip()


# 全局实例
# 修改：不再立即创建实例，而是等待 bot 对象被创建后再初始化
_context_service_test_instance: Optional["ContextServiceTest"] = None


def initialize_context_service_test(bot: commands.Bot):
    """
    全局初始化函数。必须在应用程序启动时调用一次。
    """
    global _context_service_test_instance
    if _context_service_test_instance is None:
        _context_service_test_instance = ContextServiceTest(bot)
        log.info("全局 ContextServiceTest 实例已成功初始化。")
    else:
        log.warning("尝试重复初始化 ContextServiceTest 实例，已跳过。")


def get_context_service() -> "ContextServiceTest":
    """
    获取 ContextServiceTest 的单例实例。
    如果实例尚未初始化，将引发 RuntimeError。
    """
    if _context_service_test_instance is None:
        raise RuntimeError(
            "ContextServiceTest 尚未初始化。请确保在应用启动时调用 initialize_context_service_test。"
        )
    return _context_service_test_instance
