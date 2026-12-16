#!/usr/bin/env python3
"""Glean 采集脚本：取配置、按信源采集、分批入库、上报结果。

B站 字幕支持两种推送模式：inline 先把字幕附到条目再一次性推送；update 先推基础条目，
再用同样的 url/externalId 补推带字幕的更新。默认 inline。
只用标准库，方便直接在本机用 python3 运行。
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlencode, urlparse

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
ENV_FILE = REPO_ROOT / ".env"
SOURCES_FILE = SCRIPT_DIR / "sources.json"

DEFAULT_GLEAN_URL = "http://127.0.0.1:8791"
DEFAULT_AGENT_REACH_BIN = "agent-reach"
DEFAULT_WINDOW_DAYS = 30
DEFAULT_FETCH_LIMIT = 20
DEFAULT_X_KEYWORD_LIMIT = 6
DEFAULT_X_SEARCH_INTERVAL_SECONDS = 30
DEFAULT_MAX_AGE_DAYS = 20
DEFAULT_WECHAT_API_BASE = "http://127.0.0.1:8000"
DEFAULT_WECHAT_SSH_BIN = "ssh"
DEFAULT_WECHAT_SSH_ALIAS = "tencent"
X_SEARCH_LIMIT = 20
X_TITLE_MAX_CHARS = 120
WECHAT_PAGE_SIZE = 20
WECHAT_TIMEOUT_SECONDS = 60
WECHAT_TIMEZONE = timezone(timedelta(hours=8))
INGEST_MAX_ITEMS = 500

CONFIG_TIMEOUT_SECONDS = 30
INGEST_TIMEOUT_SECONDS = 120
AGENT_REACH_TIMEOUT_SECONDS = 180

# 服务端配置里的排序是产品词，Agent-Reach 收的是 B站 接口词。
# totalrank 对应「不传 --order」；缺失或未知值都必须报错，不能悄悄回退（spec 的要求）。
BILIBILI_ORDERS = {
    "favorite": "stow",
    "comment": "scores",
    "like": "click",
    "latest": "pubdate",
    "totalrank": None,
}

# 信源有固定的采集顺序；配置顺序只在未知信源之间保留。
SOURCE_ORDER = ("bilibili", "x", "wechat")
SOURCE_NAMES = {"bilibili": "B站", "x": "X", "wechat": "公众号"}

SUBTITLE_MODES = ("inline", "update")
DEFAULT_SUBTITLE_MODE = "inline"

# Agent-Reach 1.6.1 不传 --language 时默认 ai-zh；找不到时错误信息里会列出可选语言。
SUBTITLE_AVAILABLE_RE = re.compile(r"available:\s*([A-Za-z0-9_-]+)")


class SettingsError(Exception):
    """本地配置（.env / sources.json）不可用，属于整轮无法开始的错误。"""


class AgentReachError(RuntimeError):
    """Agent-Reach 以 ok:false 返回的结构化错误。

    字幕需要用 code 区分「没有字幕」（NOT_FOUND，正常结果）和其它真错误；
    不能让调用方去匹配错误文本。
    """

    def __init__(self, code: str, message: str):
        self.code = code
        self.message = message
        super().__init__(f"Agent-Reach 返回 {code}：{message or '未知错误'}")


class HttpError(Exception):
    def __init__(self, status: int, payload: object, url: str):
        self.status = status
        self.payload = payload
        self.url = url
        detail = payload.get("error") if isinstance(payload, dict) else payload
        detail_text = str(detail) if detail not in (None, "") else "请求被拒绝"
        super().__init__(f"HTTP {status} {url}：{detail_text}")


@dataclass(frozen=True)
class Settings:
    glean_url: str
    ingest_token: str
    agent_reach_bin: str
    bilibili_subtitle_mode: str
    wechat_api_base: str
    wechat_ssh_bin: str
    wechat_ssh_alias: str
    zlzchat_api_key: str
    # 来自 /api/ingest/config，取到配置后在 main 里替换；缺失时退回默认 20 天。
    max_age_days: int = DEFAULT_MAX_AGE_DAYS


@dataclass(frozen=True)
class BilibiliKeyword:
    """一个 B站 关键词准备好之后的搜索参数；条件保留配置原值用于入库。"""

    keyword_id: int
    tag_id: int
    search_term: str
    order: str
    window_days: int
    fetch_limit: int

    @property
    def conditions(self) -> dict:
        return {
            "order": self.order,
            "windowDays": self.window_days,
            "fetchLimit": self.fetch_limit,
        }


@dataclass(frozen=True)
class XKeyword:
    """一个 X 关键词准备好之后的搜索参数；条件保留配置原值用于入库。"""

    keyword_id: int
    tag_id: int
    search_term: str
    query: str
    conditions: dict
    # 只有数字下限和能解析的日期才参与客户端过滤；配置原值仍写进 conditions。
    min_likes: int | float | None
    since_date: date | None


@dataclass
class SourceStats:
    source: str
    collected: int = 0
    inserted: int = 0
    updated: int = 0
    unchanged: int = 0
    invalid: int = 0
    transcripts: int = 0
    errors: list[str] = field(default_factory=list)

    @property
    def stored_total(self) -> int:
        return self.inserted + self.updated + self.unchanged


def log_error(message: str) -> None:
    """逐条错误只进 stderr，stdout 留给最后那一行汇总。"""
    print(f"错误：{message}", file=sys.stderr)


def log_warning(message: str) -> None:
    print(f"提示：{message}", file=sys.stderr)


def keyword_label(keyword: dict) -> str:
    return f"#{keyword.get('keywordId')}「{keyword.get('searchTerm')}」"


def record_keyword_error(errors: list[str], label: str, detail: object) -> None:
    """关键词级错误统一打 stderr 并进信源错误列表，供失败上报使用。"""
    message = f"关键词 {label}：{detail}"
    log_error(message)
    errors.append(message)


def _preview(value: object, limit: int = 300) -> str:
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError):
            text = repr(value)
    return " ".join(text.split())[:limit]


def _decode_json(raw: bytes) -> object:
    text = raw.decode("utf-8", errors="replace").strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return text


def _strip_env_comment(value: str) -> str:
    """去掉引号外的行尾注释；令牌里合法的 # 不能被截掉。"""
    quote: str | None = None
    escaped = False
    for index, char in enumerate(value):
        if escaped:
            escaped = False
            continue
        if quote:
            if quote == '"' and char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in "'\"":
            quote = char
        elif char == "#" and (index == 0 or value[index - 1].isspace()):
            return value[:index].rstrip()
    return value


def parse_env_file(path: Path) -> dict[str, str]:
    """解析仓库根 .env：支持 export、引号和行尾注释，足够覆盖本项目的手写配置。"""
    if not path.is_file():
        return {}
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise SettingsError(f"读取 {path} 失败：{exc}") from exc

    values: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = _strip_env_comment(value.strip())
        if not key:
            continue
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            quote = value[0]
            value = value[1:-1]
            if quote == '"':
                value = value.replace('\\"', '"').replace("\\\\", "\\")
        values[key] = value
    return values


def load_sources_file(path: Path) -> dict[str, object]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SettingsError(f"读取 {path} 失败：{exc}") from exc
    if not isinstance(data, dict):
        raise SettingsError(f"{path} 必须是 JSON 对象")
    return data


def load_settings() -> Settings:
    """地址和执行文件可来自 sources.json；令牌只认进程环境变量和仓库根 .env。"""
    env_values = parse_env_file(ENV_FILE)
    source_values = load_sources_file(SOURCES_FILE)

    def pick(env_key: str, source_key: str, default: str) -> str:
        for value in (os.environ.get(env_key), env_values.get(env_key), source_values.get(source_key)):
            if isinstance(value, str) and value.strip():
                return value.strip()
        return default

    def pick_token() -> str:
        for value in (os.environ.get("INGEST_TOKEN"), env_values.get("INGEST_TOKEN")):
            if isinstance(value, str) and value.strip():
                return value.strip()
        return ""

    def pick_zlzchat_key() -> str:
        # zlzchat 密钥只认进程环境变量和仓库根 .env；sources.json 会被提交，不能放进来。
        for value in (os.environ.get("ZLZCHAT_API_KEY"), env_values.get("ZLZCHAT_API_KEY")):
            if isinstance(value, str) and value.strip():
                return value.strip()
        return ""

    url = pick("GLEAN_URL", "gleanUrl", DEFAULT_GLEAN_URL).rstrip("/")
    if not url:
        raise SettingsError("GLEAN_URL 不能为空")
    subtitle_mode = pick("BILIBILI_SUBTITLE_MODE", "bilibiliSubtitleMode", DEFAULT_SUBTITLE_MODE)
    if subtitle_mode not in SUBTITLE_MODES:
        choices = "、".join(SUBTITLE_MODES)
        raise SettingsError(
            f"BILIBILI_SUBTITLE_MODE 只能是 {choices}，收到 {subtitle_mode!r}"
        )
    wechat_api_base = pick("WECHAT_API_BASE", "wechatApiBase", DEFAULT_WECHAT_API_BASE).rstrip("/")
    if not wechat_api_base:
        raise SettingsError("WECHAT_API_BASE 不能为空")
    return Settings(
        glean_url=url,
        ingest_token=pick_token(),
        agent_reach_bin=pick("AGENT_REACH_BIN", "agentReachBin", DEFAULT_AGENT_REACH_BIN),
        bilibili_subtitle_mode=subtitle_mode,
        wechat_api_base=wechat_api_base,
        wechat_ssh_bin=pick("WECHAT_SSH_BIN", "wechatSshBin", DEFAULT_WECHAT_SSH_BIN),
        wechat_ssh_alias=pick("WECHAT_SSH_ALIAS", "wechatSshAlias", DEFAULT_WECHAT_SSH_ALIAS),
        zlzchat_api_key=pick_zlzchat_key(),
    )


def request_json(
    settings: Settings,
    method: str,
    path: str,
    payload: object | None = None,
    timeout: int = CONFIG_TIMEOUT_SECONDS,
) -> object:
    url = f"{settings.glean_url}{path}"
    headers = {
        "Authorization": f"Bearer {settings.ingest_token}",
        "Accept": "application/json",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        raise HttpError(exc.code, _decode_json(exc.read()), url) from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", None) or exc
        raise RuntimeError(f"请求 {url} 失败：{reason}") from None
    return _decode_json(raw)


def fetch_config(settings: Settings) -> dict:
    """每轮开始时现取配置；刷新配置也走这里，保证不用重启脚本。"""
    config = request_json(settings, "GET", "/api/ingest/config", timeout=CONFIG_TIMEOUT_SECONDS)
    if not isinstance(config, dict) or not isinstance(config.get("keywords"), list):
        raise RuntimeError("配置接口返回的不是带 keywords 数组的对象")
    return config


def utc_now_iso() -> str:
    # 毫秒精度让同一轮里连续推送的 startedAt 不和上一轮撞车。
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _require_positive_int(keyword: dict, field_name: str) -> int:
    value = keyword.get(field_name)
    if not _is_int(value) or value <= 0:
        raise ValueError(f"{field_name} 必须是正整数")
    return value


def _positive_int_or(value: object, default: int, field_name: str) -> int:
    if value is None:
        return default
    if not _is_int(value) or value <= 0:
        raise ValueError(f"{field_name} 必须是正整数")
    return value


def _non_negative_int_or(value: object, default: int, field_name: str) -> int:
    """搜索间隔允许 0（测试和手动跑时不想等）；缺失才用默认值。"""
    if value is None:
        return default
    if not _is_int(value) or value < 0:
        raise ValueError(f"{field_name} 必须是非负整数")
    return value


def run_agent_reach(bin_path: str, args: list[str]) -> dict:
    try:
        completed = subprocess.run(
            [bin_path, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=AGENT_REACH_TIMEOUT_SECONDS,
            stdin=subprocess.DEVNULL,
        )
    except FileNotFoundError:
        raise RuntimeError(f"找不到 Agent-Reach：{bin_path}") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"Agent-Reach 超过 {AGENT_REACH_TIMEOUT_SECONDS} 秒未返回") from None
    except OSError as exc:
        raise RuntimeError(f"运行 Agent-Reach 失败：{exc}") from None

    try:
        envelope = json.loads(completed.stdout)
    except (json.JSONDecodeError, TypeError):
        detail = _preview(completed.stdout or completed.stderr or "")
        suffix = f"：{detail}" if detail else ""
        raise RuntimeError(f"Agent-Reach 输出不是 JSON（退出码 {completed.returncode}）{suffix}") from None
    if not isinstance(envelope, dict):
        raise RuntimeError("Agent-Reach 输出不是 JSON 对象")
    if envelope.get("ok") is not True:
        error = envelope.get("error")
        if isinstance(error, dict):
            code = error.get("code") or "UNKNOWN"
            message = error.get("message") or error.get("detail") or ""
        elif error is not None:
            code, message = "UNKNOWN", str(error)
        else:
            code, message = "UNKNOWN", _preview(completed.stderr)
        raise AgentReachError(code, message)
    return envelope


def prepare_bilibili_keyword(keyword: dict) -> BilibiliKeyword:
    keyword_id = _require_positive_int(keyword, "keywordId")
    tag_id = _require_positive_int(keyword, "tagId")
    search_term = keyword.get("searchTerm")
    if not isinstance(search_term, str) or not search_term.strip():
        raise ValueError("searchTerm 为空")

    order = keyword.get("order")
    choices = "、".join(BILIBILI_ORDERS)
    if not isinstance(order, str) or not order:
        raise ValueError(f"缺少排序 order（支持 {choices}）")
    if order not in BILIBILI_ORDERS:
        raise ValueError(f"未知排序 {order!r}（支持 {choices}）")

    return BilibiliKeyword(
        keyword_id=keyword_id,
        tag_id=tag_id,
        search_term=search_term,
        order=order,
        window_days=_positive_int_or(keyword.get("windowDays"), DEFAULT_WINDOW_DAYS, "windowDays"),
        fetch_limit=_positive_int_or(keyword.get("fetchLimit"), DEFAULT_FETCH_LIMIT, "fetchLimit"),
    )


def build_bilibili_item(entry: object, keyword: BilibiliKeyword) -> dict:
    if not isinstance(entry, dict):
        raise ValueError("条目不是 JSON 对象")
    title = entry.get("title")
    url = entry.get("url")
    if not isinstance(title, str) or not title.strip():
        raise ValueError("缺少 title")
    if not isinstance(url, str) or not url.strip():
        raise ValueError("缺少 url")

    raw = entry.get("raw") if isinstance(entry.get("raw"), dict) else {}
    # 只收真实存在的数字；缺字段不补 0，comments 用 review，绝不拿 danmaku 顶替。
    engagement: dict[str, object] = {}
    for target, source_field in (
        ("play", "play"),
        ("comment", "review"),
        ("favorite", "favorites"),
        ("like", "like"),
    ):
        value = raw.get(source_field)
        if _is_number(value):
            engagement[target] = value

    author = entry.get("author") if isinstance(entry.get("author"), str) else None
    published_at = entry.get("published_at") if isinstance(entry.get("published_at"), str) else None
    summary = entry.get("text") if isinstance(entry.get("text"), str) else None
    bvid = raw.get("bvid")
    external_id = bvid if isinstance(bvid, (str, int)) and not isinstance(bvid, bool) else None

    return {
        "title": title,
        "url": url,
        "author": author,
        "publishedAt": published_at,
        "summary": summary,
        "engagement": engagement,
        "externalId": external_id,
        "collectionMethod": "keyword",
        "searchTerm": keyword.search_term,
        "collectionConditions": keyword.conditions,
        "tagIds": [keyword.tag_id],
        "keywordId": keyword.keyword_id,
    }


def fetch_bilibili_keyword(keyword: BilibiliKeyword, settings: Settings) -> tuple[list[dict], list[str]]:
    args = ["bilibili", "search", keyword.search_term, "--limit", str(keyword.fetch_limit)]
    agent_order = BILIBILI_ORDERS[keyword.order]
    if agent_order is not None:
        args.extend(["--order", agent_order])
    args.extend(["--days", str(keyword.window_days)])

    envelope = run_agent_reach(settings.agent_reach_bin, args)
    entries = envelope.get("items")
    if not isinstance(entries, list):
        raise RuntimeError("Agent-Reach 成功响应缺少 items 数组")

    items: list[dict] = []
    problems: list[str] = []
    for index, entry in enumerate(entries):
        try:
            items.append(build_bilibili_item(entry, keyword))
        except ValueError as exc:
            problems.append(f"第 {index + 1} 条无效：{exc}")
    return items, problems


def _available_subtitle_language(message: str) -> str | None:
    """从 NOT_FOUND 文本里取第一个可选字幕语言；没有就返回 None。"""
    match = SUBTITLE_AVAILABLE_RE.search(message)
    return match.group(1) if match else None


def _subtitle_text(envelope: dict) -> str | None:
    items = envelope.get("items")
    if not isinstance(items, list) or not items or not isinstance(items[0], dict):
        raise RuntimeError("Agent-Reach 字幕响应缺少 items 数组")
    text = items[0].get("text")
    # 空文本说明视频没有可用字幕，按正常结果处理，不上报失败。
    if not isinstance(text, str) or not text.strip():
        return None
    return text


def fetch_bilibili_transcript(url: str, settings: Settings) -> str | None:
    """取一条 B站 视频的字幕；没有字幕返回 None，其它异常交给调用方记为失败。

    不传 --language/--part 时 Agent-Reach 默认 ai-zh 和第 1 P；多 P 视频只取第一 P。
    默认语言 NOT_FOUND 时按错误里的 available 列表重试一次第一个语言。
    """
    try:
        envelope = run_agent_reach(settings.agent_reach_bin, ["bilibili", "subtitle", url])
    except AgentReachError as exc:
        if exc.code != "NOT_FOUND":
            raise
        language = _available_subtitle_language(exc.message)
        if language is None:
            return None
        try:
            envelope = run_agent_reach(
                settings.agent_reach_bin,
                ["bilibili", "subtitle", url, "--language", language],
            )
        except AgentReachError as retry_exc:
            # 指定语言也没有字幕仍是正常结果；别的错误才是真错误。
            if retry_exc.code == "NOT_FOUND":
                return None
            raise
    return _subtitle_text(envelope)


def collect_bilibili(
    keywords: list[dict], config: dict, settings: Settings
) -> tuple[list[dict], list[str]]:
    # X 需要配置里的节流参数，寄存器统一了签名；B站 只用关键词自己的字段。
    del config
    items: list[dict] = []
    errors: list[str] = []
    for keyword in keywords:
        label = keyword_label(keyword)
        try:
            prepared = prepare_bilibili_keyword(keyword)
            keyword_items, problems = fetch_bilibili_keyword(prepared, settings)
        except Exception as exc:
            record_keyword_error(errors, label, exc)
            continue
        items.extend(keyword_items)
        for problem in problems:
            record_keyword_error(errors, label, problem)
    return items, errors


def _optional_config_value(value: object) -> object | None:
    """minLikes/sinceDate 的「有值」口径：None 和空串都算没设置。"""
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    return value


def prepare_x_keyword(keyword: dict) -> XKeyword:
    keyword_id = _require_positive_int(keyword, "keywordId")
    tag_id = _require_positive_int(keyword, "tagId")
    search_term = keyword.get("searchTerm")
    if not isinstance(search_term, str) or not search_term.strip():
        raise ValueError("searchTerm 为空")

    min_likes = _optional_config_value(keyword.get("minLikes"))
    since_date = _optional_config_value(keyword.get("sinceDate"))
    query_parts = [search_term]
    if min_likes is not None:
        query_parts.append(f"min_faves:{min_likes}")
    if since_date is not None:
        query_parts.append(f"since:{since_date}")
    return XKeyword(
        keyword_id=keyword_id,
        tag_id=tag_id,
        search_term=search_term,
        query=" ".join(query_parts),
        conditions={"minLikes": min_likes, "sinceDate": since_date},
        min_likes=min_likes if _is_number(min_likes) else None,
        since_date=_parse_x_since_date(since_date),
    )


def _parse_x_since_date(value: object) -> date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return datetime.fromisoformat(value.strip().replace("Z", "+00:00")).date()
    except ValueError:
        return None


def parse_x_published_at(value: object) -> datetime | None:
    """X 的发布时间形如 Wed Dec 02 12:31:41 +0000 2026；解析不了就当未知。"""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = parsedate_to_datetime(value.strip())
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _x_id_from_url(url: str) -> str | None:
    path = urlparse(url).path.rstrip("/")
    last = path.rsplit("/", 1)[-1].strip()
    return last or None


def _x_external_id(raw: dict, url: str) -> object | None:
    value = raw.get("id")
    if isinstance(value, str) and value.strip():
        return value
    if _is_int(value):
        return value
    return _x_id_from_url(url)


def _x_like_count(raw: dict) -> int | float | None:
    for name in ("like_count", "likes"):
        value = raw.get(name)
        if _is_number(value):
            return value
    return None


def _x_view_count(raw: dict) -> int | None:
    value = raw.get("views")
    if _is_int(value):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _x_title(text: object, author: str | None, external_id: object | None) -> str:
    if isinstance(text, str):
        # 有的正文以空行开头，取第一段有内容的行，避免标题为空被服务端判无效。
        for line in text.splitlines():
            line = line.strip()
            if line:
                return line[:X_TITLE_MAX_CHARS]
    if author:
        return f"@{author.lstrip('@')}"
    if external_id is not None:
        return f"X 帖子 {external_id}"
    return "X 帖子"


def x_entry_is_allowed(entry: object, x_keyword: XKeyword) -> bool:
    """X 的 min_faves:/since: 不完全生效，取回后再按可得的数据筛一遍。

    点赞数或发布时间缺失/解析不了时保留：未知不等于不达标。
    """
    if not isinstance(entry, dict):
        return True
    raw = entry.get("raw") if isinstance(entry.get("raw"), dict) else {}
    like_count = _x_like_count(raw)
    if (
        x_keyword.min_likes is not None
        and like_count is not None
        and like_count < x_keyword.min_likes
    ):
        return False
    if x_keyword.since_date is not None:
        published = parse_x_published_at(entry.get("published_at"))
        if published is not None and published.date() < x_keyword.since_date:
            return False
    return True


def build_x_item(entry: object, x_keyword: XKeyword) -> dict:
    if not isinstance(entry, dict):
        raise ValueError("条目不是 JSON 对象")
    url = entry.get("url")
    if not isinstance(url, str) or not url.strip():
        raise ValueError("缺少 url")

    raw = entry.get("raw") if isinstance(entry.get("raw"), dict) else {}
    text = entry.get("text") if isinstance(entry.get("text"), str) else None
    author_value = entry.get("author")
    author = author_value.strip() if isinstance(author_value, str) and author_value.strip() else None
    external_id = _x_external_id(raw, url)

    engagement: dict[str, object] = {}
    like_count = _x_like_count(raw)
    if like_count is not None:
        engagement["like"] = like_count
    views = _x_view_count(raw)
    if views is not None:
        engagement["view"] = views

    published = parse_x_published_at(entry.get("published_at"))
    return {
        "title": _x_title(text, author, external_id),
        "url": url,
        "author": author,
        "publishedAt": published.strftime("%Y-%m-%dT%H:%M:%SZ") if published else None,
        "summary": text if text is not None and text.strip() else None,
        "engagement": engagement,
        "externalId": external_id,
        "collectionMethod": "keyword",
        "searchTerm": x_keyword.search_term,
        "collectionConditions": dict(x_keyword.conditions),
        "tagIds": [x_keyword.tag_id],
        "keywordId": x_keyword.keyword_id,
    }


def fetch_x_keyword(x_keyword: XKeyword, settings: Settings) -> tuple[list[dict], list[str]]:
    try:
        envelope = run_agent_reach(
            settings.agent_reach_bin,
            ["twitter", "search", x_keyword.query, "--limit", str(X_SEARCH_LIMIT)],
        )
    except AgentReachError as exc:
        # 真实 Agent-Reach 在搜索结果为空时返回 UPSTREAM_BROKEN 和 "returned no items"；
        # 这是合法的 0 条结果，不是信源故障。
        if exc.code == "UPSTREAM_BROKEN" and "returned no items" in exc.message:
            return [], []
        raise
    entries = envelope.get("items")
    if not isinstance(entries, list):
        raise RuntimeError("Agent-Reach 成功响应缺少 items 数组")

    items: list[dict] = []
    problems: list[str] = []
    for index, entry in enumerate(entries):
        if not x_entry_is_allowed(entry, x_keyword):
            continue
        try:
            items.append(build_x_item(entry, x_keyword))
        except ValueError as exc:
            problems.append(f"第 {index + 1} 条无效：{exc}")
    return items, problems


def collect_x(keywords: list[dict], config: dict, settings: Settings) -> tuple[list[dict], list[str]]:
    keyword_limit = _positive_int_or(
        config.get("xKeywordLimit"), DEFAULT_X_KEYWORD_LIMIT, "xKeywordLimit"
    )
    interval = _non_negative_int_or(
        config.get("xSearchIntervalSeconds"),
        DEFAULT_X_SEARCH_INTERVAL_SECONDS,
        "xSearchIntervalSeconds",
    )
    selected = keywords
    if len(keywords) > keyword_limit:
        log_warning(
            f"X 关键词共 {len(keywords)} 个，超过上限 {keyword_limit} 个，"
            f"只取前 {keyword_limit} 个，其余 {len(keywords) - keyword_limit} 个本轮跳过"
        )
        selected = keywords[:keyword_limit]

    items: list[dict] = []
    errors: list[str] = []
    searched = 0
    for keyword in selected:
        label = keyword_label(keyword)
        try:
            x_keyword = prepare_x_keyword(keyword)
        except Exception as exc:
            record_keyword_error(errors, label, exc)
            continue

        # 只在两次真正发起的搜索之间等待；第一次之前和最后一次之后都不等。
        if searched:
            time.sleep(interval)
        searched += 1

        try:
            keyword_items, problems = fetch_x_keyword(x_keyword, settings)
        except AgentReachError as exc:
            if exc.code == "RATE_LIMITED":
                # 第一次限流就停掉本轮 X：继续搜只会加重限流，后面的关键词留给下一轮。
                record_keyword_error(errors, label, f"X 搜索限流，停止本轮采集（{exc}）")
                break
            record_keyword_error(errors, label, exc)
            continue
        except Exception as exc:
            record_keyword_error(errors, label, exc)
            continue
        items.extend(keyword_items)
        for problem in problems:
            record_keyword_error(errors, label, problem)
    return items, errors


def parse_published_at(value: object) -> datetime | None:
    """解析条目的 publishedAt；缺失或解析不了都返回 None，调用方按“未知放行”处理。"""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        try:
            parsed = parsedate_to_datetime(text)
        except (TypeError, ValueError, OverflowError):
            return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def filter_recent_items(
    items: list[dict],
    max_age_days: int,
    now: datetime | None = None,
) -> list[dict]:
    """丢弃发布时间严格早于 now - max_age_days 的条目；未知发布时间放行。"""
    reference = now if now is not None else datetime.now(timezone.utc)
    cutoff = reference - timedelta(days=max_age_days)
    kept: list[dict] = []
    for item in items:
        published = parse_published_at(item.get("publishedAt")) if isinstance(item, dict) else None
        if published is not None and published < cutoff:
            continue
        kept.append(item)
    return kept


def parse_wechat_published_at(value: object) -> str | None:
    """zlzchat 的发布时间形如 2026-12-12 00:02:00，是服务器本地 +0800；统一转成 UTC。"""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.strptime(value.strip(), "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    return (
        parsed.replace(tzinfo=WECHAT_TIMEZONE)
        .astimezone(timezone.utc)
        .strftime("%Y-%m-%dT%H:%M:%SZ")
    )


def build_wechat_url(settings: Settings, path: str, params: dict[str, object]) -> str:
    # key 必须作为查询参数传给远程接口；urlencode 顺带做百分号编码。
    query = urlencode({**params, "key": settings.zlzchat_api_key})
    return f"{settings.wechat_api_base}{path}?{query}"


def curl_config_line(url: str) -> str:
    """把远程 URL 写成 curl -K 配置行；换行和控制字符会被 curl 当成另一条指令。"""
    if any(ord(char) < 0x20 or ord(char) == 0x7F for char in url):
        raise ValueError("公众号接口地址包含控制字符")
    escaped = url.replace("\\", "\\\\").replace('"', '\\"')
    return f'url = "{escaped}"\n'


def run_wechat_api(settings: Settings, path: str, params: dict[str, object]) -> dict:
    """通过 ssh 在 zlzchat 所在服务器上执行 curl，返回解析后的 JSON。

    URL（含 key）只能从 stdin 的 curl 配置文件走，不能进 argv；
    错误信息只带接口的 msg 和状态码，不带 URL 和密钥。
    """
    config_text = curl_config_line(build_wechat_url(settings, path, params))
    try:
        completed = subprocess.run(
            [settings.wechat_ssh_bin, settings.wechat_ssh_alias, "curl", "-sS", "-K", "-"],
            input=config_text,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=WECHAT_TIMEOUT_SECONDS,
        )
    except FileNotFoundError:
        raise RuntimeError(f"找不到 ssh：{settings.wechat_ssh_bin}") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"公众号接口超过 {WECHAT_TIMEOUT_SECONDS} 秒未返回") from None
    except OSError as exc:
        raise RuntimeError(f"运行 ssh 失败：{exc}") from None

    try:
        payload = json.loads(completed.stdout)
    except (json.JSONDecodeError, TypeError):
        raise RuntimeError(f"公众号接口输出不是 JSON（退出码 {completed.returncode}）") from None
    if not isinstance(payload, dict):
        raise RuntimeError("公众号接口输出不是 JSON 对象")
    code = payload.get("code")
    if code != 200:
        msg = payload.get("msg")
        detail = msg.strip() if isinstance(msg, str) and msg.strip() else "未知错误"
        raise RuntimeError(f"公众号接口返回 {code}：{detail}")
    data = payload.get("data")
    if not isinstance(data, dict) or not isinstance(data.get("list"), list):
        raise RuntimeError("公众号接口响应缺少 data.list 数组")
    return payload


def wechat_monitored_accounts(config: dict) -> set[str]:
    """公众号订阅只用来判断账号是否受监控；主题归属由服务端按账号名现算。"""
    accounts: set[str] = set()
    subscriptions = config.get("wechatSubscriptions")
    if not isinstance(subscriptions, list):
        return accounts
    for subscription in subscriptions:
        if not isinstance(subscription, dict):
            log_error("配置里有不是对象的公众号订阅，已跳过")
            continue
        account = subscription.get("accountName")
        if not isinstance(account, str) or not account.strip():
            log_error(f"公众号订阅缺少 accountName，已跳过：{_preview(subscription)}")
            continue
        accounts.add(account.strip())
    return accounts


def build_wechat_item(article: object, author: str) -> dict:
    if not isinstance(article, dict):
        raise ValueError("条目不是 JSON 对象")
    title = article.get("title")
    if not isinstance(title, str) or not title.strip():
        raise ValueError("缺少 title")
    url = article.get("docUrl")
    if not isinstance(url, str) or not url.strip():
        raise ValueError("缺少 docUrl")

    external_id = article.get("articlesId")
    if isinstance(external_id, bool) or not isinstance(external_id, (str, int)):
        external_id = None
    item = {
        "title": title,
        "url": url,
        "author": author,
        "publishedAt": parse_wechat_published_at(article.get("publishTime")),
        "externalId": external_id,
        "collectionMethod": "account",
        "collectionConditions": {"pageSize": WECHAT_PAGE_SIZE},
        "tagIds": [],
        # 主题归属由服务端读取时按作者名（accountName）关联 wechat_subscriptions 现算；
        # 这里的订阅映射只用来判断文章是否属于受监控的公众号。
    }
    content = article.get("contentText")
    if isinstance(content, str) and content.strip():
        item["content"] = content
    return item


def collect_wechat(
    keywords: list[dict], config: dict, settings: Settings
) -> tuple[list[dict], list[str]]:
    """取 zlzchat 已订阅公众号的文章；公众号没有关键词，keywords 不参与采集。"""
    del keywords
    monitored_accounts = wechat_monitored_accounts(config)
    items: list[dict] = []
    errors: list[str] = []

    warned_accounts: set[str] = set()

    def warn_unmapped(account: str) -> None:
        """同一个没有订阅的公众号只提示一次，避免每篇文章刷屏。"""
        if account in warned_accounts:
            return
        warned_accounts.add(account)
        log_warning(
            f"公众号「{account}」没有匹配的主题订阅，文章已跳过；"
            f"请到后台页面添加该公众号的订阅"
        )

    # feedList 失败是信源级错误，交给 run_source 统一记录并上报。
    feed_payload = run_wechat_api(settings, "/api/open/feedList", {})
    for feed in feed_payload["data"]["list"]:
        if not isinstance(feed, dict):
            message = "公众号列表里有不是对象的条目，已跳过"
            log_error(message)
            errors.append(message)
            continue
        wxs_id = feed.get("wxsId")
        feed_name_value = feed.get("mpName")
        feed_name = (
            feed_name_value.strip()
            if isinstance(feed_name_value, str) and feed_name_value.strip()
            else None
        )
        label = feed_name or (wxs_id if isinstance(wxs_id, str) and wxs_id.strip() else "未知公众号")
        if not isinstance(wxs_id, str) or not wxs_id.strip():
            message = f"公众号「{label}」缺少 wxsId，已跳过"
            log_error(message)
            errors.append(message)
            continue
        if feed_name is not None and feed_name not in monitored_accounts:
            # 先提示一次；文章仍按实际作者名逐条判断是否受监控，不自动建订阅。
            warn_unmapped(feed_name)

        try:
            payload = run_wechat_api(
                settings,
                "/api/open/getFeedArticleList",
                {"wxsId": wxs_id, "pageSize": WECHAT_PAGE_SIZE},
            )
        except Exception as exc:
            message = f"公众号「{label}」：{exc}"
            log_error(message)
            errors.append(message)
            continue

        for index, article in enumerate(payload["data"]["list"]):
            author_value = article.get("mpName") if isinstance(article, dict) else None
            author = (
                author_value.strip()
                if isinstance(author_value, str) and author_value.strip()
                else feed_name
            )
            if author is None:
                message = f"公众号「{label}」第 {index + 1} 条缺少 mpName，已跳过"
                log_error(message)
                errors.append(message)
                continue
            if author not in monitored_accounts:
                warn_unmapped(author)
                continue
            try:
                items.append(build_wechat_item(article, author))
            except ValueError as exc:
                message = f"公众号「{label}」第 {index + 1} 条无效：{exc}"
                log_error(message)
                errors.append(message)
    return items, errors


# 信源采集器注册表：推送、重试和失败上报都复用这里。
SOURCE_COLLECTORS = {"bilibili": collect_bilibili, "x": collect_x, "wechat": collect_wechat}

# 字幕只在支持的信源上取；X 没有字幕概念，不在这里登记。
TRANSCRIPT_FETCHERS = {"bilibili": fetch_bilibili_transcript}


INGEST_COUNT_KEYS = ("inserted", "updated", "unchanged", "invalid")


def absorb_ingest_response(response: object) -> dict[str, int]:
    """校验入库响应并返回计数；字幕更新也要检查 invalid，不能吞掉。"""
    if not isinstance(response, dict) or response.get("ok") is not True:
        raise RuntimeError(f"入库接口返回异常：{_preview(response)}")
    counts: dict[str, int] = {}
    for key in INGEST_COUNT_KEYS:
        value = response.get(key, 0)
        if not _is_int(value) or value < 0:
            raise RuntimeError(f"入库接口返回的 {key} 不合法：{value!r}")
        counts[key] = value
    return counts


def merge_ingest_counts(stats: SourceStats, counts: dict[str, int]) -> None:
    for key, value in counts.items():
        setattr(stats, key, getattr(stats, key) + value)


def _is_unknown_id_error(exc: HttpError) -> bool:
    if exc.status != 400 or not isinstance(exc.payload, dict):
        return False
    return exc.payload.get("error") in {"unknown_tag_ids", "unknown_keyword_id"}


def remap_tag_ids(items: list[dict], config: dict) -> None:
    """配置刷新后按 keywordId 找回标签；关键词被删掉的条目保持原样，重试失败即上报。"""
    tag_by_keyword: dict[int, int] = {}
    for keyword in config.get("keywords", []):
        if not isinstance(keyword, dict):
            continue
        keyword_id = keyword.get("keywordId")
        tag_id = keyword.get("tagId")
        if _is_int(keyword_id) and _is_int(tag_id):
            tag_by_keyword[keyword_id] = tag_id
    for item in items:
        keyword_id = item.get("keywordId")
        if keyword_id in tag_by_keyword:
            item["tagIds"] = [tag_by_keyword[keyword_id]]


def post_ingest(source: str, items: list[dict], started_at: str, settings: Settings) -> object:
    return request_json(
        settings,
        "POST",
        "/api/ingest",
        {"source": source, "items": items, "startedAt": started_at},
        timeout=INGEST_TIMEOUT_SECONDS,
    )


def push_source(
    source: str,
    items: list[dict],
    stats: SourceStats,
    config: dict,
    settings: Settings,
    started_at: str,
    count_stats: bool = True,
    pushed_items: list[dict] | None = None,
) -> None:
    """把条目分批推给服务端。

    count_stats=False 用于字幕更新：同一条目第二次推送不能被算成新增，
    否则失败上报里的「已入库」会重复计数。pushed_items 收集服务端接受的批次，
    字幕只对真正推成功的条目取，避免失败批次触发无用的字幕请求。
    """
    invalid_total = 0
    if not items:
        # 成功但没有条目也要推空批，让服务端留下本轮 0 条的运行记录；
        # 失败信源不推空批，避免成功记录盖住后面的失败上报。
        if stats.errors:
            return
        counts = absorb_ingest_response(post_ingest(source, [], started_at, settings))
        if count_stats:
            merge_ingest_counts(stats, counts)
        invalid_total += counts["invalid"]
        if invalid_total:
            message = f"服务端判为无效 {invalid_total} 条"
            log_error(message)
            stats.errors.append(message)
        return

    refreshed = False
    try:
        for start in range(0, len(items), INGEST_MAX_ITEMS):
            batch = items[start : start + INGEST_MAX_ITEMS]
            try:
                response = post_ingest(source, batch, started_at, settings)
            except HttpError as exc:
                if not _is_unknown_id_error(exc) or refreshed:
                    raise
                log_warning("服务端提示标签或关键词编号已变化，重新取配置后重试一次")
                refreshed = True
                new_config = fetch_config(settings)
                remap_tag_ids(items, new_config)
                response = post_ingest(source, batch, started_at, settings)
            counts = absorb_ingest_response(response)
            if count_stats:
                merge_ingest_counts(stats, counts)
            invalid_total += counts["invalid"]
            if pushed_items is not None:
                pushed_items.extend(batch)
    finally:
        # 字幕更新同样要检查 invalid；count_stats=False 不能把无效条目悄悄吞掉。
        if invalid_total:
            message = f"服务端判为无效 {invalid_total} 条"
            log_error(message)
            stats.errors.append(message)


def report_source_failure(
    source: str, stats: SourceStats, settings: Settings, started_at: str
) -> None:
    if not stats.errors:
        return
    detail = "；".join(stats.errors)
    payload = {
        "source": source,
        # 与成功入库共用本轮开始时间，服务端才能把同一轮聚合到一行。
        "startedAt": started_at,
        "error": f"{detail}（已入库 {stats.stored_total} 条）",
    }
    try:
        response = request_json(
            settings,
            "POST",
            "/api/ingest/failure",
            payload,
            timeout=CONFIG_TIMEOUT_SECONDS,
        )
    except Exception as exc:
        log_error(f"上报 {source} 失败状态失败：{exc}")
        return
    if not isinstance(response, dict) or response.get("ok") is not True:
        log_error(f"上报 {source} 失败状态返回异常：{_preview(response)}")


def fetch_transcripts(
    source: str,
    items: list[dict],
    stats: SourceStats,
    settings: Settings,
) -> dict[str, str]:
    """按网址去重取字幕，返回 url → 字幕文本。

    同一条视频被多个关键词找到时只取一次字幕；没有字幕是正常结果，不记错误。
    任何字幕失败只记录并继续，不能影响已经成功推出的基础条目。
    """
    fetcher = TRANSCRIPT_FETCHERS.get(source)
    if fetcher is None:
        return {}
    transcripts: dict[str, str] = {}
    seen_urls: set[str] = set()
    for item in items:
        url = item.get("url")
        if not isinstance(url, str) or not url or url in seen_urls:
            continue
        seen_urls.add(url)
        try:
            transcript = fetcher(url, settings)
        except Exception as exc:
            message = f"字幕 {url}：{exc}"
            log_error(message)
            stats.errors.append(message)
            continue
        if transcript is None:
            continue
        transcripts[url] = transcript
        stats.transcripts += 1
    return transcripts


def attach_transcripts(items: list[dict], transcripts: dict[str, str]) -> None:
    """inline 模式：同一条视频的每个条目都带同一份字幕，然后只推一次。"""
    for item in items:
        url = item.get("url")
        if isinstance(url, str) and url in transcripts:
            item["transcript"] = transcripts[url]


def build_transcript_updates(items: list[dict], transcripts: dict[str, str]) -> list[dict]:
    """update 模式：按网址去重，用同样的身份补推带 transcript 的条目。"""
    updates: list[dict] = []
    seen_urls: set[str] = set()
    for item in items:
        url = item.get("url")
        if not isinstance(url, str) or not url or url in seen_urls:
            continue
        seen_urls.add(url)
        transcript = transcripts.get(url)
        if transcript is None:
            continue
        update = dict(item)
        update["transcript"] = transcript
        updates.append(update)
    return updates


def run_source(source: str, keywords: list[dict], config: dict, settings: Settings) -> SourceStats:
    stats = SourceStats(source=source)
    # 一轮一个开始时间：分批推送、字幕更新和失败上报都用它，服务端才能聚合成一轮。
    round_started_at = utc_now_iso()
    try:
        items, errors = SOURCE_COLLECTORS[source](keywords, config, settings)
    except Exception as exc:
        message = f"采集异常：{exc}"
        log_error(message)
        items, errors = [], [message]
    stats.errors.extend(errors)
    # 推送前先按服务端时效门槛丢掉超龄条目：既省服务端模型判断，也避免给老视频取字幕。
    items = filter_recent_items(items, settings.max_age_days)
    stats.collected = len(items)

    has_transcripts = source in TRANSCRIPT_FETCHERS
    if has_transcripts and settings.bilibili_subtitle_mode == "inline" and items:
        attach_transcripts(items, fetch_transcripts(source, items, stats, settings))

    pushed_items: list[dict] = []
    try:
        push_source(
            source,
            items,
            stats,
            config,
            settings,
            round_started_at,
            pushed_items=pushed_items,
        )
    except Exception as exc:
        message = f"推送失败：{exc}"
        log_error(message)
        stats.errors.append(message)

    # update 两段式：基础条目先入库，再用同样的 url/externalId 加 transcript 推一次。
    # 只对服务端接受的批次取字幕，推送失败的批次不发起字幕请求。
    if has_transcripts and settings.bilibili_subtitle_mode == "update":
        transcripts = fetch_transcripts(source, pushed_items, stats, settings)
        updates = build_transcript_updates(pushed_items, transcripts)
        if updates:
            try:
                push_source(
                    source,
                    updates,
                    stats,
                    config,
                    settings,
                    round_started_at,
                    count_stats=False,
                )
            except Exception as exc:
                message = f"字幕推送失败：{exc}"
                log_error(message)
                stats.errors.append(message)

    if stats.errors:
        report_source_failure(source, stats, settings, round_started_at)
    return stats


def group_keywords(config: dict) -> list[tuple[str, list[dict]]]:
    groups: dict[str, list[dict]] = {}
    order: list[str] = []
    for keyword in config.get("keywords", []):
        if not isinstance(keyword, dict):
            log_error("配置里有不是对象的关键词，已跳过")
            continue
        source = keyword.get("source")
        if not isinstance(source, str) or not source:
            log_error(f"关键词缺少信源，已跳过：{_preview(keyword)}")
            continue
        if source not in groups:
            groups[source] = []
            order.append(source)
        groups[source].append(keyword)
    # spec 要求依次采集 B站、X、公众号；未知信源才按配置顺序兜底。
    fixed = [source for source in SOURCE_ORDER if source in groups]
    remaining = [source for source in order if source not in SOURCE_ORDER]
    return [(source, groups[source]) for source in fixed + remaining]


def plan_sources(config: dict, settings: Settings) -> list[tuple[str, list[dict]]]:
    """在关键词分组之外补上公众号：它没有关键词，由配置里的订阅驱动。

    密钥缺失时整轮跳过公众号，也不上报成功或失败；其它信源照常运行。
    """
    planned = [(source, keywords) for source, keywords in group_keywords(config) if source != "wechat"]
    if settings.zlzchat_api_key:
        planned.append(("wechat", []))
    else:
        log_warning("未设置 ZLZCHAT_API_KEY，跳过公众号采集")
    return planned


def summary_line(all_stats: list[SourceStats]) -> str:
    if not all_stats:
        return "汇总：没有可运行的信源。"
    parts: list[str] = []
    for stats in all_stats:
        name = SOURCE_NAMES.get(stats.source, stats.source)
        # 没有字幕采集器的信源不显示「字幕 0」，避免误导。
        transcript = f"，字幕 {stats.transcripts}" if stats.source in TRANSCRIPT_FETCHERS else ""
        if stats.errors:
            parts.append(
                f"{name} 失败（采集 {stats.collected} 条，已入库 {stats.stored_total} 条"
                f"{transcript}，错误 {len(stats.errors)} 个）"
            )
        else:
            parts.append(
                f"{name} 成功（采集 {stats.collected} 条，新增 {stats.inserted}，更新 {stats.updated}，"
                f"未变 {stats.unchanged}{transcript}）"
            )
    failed = sum(1 for stats in all_stats if stats.errors)
    return (
        "汇总："
        + "；".join(parts)
        + f"；共 {len(all_stats)} 个信源，成功 {len(all_stats) - failed}，失败 {failed}。"
    )


def main() -> int:
    try:
        settings = load_settings()
    except SettingsError as exc:
        print(f"读取本地配置失败：{exc}", file=sys.stderr)
        return 1
    if not settings.ingest_token:
        print("缺少 INGEST_TOKEN：请设置环境变量或仓库根 .env", file=sys.stderr)
        return 1

    try:
        config = fetch_config(settings)
        settings = replace(
            settings,
            max_age_days=_positive_int_or(config.get("maxAgeDays"), DEFAULT_MAX_AGE_DAYS, "maxAgeDays"),
        )
    except Exception as exc:
        print(f"从服务端取配置失败：{exc}", file=sys.stderr)
        return 1

    all_stats: list[SourceStats] = []
    for source, keywords in plan_sources(config, settings):
        if source not in SOURCE_COLLECTORS:
            log_warning(f"信源 {source} 尚未实现，跳过 {len(keywords)} 个关键词")
            continue
        try:
            stats = run_source(source, keywords, config, settings)
        except Exception as exc:
            # 兜底：任何未预料的异常也只毁掉这个信源，不能拖垮整轮。
            message = f"未预期错误：{exc}"
            log_error(message)
            stats = SourceStats(source=source, errors=[message])
            report_source_failure(source, stats, settings, utc_now_iso())
        all_stats.append(stats)

    print(summary_line(all_stats))
    # 单个信源失败不影响退出码；只有配置读取这类整轮错误才返回 1。
    return 0


if __name__ == "__main__":
    sys.exit(main())
