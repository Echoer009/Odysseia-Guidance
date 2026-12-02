# -*- coding: utf-8 -*-

import discord
import logging
from typing import List, Dict, Any, Optional, Tuple
import re
import asyncio
import aiohttp
import io
from PIL import Image

from src import config
from src.config import BOT_NAME
from src.chat.config import chat_config
from src.chat.services.config_override_service import config_override_service
from src.chat.utils.emoji_normalize import normalize_emojis_for_model
from src.chat.utils.database import chat_db_manager

_ATTACHMENT_IMAGE_MAX_BYTES = 1 * 1024 * 1024
_ATTACHMENT_COMPRESS_MAX_DIMENSION = 1024
_ATTACHMENT_COMPRESS_QUALITY = 75

log = logging.getLogger(__name__)

# 定义一个正则表达式来匹配自定义表情
# <a:emoji_name:emoji_id> (动态) 或 <:emoji_name:emoji_id> (静态)
EMOJI_REGEX = re.compile(r"<a?:(\w+):(\d+)>")

# FakeNitro sticker link format:
# [name](https://media.discordapp.net/stickers/ID.ext?...) or bare sticker URL.
FAKENITRO_STICKER_REGEX = re.compile(
    r"\[([^\]]+)\]\((https://media\.discordapp\.net/stickers/(\d+)\.(?:png|gif|webp)(?:\?[^\)]*)?)\)"
    r"|(https://media\.discordapp\.net/stickers/(\d+)\.(?:png|gif|webp)(?:\?[^\s<>\)]*)?)"
)

# FakeNitro emoji link format:
# [name](https://cdn.discordapp.com/emojis/ID.ext?...) or bare emoji URL.
FAKENITRO_EMOJI_REGEX = re.compile(
    r"\[([^\]]+)\]\((https://cdn\.discordapp\.com/emojis/(\d+)\.(?:png|gif|webp)(?:\?[^\)]*)?)\)"
    r"|(https://cdn\.discordapp\.com/emojis/(\d+)\.(?:png|gif|webp)(?:\?[^\s<>\)]*)?)"
)


def detect_bot_location(channel: Any) -> Dict[str, Any]:
    """
    通用的bot位置检测函数，用于检测bot当前所在的频道或帖子。

    Args:
        channel: Discord的channel对象（可能是TextChannel或Thread）

    Returns:
        Dict[str, Any]: 包含位置信息的字典：
            - location_type: "thread" | "channel" - 位置类型
            - location_id: int - 当前位置的ID（频道ID或帖子ID）
            - thread_id: int | None - 如果是帖子，返回帖子ID；否则为None
            - parent_channel_id: int | None - 如果是帖子，返回父频道ID；否则为None
            - is_thread: bool - 是否在帖子中
    """
    import discord

    if isinstance(channel, discord.Thread):
        return {
            "location_type": "thread",
            "location_id": channel.id,
            "thread_id": channel.id,
            "parent_channel_id": channel.parent_id,
            "is_thread": True,
        }
    elif isinstance(channel, discord.TextChannel):
        return {
            "location_type": "channel",
            "location_id": channel.id,
            "thread_id": None,
            "parent_channel_id": None,
            "is_thread": False,
        }
    else:
        # 处理未知类型的情况
        return {
            "location_type": "unknown",
            "location_id": getattr(channel, "id", None),
            "thread_id": None,
            "parent_channel_id": None,
            "is_thread": False,
        }


class MessageProcessor:
    """
    负责处理和解析 discord.Message 对象，提取用于 AI 对话所需的信息。
    """

    def _get_gif_size_limit_bytes(self, source: str = "generic") -> int:
        image_cfg = chat_config.IMAGE_PROCESSING_CONFIG
        if source == "emoji":
            max_mb = float(image_cfg.get("MAX_ANIMATED_EMOJI_SIZE_MB", 2))
        else:
            max_mb = float(image_cfg.get("MAX_GIF_SIZE_MB", 8))
        return int(max_mb * 1024 * 1024)

    async def _fetch_image_aio(
        self, session: aiohttp.ClientSession, url: str, proxy: Optional[str] = None
    ) -> Optional[bytes]:
        """下载图片"""
        try:
            headers = {
                "Accept": "image/gif,image/png,image/jpeg,image/webp,*/*",
                "User-Agent": "OdysseiaDiscordBot/1.0",
            }
            async with session.get(
                url,
                timeout=aiohttp.ClientTimeout(total=5),
                proxy=proxy,
                headers=headers,
            ) as response:
                response.raise_for_status()
                return await response.read()
        except asyncio.TimeoutError:
            log.warning(f"下载表情图片超时: {url}")
            return None
        except aiohttp.ClientError as e:
            log.warning(f"下载表情图片失败: {url}, 错误: {e}")
            return None

    def _guess_mime_type_from_url(self, url: str) -> str:
        lowered = (url or "").lower().split("?", 1)[0]
        if lowered.endswith(".png"):
            return "image/png"
        if lowered.endswith(".jpg") or lowered.endswith(".jpeg"):
            return "image/jpeg"
        if lowered.endswith(".webp"):
            return "image/webp"
        if lowered.endswith(".gif"):
            return "image/gif"
        return "image/png"

    async def _extract_emojis_as_images(
        self, content: str
    ) -> Tuple[str, List[Dict[str, Any]]]:
        """从文本中提取自定义表情，下载图片，并用占位符替换文本"""
        emoji_images = []
        tasks = []
        matches = list(EMOJI_REGEX.finditer(content))

        if not matches:
            return content, []

        proxy_url = config.PROXY_URL
        async with aiohttp.ClientSession() as session:
            for match in matches:
                emoji_name, emoji_id = match.groups()
                extension = "gif" if match.group(0).startswith("<a:") else "png"
                url = f"https://cdn.discordapp.com/emojis/{emoji_id}.{extension}"
                tasks.append(
                    asyncio.create_task(
                        self._fetch_image_aio(session, url, proxy=proxy_url)
                    )
                )

            results = await asyncio.gather(*tasks)

        modified_content = content
        for match, image_bytes in zip(matches, results):
            if image_bytes:
                emoji_name = match.group(1)
                mime_type = (
                    "image/gif" if match.group(0).startswith("<a:") else "image/png"
                )
                emoji_images.append(
                    {
                        "mime_type": mime_type,
                        "data": image_bytes,
                        "source": "emoji",
                        "name": emoji_name,
                    }
                )
                modified_content = modified_content.replace(
                    match.group(0), f"__EMOJI_{emoji_name}__", 1
                )

        return modified_content, emoji_images

    async def _extract_stickers_as_images(
        self, message: discord.Message
    ) -> Tuple[str, List[Dict[str, Any]]]:
        """从消息中提取贴纸，下载图片，并返回描述文本和图片数据"""
        sticker_images = []
        sticker_texts = []

        if not message.stickers:
            return "", []

        proxy_url = config.PROXY_URL
        async with aiohttp.ClientSession() as session:
            for sticker in message.stickers:
                # 获取贴纸URL
                sticker_url = sticker.url

                # 下载贴纸图片
                image_bytes = await self._fetch_image_aio(
                    session, sticker_url, proxy=proxy_url
                )

                if image_bytes:
                    # 确定MIME类型
                    if sticker.format == discord.StickerFormatType.gif:
                        mime_type = "image/gif"
                    elif sticker.format == discord.StickerFormatType.apng:
                        mime_type = "image/png"
                    else:
                        # lottie 格式无法直接处理为图片，但 Discord 会提供 PNG 预览
                        mime_type = "image/png"

                    sticker_images.append(
                        {
                            "mime_type": mime_type,
                            "data": image_bytes,
                            "source": "sticker",
                            "name": sticker.name,
                        }
                    )
                    sticker_texts.append(f"[贴纸: {sticker.name}]")
                    log.debug(f"成功提取贴纸: {sticker.name}")
                else:
                    # 即使下载失败，也添加文本描述
                    sticker_texts.append(f"[贴纸: {sticker.name}]")
                    log.warning(f"无法下载贴纸图片: {sticker.name}")

        return " ".join(sticker_texts), sticker_images

    async def _extract_fakenitro_stickers_from_text(
        self, content: str
    ) -> Tuple[str, List[Dict[str, Any]]]:
        sticker_images = []
        matches = list(FAKENITRO_STICKER_REGEX.finditer(content))

        if not matches:
            return content, []

        proxy_url = config.PROXY_URL
        modified_content = content

        async with aiohttp.ClientSession() as session:
            for match in matches:
                sticker_name = match.group(1) or f"sticker_{match.group(5)}"
                sticker_url = match.group(2) or match.group(4)

                image_bytes = await self._fetch_image_aio(
                    session, sticker_url, proxy=proxy_url
                )

                if image_bytes:
                    mime_type = self._guess_mime_type_from_url(sticker_url)
                    too_large = False

                    if mime_type == "image/gif":
                        max_gif_size_bytes = self._get_gif_size_limit_bytes(
                            source="generic"
                        )
                        if len(image_bytes) > max_gif_size_bytes:
                            too_large = True
                            log.warning(
                                "FakeNitro sticker GIF skipped, too large: %s (%s bytes > %s bytes)",
                                sticker_name,
                                len(image_bytes),
                                max_gif_size_bytes,
                            )

                    if not too_large:
                        sticker_images.append(
                            {
                                "mime_type": mime_type,
                                "data": image_bytes,
                                "source": "sticker",
                                "name": sticker_name,
                                "origin": "fakenitro",
                            }
                        )
                        log.debug(f"成功提取FakeNitro贴纸: {sticker_name}")
                else:
                    log.warning(f"无法下载FakeNitro贴纸图片: {sticker_name}")

                modified_content = modified_content.replace(
                    match.group(0), f"[贴纸: {sticker_name}]", 1
                )

        return modified_content, sticker_images

    async def _extract_fakenitro_emojis_from_text(
        self, content: str
    ) -> Tuple[str, List[Dict[str, Any]]]:
        emoji_images = []
        matches = list(FAKENITRO_EMOJI_REGEX.finditer(content))

        if not matches:
            return content, []

        proxy_url = config.PROXY_URL
        modified_content = content

        async with aiohttp.ClientSession() as session:
            for match in matches:
                emoji_name = match.group(1) or f"emoji_{match.group(5)}"
                emoji_url = match.group(2) or match.group(4)

                image_bytes = await self._fetch_image_aio(
                    session, emoji_url, proxy=proxy_url
                )

                if image_bytes:
                    mime_type = self._guess_mime_type_from_url(emoji_url)
                    too_large = False

                    if mime_type == "image/gif":
                        max_emoji_size = self._get_gif_size_limit_bytes(source="emoji")
                        if len(image_bytes) > max_emoji_size:
                            too_large = True
                            log.warning(
                                "FakeNitro emoji GIF skipped, too large: %s (%s bytes > %s bytes)",
                                emoji_name,
                                len(image_bytes),
                                max_emoji_size,
                            )

                    if too_large:
                        replacement = f"[表情: {emoji_name}]"
                    else:
                        emoji_images.append(
                            {
                                "mime_type": mime_type,
                                "data": image_bytes,
                                "source": "emoji",
                                "name": emoji_name,
                                "origin": "fakenitro",
                            }
                        )
                        log.debug(f"成功提取FakeNitro表情: {emoji_name}")
                        replacement = f"__EMOJI_{emoji_name}__"
                else:
                    log.warning(f"无法下载FakeNitro表情图片: {emoji_name}")
                    replacement = f"[表情: {emoji_name}]"

                modified_content = modified_content.replace(
                    match.group(0), replacement, 1
                )

        return modified_content, emoji_images

    async def process_message(
        self, message: discord.Message, bot: discord.Client
    ) -> Optional[Dict[str, Any]]:
        """
        处理传入的 discord 消息对象。
        如果消息来自一个不应被触发的频道（如永久面板或置顶帖子），则返回 None。
        """
        # 检查消息是否来自置顶帖子
        # 检查频道是否被禁言
        if await chat_db_manager.is_channel_muted(message.channel.id):
            channel_name = getattr(message.channel, "name", str(message.channel.id))
            log.debug(f"消息来自被禁言的频道 {channel_name}，已忽略。")
            return None

        # 检查消息是否来自置顶帖子
        if isinstance(message.channel, discord.Thread) and message.channel.flags.pinned:
            channel_name = getattr(message.channel, "name", str(message.channel.id))
            log.debug(f"消息来自置顶帖子 {channel_name}，已忽略。")
            return None

        # 检查消息是否来自配置中禁用的频道
        disabled_ids = await config_override_service.get_json(
            "channels.disabled_interaction_ids",
            chat_config.DISABLED_INTERACTION_CHANNEL_IDS,
        )
        if message.channel.id in disabled_ids:
            channel_name = getattr(message.channel, "name", str(message.channel.id))
            log.debug(f"消息来自禁用的频道 {channel_name}，已忽略。")
            return None

        image_data_list = []
        # 获取bot用户，优先使用 message.guild.me，如果是DM则使用 bot.user
        bot_user = message.guild.me if message.guild else bot.user

        if message.attachments:
            image_data_list.extend(
                await self._extract_images_from_attachments(message.attachments)
            )

        replied_message_content = ""
        if message.reference and message.reference.message_id:
            try:
                ref_msg = await message.channel.fetch_message(
                    message.reference.message_id
                )
                if ref_msg:
                    # 核心修复：使用 'in' 和 '[]' 来访问 MessageSnapshot 的数据
                    if (
                        hasattr(ref_msg, "message_snapshots")
                        and ref_msg.message_snapshots
                    ):
                        log.debug(f"检测到消息快照，处理转发消息: {ref_msg.id}")
                        snapshot_content_parts = []

                        forwarder_name = ref_msg.author.display_name
                        original_author_name = "未知作者"

                        for snapshot in ref_msg.message_snapshots:
                            # 根据 discord.py 文档，MessageSnapshot 是一个对象，必须使用属性访问。
                            # 我们使用 getattr() 来安全地访问属性，因为 Pylance 无法识别 hasattr 类型缩小。
                            snapshot_author = getattr(snapshot, "author", None)
                            if snapshot_author is not None:
                                # snapshot.author 是一个 User/Member 对象，它有 display_name 属性
                                original_author_name = snapshot_author.display_name

                            snapshot_content = getattr(snapshot, "content", None)
                            if snapshot_content is not None:
                                snapshot_content_parts.append(
                                    normalize_emojis_for_model(snapshot_content)
                                )

                            snapshot_embeds = getattr(snapshot, "embeds", None)
                            if snapshot_embeds:
                                for embed in snapshot_embeds:
                                    # embed 是一个 Embed 对象
                                    if embed.title:
                                        snapshot_content_parts.append(
                                            f"标题: {embed.title}"
                                        )
                                    if embed.description:
                                        snapshot_content_parts.append(
                                            f"描述: {embed.description}"
                                        )
                                    for field in embed.fields:
                                        snapshot_content_parts.append(
                                            f"{field.name}: {field.value}"
                                        )

                            snapshot_attachments = getattr(
                                snapshot, "attachments", None
                            )
                            if snapshot_attachments:
                                # snapshot.attachments 是 Attachment 对象的列表
                                image_data_list.extend(
                                    await self._extract_images_from_attachments(
                                        snapshot_attachments
                                    )
                                )

                        snapshot_full_text = "\n".join(
                            filter(None, snapshot_content_parts)
                        ).strip()
                        if snapshot_full_text:
                            lines = snapshot_full_text.split("\n")
                            formatted_quote = "\n> ".join(lines)
                            reply_header = f"> [{forwarder_name} 转发的来自 {original_author_name} 的消息]:"
                            replied_message_content = (
                                f"{reply_header}\n> {formatted_quote}\n\n"
                            )

                    else:
                        # 对非转发消息（包括embed命令）的常规处理
                        command_name = None
                        if ref_msg.embeds:
                            for embed in ref_msg.embeds:
                                if embed.footer and embed.footer.text:
                                    footer_text = embed.footer.text
                                    if "投喂" in footer_text:
                                        command_name = "/投喂"
                                    elif "忏悔" in footer_text:
                                        command_name = "/忏悔"
                                    break  # 找到一个就够了

                        embed_texts = []
                        if ref_msg.embeds:
                            for embed in ref_msg.embeds:
                                if embed.author and embed.author.name:
                                    author_label = (
                                        "投喂者"
                                        if command_name == "/投喂"
                                        else "忏悔者"
                                        if command_name == "/忏悔"
                                        else "作者"
                                    )
                                    embed_texts.append(
                                        f"{author_label}: {embed.author.name}"
                                    )
                                if embed.title:
                                    embed_texts.append(f"标题: {embed.title}")
                                if embed.description:
                                    embed_texts.append(f"描述: {embed.description}")
                                # 根据要求，不再将 embed 中的图片链接作为文本添加到上下文中
                                # if embed.image and embed.image.url: embed_texts.append(f"[图片]: {embed.image.url}")
                                for field in embed.fields:
                                    embed_texts.append(f"{field.name}: {field.value}")
                                if embed.footer and embed.footer.text:
                                    embed_texts.append(f"页脚: {embed.footer.text}")

                        embed_content = "\n".join(embed_texts)
                        ref_content_cleaned = self._clean_message_content(
                            ref_msg.content, ref_msg.mentions, bot_user
                        )

                        ref_content_processed, ref_emoji_images = await self._extract_fakenitro_emojis_from_text(
                            ref_content_cleaned
                        )
                        image_data_list.extend(ref_emoji_images)
                        ref_content_processed, ref_sticker_images = await self._extract_fakenitro_stickers_from_text(
                            ref_content_processed
                        )
                        image_data_list.extend(ref_sticker_images)

                        # 处理被回复消息中的贴纸（在生成引用内容之前）
                        ref_sticker_text = ""
                        if ref_msg.stickers:
                            (
                                ref_sticker_text,
                                ref_sticker_images,
                            ) = await self._extract_stickers_as_images(ref_msg)
                            image_data_list.extend(ref_sticker_images)

                        full_ref_content = [
                            ref for ref in [ref_content_processed, embed_content] if ref
                        ]
                        combined_content = "\n".join(full_ref_content).strip()

                        # 如果有贴纸，将贴纸描述添加到引用内容前面
                        if ref_sticker_text and combined_content:
                            combined_content = f"{ref_sticker_text} {combined_content}"
                        elif ref_sticker_text:
                            combined_content = ref_sticker_text

                        if combined_content:
                            # 引用内容不做图片织入，全部表情形态（含 __EMOJI_x__）统一转 <中文>
                            combined_content = normalize_emojis_for_model(
                                combined_content
                            )
                            lines = combined_content.split("\n")
                            formatted_quote = "\n> ".join(lines)

                            reply_header = ""
                            # 修复: ref_msg.embeds 是一个列表，我们应该从列表的第一个元素获取 author
                            embed_author_name = (
                                ref_msg.embeds[0].author.name
                                if ref_msg.embeds and ref_msg.embeds[0].author
                                else None
                            )

                            if (
                                bot_user
                                and ref_msg.author.id == bot_user.id
                                and embed_author_name
                            ):
                                command_context = (
                                    f"的 {command_name} 回应"
                                    if command_name
                                    else "的回应"
                                )
                                reply_header = f"> [{BOT_NAME}对 {embed_author_name} {command_context}]:"
                            else:
                                reply_header = f"> [{ref_msg.author.display_name}]:"

                            replied_message_content = (
                                f"{reply_header}\n> {formatted_quote}\n\n"
                            )

                        if ref_msg.attachments:
                            image_data_list.extend(
                                await self._extract_images_from_attachments(
                                    ref_msg.attachments
                                )
                            )

            except (discord.NotFound, discord.Forbidden):
                log.warning(
                    f"无法找到或无权访问被回复的消息 ID: {message.reference.message_id}"
                )
            except Exception as e:
                log.error(f"处理被回复消息时出错: {e}", exc_info=True)

        content_with_placeholders, emoji_images = await self._extract_emojis_as_images(
            message.content
        )
        image_data_list.extend(emoji_images)

        content_with_placeholders, fakenitro_emoji_images = await self._extract_fakenitro_emojis_from_text(
            content_with_placeholders
        )
        image_data_list.extend(fakenitro_emoji_images)

        content_with_placeholders, fakenitro_sticker_images = await self._extract_fakenitro_stickers_from_text(
            content_with_placeholders
        )
        image_data_list.extend(fakenitro_sticker_images)

        # 提取贴纸图片
        sticker_text, sticker_images = await self._extract_stickers_as_images(message)
        image_data_list.extend(sticker_images)

        clean_content = self._clean_message_content(
            content_with_placeholders, message.mentions, bot_user
        )

        # 如果有贴纸，将贴纸描述添加到内容前面
        if sticker_text:
            clean_content = f"{sticker_text} {clean_content}"

        return {
            "user_content": clean_content,
            "replied_content": replied_message_content,
            "image_data_list": image_data_list,
        }

    async def _extract_images_from_attachments(
        self, attachments: List[discord.Attachment]
    ) -> List[Dict[str, Any]]:
        """从附件列表中提取图片数据，超过阈值的自动压缩。"""
        image_data_list = []
        for attachment in attachments:
            if attachment.content_type and attachment.content_type.startswith("image/"):
                try:
                    image_bytes = await attachment.read()
                    if not image_bytes:
                        continue

                    if len(image_bytes) > _ATTACHMENT_IMAGE_MAX_BYTES:
                        log.info(
                            f"附件图片 {attachment.filename} 过大 ({len(image_bytes)} bytes)，"
                            f"开始压缩..."
                        )
                        image_bytes, _ = self._compress_image_bytes(image_bytes)
                        log.info(
                            f"附件图片压缩完成: {len(image_bytes)} bytes"
                        )

                    image_data_list.append(
                        {
                            "mime_type": attachment.content_type,
                            "data": image_bytes,
                            "source": "attachment",
                        }
                    )
                    log.debug(
                        f"成功读取图片附件: {attachment.filename}, 大小: {len(image_bytes)} 字节"
                    )
                except Exception as e:
                    log.error(f"读取图片附件 {attachment.filename} 时出错: {e}")
        return image_data_list

    @staticmethod
    def _compress_image_bytes(image_bytes: bytes) -> tuple[bytes, str]:
        buf = io.BytesIO(image_bytes)
        with Image.open(buf) as img:
            img.thumbnail(
                (_ATTACHMENT_COMPRESS_MAX_DIMENSION, _ATTACHMENT_COMPRESS_MAX_DIMENSION),
                Image.Resampling.LANCZOS,
            )
            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            out = io.BytesIO()
            img.save(out, format="JPEG", quality=_ATTACHMENT_COMPRESS_QUALITY)
            return out.getvalue(), "image/jpeg"

    def _clean_message_content(
        self,
        content: str,
        mentions: list,
        bot_user: Optional[discord.Member | discord.ClientUser],
    ) -> str:
        """
        清理消息内容，将对自身的@mention替换为名字，并移除其他@mention。
        同时把 Discord 自定义表情标签统一归一为 <中文占位符>/<name>；
        __EMOJI_name__ 图片占位符保留（prompt_service 织入图片时再转文本 token）。
        """
        content = content.replace("\\_", "_")

        content = normalize_emojis_for_model(content, keep_image_placeholders=True)

        for user in mentions:
            mention_str_1 = f"<@{user.id}>"
            mention_str_2 = f"<@!{user.id}>"
            if bot_user and user.id == bot_user.id:
                replacement = f"@{bot_user.display_name}"
                content = content.replace(mention_str_1, replacement).replace(
                    mention_str_2, replacement
                )
            # else:
            #     # 根据新需求，不再移除对其他用户的 @mention
            #     # 这样 AI 模型就可以接收到 <@user_id> 格式的字符串并提取 ID
            #     pass

        # content = regex_service.clean_user_input(content)
        content = content.strip()

        return content


# 创建一个单例
message_processor = MessageProcessor()
