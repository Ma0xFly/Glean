"""pusher/push.py 的外部行为测试。

只从进程边界观察：假的 agent-reach 可执行文件 + 本机 http.server 假入库接口。
不访问真实的 B站、X 或运行中的 Glean 服务端。
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode

PUSH_PY = Path(__file__).resolve().parent / "push.py"
TOKEN = "test-token"
# 只用于测试的假密钥，不连接真实 zlzchat。
WECHAT_KEY = "test-zlzchat-key-123"
WECHAT_TIMEZONE = timezone(timedelta(hours=8))


def make_config(keywords, **overrides):
    config = {
        "keywords": keywords,
        "engagementLimits": [],
        "tagsWithoutLimits": [],
        "wechatSubscriptions": [],
        "xSearchIntervalSeconds": 30,
        "xKeywordLimit": 6,
        "maxAgeDays": 20,
    }
    config.update(overrides)
    return config


def bili_keyword(keyword_id, tag_id=1, term="herdr", order="favorite", window_days=30, fetch_limit=20):
    return {
        "keywordId": keyword_id,
        "topicId": 1,
        "topic": "AI 使用",
        "tagId": tag_id,
        "tag": "herdr",
        "source": "bilibili",
        "searchTerm": term,
        "order": order,
        "windowDays": window_days,
        "fetchLimit": fetch_limit,
    }


def bili_entry(index, **raw_overrides):
    raw = {
        "bvid": f"BV{index}",
        "play": 10,
        "review": 2,
        "favorites": 3,
        "like": 1,
        "danmaku": 99,
    }
    raw.update(raw_overrides)
    return {
        "title": f"视频 {index}",
        "url": f"https://www.bilibili.com/video/BV{index}",
        "author": "UP",
        "published_at": (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "text": "简介",
        "raw": raw,
    }


def reach_ok(items):
    return {"ok": True, "items": items}


def reach_error(code, message="出错了"):
    return {"ok": False, "error": {"code": code, "message": message}}


def wechat_replay_key(path, **params):
    """和假 ssh 一致：按路径 + 去掉 key 后排序的查询参数查找回放。"""
    return path + "?" + urlencode(sorted(params.items()))


def wechat_list(*entries):
    return {"code": 200, "msg": "ok", "data": {"list": list(entries)}}


def wechat_feed(wxs_id="MP_WXS_1", mp_name="数字生命卡兹克"):
    return {"feedId": wxs_id, "wxsId": wxs_id, "mpName": mp_name, "mpIntro": "测试公众号"}


def wechat_article(
    index,
    *,
    title=None,
    mp_name="数字生命卡兹克",
    publish_time=None,
    content="正文",
    doc_url=None,
):
    if publish_time is None:
        recent = datetime.now(WECHAT_TIMEZONE) - timedelta(days=1)
        publish_time = recent.replace(hour=0, minute=2, second=0, microsecond=0).strftime("%Y-%m-%d %H:%M:%S")
    return {
        "articlesId": f"A{index}",
        "title": f"文章 {index}" if title is None else title,
        "docUrl": doc_url or f"https://mp.weixin.qq.com/s/a{index}",
        "publishTime": publish_time,
        "contentText": content,
        "mpName": mp_name,
    }


def wechat_subscription(topic_id, account_name):
    return {
        "topicId": topic_id,
        "topic": f"主题 {topic_id}",
        "accountName": account_name,
        "accountId": None,
    }


_MISSING = object()


def x_keyword(keyword_id, tag_id=10, term="herdr", min_likes=None, since_date=None):
    return {
        "keywordId": keyword_id,
        "topicId": 1,
        "topic": "AI 使用",
        "tagId": tag_id,
        "tag": "X 标签",
        "source": "x",
        "searchTerm": term,
        "minLikes": min_likes,
        "sinceDate": since_date,
    }


def x_entry(
    index,
    *,
    text="X 帖子正文",
    author="alice",
    published_at=None,
    like_count=10,
    views="1234",
    likes=_MISSING,
    raw_id=_MISSING,
    url=None,
):
    if published_at is None:
        published_at = format_datetime(datetime.now(timezone.utc) - timedelta(days=1))
    raw = {}
    if raw_id is not _MISSING:
        raw["id"] = raw_id
    if like_count is not _MISSING:
        raw["like_count"] = like_count
    if likes is not _MISSING:
        raw["likes"] = likes
    if views is not _MISSING:
        raw["views"] = views
    return {
        "title": None,
        "url": url or f"https://x.com/alice/status/{index}",
        "author": author,
        "published_at": published_at,
        "text": text,
        "raw": raw,
    }


def default_ingest_response(payload):
    items = payload.get("items", []) if isinstance(payload, dict) else []
    count = len(items)
    return {
        "ok": True,
        "source": payload.get("source") if isinstance(payload, dict) else None,
        "received": count,
        "inserted": count,
        "updated": 0,
        "unchanged": 0,
        "invalid": 0,
        "runId": 1,
        "results": [],
    }


class FakeIngestServer:
    def __init__(self, configs, token=TOKEN):
        # 深拷贝：重取配置时服务端返回的是快照，不应被客户端测试代码改到。
        self.configs = [json.loads(json.dumps(config)) for config in configs]
        self.token = token
        self.config_calls = 0
        self.config_requests = []
        self.ingest_requests = []
        self.failure_requests = []
        self.events = []
        self.ingest_responder = None
        self.url = ""
        self._httpd = None
        self._thread = None

    def start(self):
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status, payload):
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _authorized(self):
                return self.headers.get("Authorization") == f"Bearer {owner.token}"

            def _read_body(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                try:
                    return json.loads(raw or b"null")
                except json.JSONDecodeError:
                    return None

            def do_GET(self):
                if self.path != "/api/ingest/config":
                    self._send(404, {"error": "not_found"})
                    return
                owner.config_requests.append(self.headers.get("Authorization"))
                owner.events.append(("config", self.headers.get("Authorization")))
                if not self._authorized():
                    self._send(401, {"error": "unauthorized"})
                    return
                index = min(owner.config_calls, len(owner.configs) - 1)
                owner.config_calls += 1
                self._send(200, owner.configs[index])

            def do_POST(self):
                payload = self._read_body()
                if self.path not in ("/api/ingest", "/api/ingest/failure"):
                    self._send(404, {"error": "not_found"})
                    return
                if not self._authorized():
                    self._send(401, {"error": "unauthorized"})
                    return
                if self.path == "/api/ingest":
                    owner.ingest_requests.append(payload)
                    owner.events.append(("ingest", payload))
                    if owner.ingest_responder is not None:
                        status, response = owner.ingest_responder(len(owner.ingest_requests) - 1, payload)
                    else:
                        status, response = 200, default_ingest_response(payload)
                    self._send(status, response)
                    return
                owner.failure_requests.append(payload)
                owner.events.append(("failure", payload))
                self._send(200, {"ok": True, "id": 1})

        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._httpd.server_address[1]}"
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self):
        if self._httpd is None:
            return
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)


FAKE_REACH_SOURCE = """#!/usr/bin/env python3
import json
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
with open(here / "calls.jsonl", "a", encoding="utf-8") as log:
    log.write(json.dumps(sys.argv[1:], ensure_ascii=False) + "\\n")
responses = json.loads((here / "responses.json").read_text(encoding="utf-8"))
defaults = json.loads((here / "defaults.json").read_text(encoding="utf-8"))
action = sys.argv[2] if len(sys.argv) > 2 else ""
target = sys.argv[3] if len(sys.argv) > 3 else ""
key = f"{action}:{target}"
envelope = responses.get(key, defaults.get(action))
if isinstance(envelope, list):
    # 同一个命令连续调用可以按顺序回放，用于字幕先 NOT_FOUND 再成功的场景。
    counters_path = here / "counters.json"
    try:
        counters = json.loads(counters_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        counters = {}
    index = counters.get(key, 0)
    counters[key] = index + 1
    counters_path.write_text(json.dumps(counters), encoding="utf-8")
    envelope = envelope[min(index, len(envelope) - 1)]
if envelope is None:
    envelope = {"ok": False, "error": {"code": "FAKE_MISSING", "message": f"no replay for {action}:{target}"}}
print(json.dumps(envelope, ensure_ascii=False))
sys.exit(0 if envelope.get("ok") else 1)
"""


class FakeAgentReach:
    def __init__(self, directory, responses, defaults=None):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        # defaults 按动作兜底（如 subtitle 统一回 NOT_FOUND），避免为成百上千条
        # 视频逐个手写回放；精确的 action:target 仍然优先。
        (self.directory / "responses.json").write_text(
            json.dumps(responses, ensure_ascii=False), encoding="utf-8"
        )
        (self.directory / "defaults.json").write_text(
            json.dumps(defaults or {}, ensure_ascii=False), encoding="utf-8"
        )
        self.calls_path = self.directory / "calls.jsonl"
        self.bin = self.directory / "agent-reach"
        self.bin.write_text(FAKE_REACH_SOURCE, encoding="utf-8")
        self.bin.chmod(0o755)

    def calls(self):
        if not self.calls_path.exists():
            return []
        return [
            json.loads(line)
            for line in self.calls_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]


FAKE_SSH_SOURCE = r'''#!/usr/bin/env python3
import json
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse

here = Path(__file__).resolve().parent
with open(here / "calls.jsonl", "a", encoding="utf-8") as log:
    log.write(json.dumps(sys.argv[1:], ensure_ascii=False) + "\n")
stdin_text = sys.stdin.read()
with open(here / "stdin.jsonl", "a", encoding="utf-8") as log:
    log.write(json.dumps(stdin_text, ensure_ascii=False) + "\n")

url = None
for line in stdin_text.splitlines():
    if not line.startswith("url = "):
        continue
    value = line[len("url = "):].strip()
    if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        value = value[1:-1]
    url = value.replace('\\"', '"').replace('\\\\', '\\')
    break

if url is None:
    print(json.dumps({"code": 400, "msg": "fake ssh: missing url"}))
    sys.exit(0)

parsed = urlparse(url)
pairs = sorted((key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True) if key != "key")
replay_key = parsed.path + "?" + urlencode(pairs)
responses = json.loads((here / "responses.json").read_text(encoding="utf-8"))
envelope = responses.get(replay_key)
if envelope is None:
    envelope = {"code": 404, "msg": "fake ssh: no replay for " + replay_key}
print(json.dumps(envelope, ensure_ascii=False))
sys.exit(0)
'''


class FakeSsh:
    """假的 ssh：记录 argv 和 stdin，按 curl 配置文件里的 URL 回放 JSON。"""

    def __init__(self, directory, responses):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        (self.directory / "responses.json").write_text(
            json.dumps(responses, ensure_ascii=False), encoding="utf-8"
        )
        self.calls_path = self.directory / "calls.jsonl"
        self.stdin_path = self.directory / "stdin.jsonl"
        self.bin = self.directory / "fake-ssh"
        self.bin.write_text(FAKE_SSH_SOURCE, encoding="utf-8")
        self.bin.chmod(0o755)

    def calls(self):
        if not self.calls_path.exists():
            return []
        return [
            json.loads(line)
            for line in self.calls_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

    def stdins(self):
        if not self.stdin_path.exists():
            return []
        return [
            json.loads(line)
            for line in self.stdin_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]


class PusherTest(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmpdir.name)
        self.server = None

    def tearDown(self):
        if self.server is not None:
            self.server.stop()
        self._tmpdir.cleanup()

    def start_server(self, configs, token=TOKEN):
        self.server = FakeIngestServer(configs, token=token).start()
        return self.server

    def make_reach(self, responses, defaults=None):
        return FakeAgentReach(self.tmp / "reach", responses, defaults=defaults)

    def make_ssh(self, responses):
        return FakeSsh(self.tmp / "ssh", responses)

    def wechat_env(self, ssh, key=WECHAT_KEY):
        env = {"WECHAT_SSH_BIN": str(ssh.bin)}
        if key is not None:
            env["ZLZCHAT_API_KEY"] = key
        return env

    def run_pusher(self, script=PUSH_PY, token=TOKEN, url=None, bin_path=None, env_overrides=None):
        env = os.environ.copy()
        for key in (
            "GLEAN_URL",
            "INGEST_TOKEN",
            "AGENT_REACH_BIN",
            "BILIBILI_SUBTITLE_MODE",
            "WECHAT_API_BASE",
            "WECHAT_SSH_BIN",
            "WECHAT_SSH_ALIAS",
            "ZLZCHAT_API_KEY",
            "NO_PROXY",
            "no_proxy",
        ):
            env.pop(key, None)
        if token is not None:
            env["INGEST_TOKEN"] = token
        if url is not None:
            env["GLEAN_URL"] = url
        if bin_path is not None:
            env["AGENT_REACH_BIN"] = str(bin_path)
        if env_overrides:
            env.update(env_overrides)
        # 避免开发机的 HTTP 代理把发往假服务的请求带走。
        env["NO_PROXY"] = "127.0.0.1,localhost"
        env["no_proxy"] = "127.0.0.1,localhost"
        return subprocess.run(
            [sys.executable, str(script)],
            env=env,
            cwd=str(self.tmp),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )

    def assert_one_summary_line(self, completed):
        self.assertEqual(completed.returncode, 0, completed.stderr)
        lines = [line for line in completed.stdout.strip().splitlines() if line.strip()]
        self.assertEqual(len(lines), 1, completed.stdout)
        return lines[0]

    def test_order_mapping_arguments_and_empty_success(self):
        keywords = [
            bili_keyword(1, tag_id=1, term="favorite-term", order="favorite", window_days=30, fetch_limit=20),
            bili_keyword(2, tag_id=2, term="comment-term", order="comment", window_days=7, fetch_limit=5),
            bili_keyword(3, tag_id=3, term="like-term", order="like"),
            bili_keyword(4, tag_id=4, term="latest-term", order="latest"),
            bili_keyword(5, tag_id=5, term="totalrank-term", order="totalrank"),
        ]
        self.start_server([make_config(keywords)])
        reach = self.make_reach({f"search:{kw['searchTerm']}": reach_ok([]) for kw in keywords})

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("采集 0 条", summary)
        self.assertEqual(self.server.config_requests, [f"Bearer {TOKEN}"])
        self.assertEqual(self.server.failure_requests, [])
        # 成功但没条目：仍然推一个空批，留下 0 条的成功运行记录。
        self.assertEqual(
            [(request["source"], request["items"]) for request in self.server.ingest_requests],
            [("bilibili", [])],
        )
        self.assertRegex(self.server.ingest_requests[0]["startedAt"], r"^\d{4}-\d{2}-\d{2}T.*\.\d{3}Z$")

        calls = {call[2]: call for call in reach.calls()}
        self.assertEqual(
            calls["favorite-term"],
            ["bilibili", "search", "favorite-term", "--limit", "20", "--order", "stow", "--days", "30"],
        )
        self.assertEqual(
            calls["comment-term"],
            ["bilibili", "search", "comment-term", "--limit", "5", "--order", "scores", "--days", "7"],
        )
        self.assertEqual(
            calls["like-term"],
            ["bilibili", "search", "like-term", "--limit", "20", "--order", "click", "--days", "30"],
        )
        self.assertEqual(
            calls["latest-term"],
            ["bilibili", "search", "latest-term", "--limit", "20", "--order", "pubdate", "--days", "30"],
        )
        self.assertEqual(
            calls["totalrank-term"],
            ["bilibili", "search", "totalrank-term", "--limit", "20", "--days", "30"],
        )

    def test_batches_at_most_500_and_maps_item_fields(self):
        keyword = bili_keyword(42, tag_id=7, term="herdr", order="favorite", window_days=30, fetch_limit=500)
        self.start_server([make_config([keyword], maxAgeDays=3650)])

        special = {
            "title": "特殊视频",
            "url": "https://www.bilibili.com/video/BVspecial",
            "author": "UP主",
            "published_at": "2026-12-02T03:04:05Z",
            "text": "这是简介",
            "raw": {
                "bvid": "BVspecial",
                "play": 100,
                "review": 7,
                "favorites": 9,
                "like": 3,
                "danmaku": 999,
            },
        }
        partial = {
            "title": "部分字段",
            "url": "https://www.bilibili.com/video/BVpartial",
            "author": None,
            "published_at": None,
            "text": None,
            "raw": {"bvid": "BVpartial", "play": "100", "review": 8, "danmaku": 10},
        }
        entries = [special, partial] + [bili_entry(index) for index in range(2, 501)]
        reach = self.make_reach(
            {"search:herdr": reach_ok(entries)},
            defaults={"subtitle": reach_error("NOT_FOUND", "这些视频没有字幕")},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("采集 501 条", summary)
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual([len(request["items"]) for request in self.server.ingest_requests], [500, 1])
        self.assertTrue(all(len(request["items"]) <= 500 for request in self.server.ingest_requests))
        # 同一轮拆成多批也要共用一个 startedAt；服务端据此聚合计数。
        self.assertEqual(
            len({request["startedAt"] for request in self.server.ingest_requests}),
            1,
        )

        first = self.server.ingest_requests[0]["items"][0]
        self.assertEqual(first["title"], "特殊视频")
        self.assertEqual(first["url"], "https://www.bilibili.com/video/BVspecial")
        self.assertEqual(first["author"], "UP主")
        self.assertEqual(first["publishedAt"], "2026-12-02T03:04:05Z")
        self.assertEqual(first["summary"], "这是简介")
        self.assertEqual(first["externalId"], "BVspecial")
        self.assertEqual(first["tagIds"], [7])
        self.assertEqual(first["keywordId"], 42)
        self.assertEqual(first["searchTerm"], "herdr")
        self.assertEqual(first["collectionMethod"], "keyword")
        self.assertEqual(
            first["collectionConditions"],
            {"order": "favorite", "windowDays": 30, "fetchLimit": 500},
        )
        # review 才是评论数；danmaku 再大也不能混进来，缺失字段不能补 0。
        self.assertEqual(first["engagement"], {"play": 100, "comment": 7, "favorite": 9, "like": 3})
        self.assertNotIn("danmaku", first["engagement"])

        partial_item = self.server.ingest_requests[0]["items"][1]
        self.assertEqual(partial_item["engagement"], {"comment": 8})
        self.assertIsNone(partial_item["author"])
        self.assertIsNone(partial_item["publishedAt"])
        self.assertIsNone(partial_item["summary"])

    def test_keyword_errors_are_isolated_then_source_failure_reported(self):
        keywords = [
            bili_keyword(1, tag_id=1, term="bogus-term", order="bogus"),
            bili_keyword(2, tag_id=2, term="good"),
            bili_keyword(3, tag_id=3, term="missing"),
            bili_keyword(4, tag_id=4, term="missing-order", order=None),
        ]
        self.start_server([make_config(keywords)])
        reach = self.make_reach(
            {
                "search:good": reach_ok([bili_entry(1), bili_entry(2)]),
                "search:missing": reach_error("NOT_FOUND", "没有找到结果"),
            },
            defaults={"subtitle": reach_error("NOT_FOUND", "这些视频没有字幕")},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 失败", summary)
        self.assertIn("失败 1", summary)
        self.assertIn("字幕 0", summary)
        self.assertIn("未知排序", completed.stderr)
        self.assertIn("缺少排序", completed.stderr)
        self.assertIn("NOT_FOUND", completed.stderr)

        # 排序缺失或未知的关键词都不调用 Agent-Reach，其他关键词照常跑。
        self.assertEqual(
            [call[2] for call in reach.calls() if call[1] == "search"],
            ["good", "missing"],
        )
        self.assertEqual(len(self.server.ingest_requests), 1)
        pushed = self.server.ingest_requests[0]["items"]
        self.assertEqual([item["tagIds"] for item in pushed], [[2], [2]])

        events = [name for name, _ in self.server.events if name != "config"]
        self.assertEqual(events, ["ingest", "failure"])
        failure = self.server.failure_requests[0]
        self.assertEqual(failure["source"], "bilibili")
        self.assertIn("NOT_FOUND", failure["error"])
        self.assertIn("未知排序", failure["error"])
        self.assertIn("缺少排序", failure["error"])
        self.assertIn("已入库 2 条", failure["error"])
        # 失败上报复用成功入库的 startedAt，服务端才能聚合到同一轮。
        self.assertEqual(failure["startedAt"], self.server.ingest_requests[0]["startedAt"])

    def test_unknown_tag_ids_refetches_config_and_retries_once(self):
        old_config = make_config([bili_keyword(7, tag_id=1, term="herdr")])
        new_config = make_config([bili_keyword(7, tag_id=2, term="herdr")])
        self.start_server([old_config, new_config])

        def responder(index, payload):
            if index == 0:
                return 400, {"error": "unknown_tag_ids", "tagIds": [1]}
            return 200, default_ingest_response(payload)

        self.server.ingest_responder = responder
        reach = self.make_reach(
            {"search:herdr": reach_ok([bili_entry(1)])},
            defaults={"subtitle": reach_error("NOT_FOUND", "这个视频没有字幕")},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertEqual(self.server.config_calls, 2)
        self.assertEqual(len(self.server.ingest_requests), 2)
        self.assertEqual(self.server.ingest_requests[0]["items"][0]["tagIds"], [1])
        self.assertEqual(self.server.ingest_requests[1]["items"][0]["tagIds"], [2])
        self.assertEqual(self.server.failure_requests, [])
        self.assertIn("重新取配置", completed.stderr)

    def test_unknown_keyword_id_retries_only_once_then_reports_failure(self):
        self.start_server([make_config([bili_keyword(7, tag_id=1, term="herdr")])])

        def responder(index, payload):
            return 400, {"error": "unknown_keyword_id", "keywordId": 7, "keywordIds": [7]}

        self.server.ingest_responder = responder
        reach = self.make_reach(
            {"search:herdr": reach_ok([bili_entry(1)])},
            defaults={"subtitle": reach_error("NOT_FOUND", "这个视频没有字幕")},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 失败", summary)
        self.assertEqual(self.server.config_calls, 2)
        self.assertEqual(len(self.server.ingest_requests), 2)
        self.assertEqual(len(self.server.failure_requests), 1)
        failure = self.server.failure_requests[0]
        self.assertIn("unknown_keyword_id", failure["error"])
        self.assertIn("已入库 0 条", failure["error"])
        self.assertIn("unknown_keyword_id", completed.stderr)

    def test_subtitle_is_pushed_after_base_item_with_same_identity(self):
        keyword = bili_keyword(11, tag_id=3, term="字幕关键词")
        self.start_server([make_config([keyword])])
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:字幕关键词": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": reach_ok([{"text": "这是字幕正文"}]),
            }
        )

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides={"BILIBILI_SUBTITLE_MODE": "update"},
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 1", summary)
        self.assertEqual(self.server.failure_requests, [])
        # 两段式：先推不带字幕的基础条目，再用同一身份推一次带字幕的更新。
        self.assertEqual(len(self.server.ingest_requests), 2)
        self.assertEqual(
            self.server.ingest_requests[0]["startedAt"],
            self.server.ingest_requests[1]["startedAt"],
        )
        base = self.server.ingest_requests[0]
        self.assertEqual(base["source"], "bilibili")
        self.assertEqual(len(base["items"]), 1)
        self.assertNotIn("transcript", base["items"][0])

        updated = self.server.ingest_requests[1]["items"]
        self.assertEqual(len(updated), 1)
        self.assertEqual(updated[0]["transcript"], "这是字幕正文")
        for field in ("url", "externalId", "tagIds", "keywordId"):
            self.assertEqual(updated[0][field], base["items"][0][field])

        self.assertEqual(
            [call[:3] for call in reach.calls()],
            [
                ["bilibili", "search", "字幕关键词"],
                ["bilibili", "subtitle", video_url],
            ],
        )

    def test_video_without_subtitles_is_a_normal_result(self):
        keyword = bili_keyword(12, tag_id=3, term="无字幕关键词")
        self.start_server([make_config([keyword])])
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:无字幕关键词": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": reach_error("NOT_FOUND", "该视频没有字幕"),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 0", summary)
        # 没字幕是正常结果：只推基础条目，不追加更新，也不上报失败。
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual(len(self.server.ingest_requests), 1)
        base_item = self.server.ingest_requests[0]["items"][0]
        self.assertEqual(base_item["url"], video_url)
        self.assertEqual(base_item["externalId"], "BV1")
        self.assertNotIn("transcript", base_item)
        self.assertIn(["bilibili", "subtitle", video_url], [call[:3] for call in reach.calls()])

    def test_subtitle_error_keeps_base_items_and_still_pushes_other_updates(self):
        keyword = bili_keyword(13, tag_id=3, term="字幕混合关键词")
        self.start_server([make_config([keyword])])
        good_url = "https://www.bilibili.com/video/BV2"
        reach = self.make_reach(
            {
                "search:字幕混合关键词": reach_ok([bili_entry(1), bili_entry(2)]),
                "subtitle:https://www.bilibili.com/video/BV1": reach_error("TIMEOUT", "字幕接口超时"),
                f"subtitle:{good_url}": reach_ok([{"text": "第二条视频的字幕"}]),
            }
        )

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides={"BILIBILI_SUBTITLE_MODE": "update"},
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 失败", summary)
        self.assertIn("字幕 1", summary)
        # 基础条目必须全部先入库，硬错误不能把它们丢掉。
        self.assertEqual(len(self.server.ingest_requests), 2)
        base_items = self.server.ingest_requests[0]["items"]
        self.assertEqual([item["externalId"] for item in base_items], ["BV1", "BV2"])
        # 出错的那条不更新，但另一条成功的字幕照常更新。
        updates = self.server.ingest_requests[1]["items"]
        self.assertEqual([item["externalId"] for item in updates], ["BV2"])
        self.assertEqual(updates[0]["transcript"], "第二条视频的字幕")
        failure = self.server.failure_requests[0]
        self.assertEqual(failure["source"], "bilibili")
        self.assertIn("TIMEOUT", failure["error"])
        self.assertIn("字幕接口超时", failure["error"])
        self.assertIn("已入库 2 条", failure["error"])
        self.assertIn("TIMEOUT", completed.stderr)

    def test_duplicate_video_urls_fetch_and_update_subtitles_once(self):
        keywords = [
            bili_keyword(1, tag_id=1, term="关键词甲"),
            bili_keyword(2, tag_id=2, term="关键词乙"),
        ]
        self.start_server([make_config(keywords)])
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:关键词甲": reach_ok([bili_entry(1)]),
                "search:关键词乙": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": reach_ok([{"text": "只看一次的字幕"}]),
            }
        )

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides={"BILIBILI_SUBTITLE_MODE": "update"},
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 1", summary)
        self.assertEqual(self.server.failure_requests, [])
        # 两个关键词各找到同一条视频：基础条目两条都推，字幕只取一次、只更新一次。
        self.assertEqual(len(self.server.ingest_requests), 2)
        self.assertEqual(len(self.server.ingest_requests[0]["items"]), 2)
        self.assertEqual(len(self.server.ingest_requests[1]["items"]), 1)
        subtitle_calls = [call[:3] for call in reach.calls() if call[1] == "subtitle"]
        self.assertEqual(subtitle_calls, [["bilibili", "subtitle", video_url]])

    def test_inline_subtitle_mode_attaches_transcripts_before_one_push(self):
        keywords = [
            bili_keyword(71, tag_id=1, term="内联甲"),
            bili_keyword(72, tag_id=2, term="内联乙"),
        ]
        self.start_server([make_config(keywords)])
        video_one = "https://www.bilibili.com/video/BV1"
        video_two = "https://www.bilibili.com/video/BV2"
        reach = self.make_reach(
            {
                "search:内联甲": reach_ok([bili_entry(1)]),
                "search:内联乙": reach_ok([bili_entry(1), bili_entry(2)]),
                f"subtitle:{video_one}": reach_ok([{"text": "第一条字幕"}]),
                f"subtitle:{video_two}": reach_ok([{"text": "第二条字幕"}]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 2", summary)
        self.assertEqual(self.server.failure_requests, [])
        # inline 默认模式：所有字幕先取好，再一次性推送；同一条视频的两个条目共用字幕。
        self.assertEqual(len(self.server.ingest_requests), 1)
        items = self.server.ingest_requests[0]["items"]
        self.assertEqual([item["externalId"] for item in items], ["BV1", "BV1", "BV2"])
        self.assertEqual(
            [item["transcript"] for item in items],
            ["第一条字幕", "第一条字幕", "第二条字幕"],
        )
        self.assertEqual(
            [call for call in reach.calls() if call[1] == "subtitle"],
            [
                ["bilibili", "subtitle", video_one],
                ["bilibili", "subtitle", video_two],
            ],
        )

    def test_subtitle_language_fallback_retries_with_available_language(self):
        keyword = bili_keyword(74, tag_id=3, term="字幕语言回退")
        self.start_server([make_config([keyword])])
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:字幕语言回退": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": [
                    reach_error(
                        "NOT_FOUND",
                        "ai-zh 没有字幕；available: zh-Hans, en-US",
                    ),
                    reach_ok([{"text": "回退语言的字幕"}]),
                ],
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 1", summary)
        self.assertEqual(self.server.failure_requests, [])
        # 先按默认 ai-zh 取，NOT_FOUND 后按 available 的第一个语言重试一次。
        self.assertEqual(
            [call for call in reach.calls() if call[1] == "subtitle"],
            [
                ["bilibili", "subtitle", video_url],
                ["bilibili", "subtitle", video_url, "--language", "zh-Hans"],
            ],
        )
        self.assertEqual(len(self.server.ingest_requests), 1)
        self.assertEqual(
            self.server.ingest_requests[0]["items"][0]["transcript"],
            "回退语言的字幕",
        )

    def test_subtitle_language_retry_not_found_is_a_normal_result(self):
        keyword = bili_keyword(75, tag_id=3, term="字幕重试无结果")
        self.start_server([make_config([keyword])])
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:字幕重试无结果": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": [
                    reach_error("NOT_FOUND", "默认语言没有字幕；available: zh-Hans"),
                    reach_error("NOT_FOUND", "zh-Hans 也没有字幕"),
                ],
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 0", summary)
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual(len(self.server.ingest_requests), 1)
        self.assertNotIn("transcript", self.server.ingest_requests[0]["items"][0])
        self.assertEqual(
            len([call for call in reach.calls() if call[1] == "subtitle"]),
            2,
        )

    def test_empty_subtitle_text_is_a_normal_result(self):
        keyword = bili_keyword(76, tag_id=3, term="空字幕")
        self.start_server([make_config([keyword])])
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:空字幕": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": reach_ok([{"text": "   "}]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("字幕 0", summary)
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual(len(self.server.ingest_requests), 1)
        self.assertNotIn("transcript", self.server.ingest_requests[0]["items"][0])

    def test_invalid_entries_in_subtitle_update_are_reported(self):
        keyword = bili_keyword(77, tag_id=3, term="字幕更新无效")
        self.start_server([make_config([keyword])])

        def responder(index, payload):
            response = default_ingest_response(payload)
            if index == 1:
                response.update({"inserted": 0, "updated": 0, "invalid": 1})
            return 200, response

        self.server.ingest_responder = responder
        video_url = "https://www.bilibili.com/video/BV1"
        reach = self.make_reach(
            {
                "search:字幕更新无效": reach_ok([bili_entry(1)]),
                f"subtitle:{video_url}": reach_ok([{"text": "会触发更新的字幕"}]),
            }
        )

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides={"BILIBILI_SUBTITLE_MODE": "update"},
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 失败", summary)
        self.assertEqual(len(self.server.ingest_requests), 2)
        self.assertEqual(len(self.server.failure_requests), 1)
        self.assertIn("服务端判为无效 1 条", self.server.failure_requests[0]["error"])
        self.assertIn("服务端判为无效 1 条", completed.stderr)

    def test_update_mode_fetches_subtitles_only_for_accepted_batches(self):
        keyword = bili_keyword(78, tag_id=3, term="批量字幕", fetch_limit=500)
        self.start_server([make_config([keyword])])
        entries = [bili_entry(index) for index in range(501)]

        def responder(index, payload):
            if index == 1:
                return 500, {"error": "batch_rejected"}
            return 200, default_ingest_response(payload)

        self.server.ingest_responder = responder
        reach = self.make_reach(
            {"search:批量字幕": reach_ok(entries)},
            defaults={"subtitle": reach_error("NOT_FOUND", "没有字幕")},
        )

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides={"BILIBILI_SUBTITLE_MODE": "update"},
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 失败", summary)
        # 第一批 500 条成功，第二批失败；只为成功批次里的 500 个网址取字幕。
        subtitle_calls = [call for call in reach.calls() if call[1] == "subtitle"]
        self.assertEqual(len(subtitle_calls), 500)
        self.assertNotIn(entries[-1]["url"], {call[2] for call in subtitle_calls})
        self.assertIn("已入库 500 条", self.server.failure_requests[0]["error"])

    def test_x_query_construction_and_item_mapping(self):
        keywords = [
            x_keyword(21, tag_id=5, term="herdr ai", min_likes=100, since_date="2026-11-01"),
            x_keyword(22, tag_id=6, term="omarchy"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0, maxAgeDays=3650)])
        long_line = "标题" * 80  # 160 字，验证标题截到 120 字
        rich = x_entry(
            1,
            text=f"{long_line}\n第二行",
            author="alice",
            published_at="Wed Dec 02 12:31:41 +0000 2026",
            like_count=150,
            views="12345",
            raw_id="raw-id-1",
            url="https://x.com/alice/status/111",
        )
        empty_text = x_entry(
            2,
            text="",
            author="bob",
            published_at="Fri Nov 27 20:42:18 +0000 2026",
            like_count=7,
            views="88",
            raw_id="raw-id-2",
        )
        anonymous = x_entry(
            3,
            text="   ",
            author=None,
            published_at="Tue Dec 01 01:02:03 +0800 2026",
            like_count=3,
            views=_MISSING,
            raw_id="999",
            url="https://x.com/someone/status/333",
        )
        reach = self.make_reach(
            {
                "search:herdr ai min_faves:100 since:2026-11-01": reach_ok([rich]),
                "search:omarchy": reach_ok([empty_text, anonymous]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 成功", summary)
        self.assertIn("采集 3 条", summary)
        self.assertEqual(self.server.failure_requests, [])
        search_calls = [call for call in reach.calls() if call[1] == "search"]
        self.assertEqual(
            search_calls,
            [
                ["twitter", "search", "herdr ai min_faves:100 since:2026-11-01", "--limit", "20"],
                ["twitter", "search", "omarchy", "--limit", "20"],
            ],
        )

        items = [item for request in self.server.ingest_requests for item in request["items"]]
        self.assertEqual(len(items), 3)
        first = items[0]
        self.assertEqual(first["title"], long_line[:120])
        self.assertEqual(first["summary"], f"{long_line}\n第二行")
        self.assertEqual(first["author"], "alice")
        self.assertEqual(first["url"], "https://x.com/alice/status/111")
        self.assertEqual(first["publishedAt"], "2026-12-02T12:31:41Z")
        self.assertEqual(first["externalId"], "raw-id-1")
        self.assertEqual(first["engagement"], {"like": 150, "view": 12345})
        self.assertEqual(first["collectionMethod"], "keyword")
        self.assertEqual(first["searchTerm"], "herdr ai")
        self.assertEqual(first["collectionConditions"], {"minLikes": 100, "sinceDate": "2026-11-01"})
        self.assertEqual(first["tagIds"], [5])
        self.assertEqual(first["keywordId"], 21)

        second = items[1]
        self.assertEqual(second["title"], "@bob")
        self.assertIsNone(second["summary"])
        self.assertEqual(second["publishedAt"], "2026-11-27T20:42:18Z")
        self.assertEqual(second["engagement"], {"like": 7, "view": 88})
        self.assertEqual(second["searchTerm"], "omarchy")
        self.assertEqual(second["collectionConditions"], {"minLikes": None, "sinceDate": None})
        self.assertEqual(second["tagIds"], [6])
        self.assertEqual(second["keywordId"], 22)

        third = items[2]
        self.assertEqual(third["title"], "X 帖子 999")
        self.assertIsNone(third["author"])
        self.assertIsNone(third["summary"])
        # +0800 的发布时间也归一到 UTC。
        self.assertEqual(third["publishedAt"], "2026-11-30T17:02:03Z")
        self.assertEqual(third["engagement"], {"like": 3})
        self.assertEqual(third["externalId"], "999")

    def test_x_filters_below_min_likes_and_older_than_since(self):
        keyword = x_keyword(31, tag_id=7, term="filter", min_likes=100, since_date="2026-11-15")
        # 这个用例只验证 X 自己的 minLikes/sinceDate；放宽时效门槛，避免固定日期随时间变旧。
        self.start_server([make_config([keyword], xSearchIntervalSeconds=0, maxAgeDays=3650)])
        entries = [
            # 正好等于下限、正好在起始日：都保留。
            x_entry(
                1,
                text="边界内的帖子",
                like_count=100,
                published_at="Sun Nov 15 00:00:00 +0000 2026",
            ),
            x_entry(
                2,
                text="点赞不够",
                like_count=99,
                published_at="Sun Dec 06 00:00:00 +0000 2026",
            ),
            x_entry(
                3,
                text="发布日期太早",
                like_count=500,
                published_at="Tue Nov 10 00:00:00 +0000 2026",
            ),
            x_entry(
                4,
                text="日期解析不了",
                like_count=200,
                published_at="不是日期",
                raw_id=_MISSING,
            ),
            x_entry(
                5,
                text="点赞数缺失",
                like_count=_MISSING,
                likes=120,
                published_at="Sun Dec 06 00:00:00 +0000 2026",
                raw_id=_MISSING,
            ),
            x_entry(
                6,
                text="点赞数不是数字",
                like_count="很多",
                published_at="Sun Dec 06 00:00:00 +0000 2026",
                raw_id=_MISSING,
            ),
        ]
        reach = self.make_reach(
            {"search:filter min_faves:100 since:2026-11-15": reach_ok(entries)},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 成功", summary)
        self.assertIn("采集 4 条", summary)
        self.assertEqual(self.server.failure_requests, [])
        items = self.server.ingest_requests[0]["items"]
        self.assertEqual(len(items), 4)
        # 低于下限、早于起始日的条目被丢掉；未知点赞/未知日期保留。
        self.assertEqual([item["externalId"] for item in items], ["1", "4", "5", "6"])
        self.assertEqual([item["title"] for item in items], [
            "边界内的帖子",
            "日期解析不了",
            "点赞数缺失",
            "点赞数不是数字",
        ])
        self.assertIsNone(items[1]["publishedAt"])
        # 缺 like_count 时回落到 raw.likes，并且参与下限判断。
        self.assertEqual(items[2]["engagement"], {"like": 120, "view": 1234})
        # 点赞数不是数字：不参与过滤，也不写进互动数据。
        self.assertEqual(items[3]["engagement"], {"view": 1234})

    def test_age_gate_drops_items_older_than_twenty_days(self):
        keyword = bili_keyword(51, tag_id=9, term="age-gate")
        self.start_server([make_config([keyword])])
        now = datetime.now(timezone.utc)

        def published(delta):
            return (now - delta).strftime("%Y-%m-%dT%H:%M:%SZ")

        def entry(index, title, published_at):
            raw_entry = bili_entry(index)
            raw_entry["title"] = title
            raw_entry["url"] = f"https://www.bilibili.com/video/BVage{index}"
            raw_entry["published_at"] = published_at
            return raw_entry

        entries = [
            entry(1, "超过 20 天", published(timedelta(days=20, hours=1))),
            entry(2, "20 天内", published(timedelta(days=19, hours=23))),
            entry(3, "没有发布时间", None),
        ]
        reach = self.make_reach(
            {"search:age-gate": reach_ok(entries)},
            defaults={"subtitle": reach_error("NOT_FOUND", "这些视频没有字幕")},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("采集 2 条", summary)
        self.assertEqual(self.server.failure_requests, [])
        pushed = self.server.ingest_requests[0]["items"]
        self.assertEqual([item["title"] for item in pushed], ["20 天内", "没有发布时间"])
        self.assertNotIn("超过 20 天", [item["title"] for item in pushed])
        subtitle_urls = [call[2] for call in reach.calls() if call[1] == "subtitle"]
        self.assertNotIn("https://www.bilibili.com/video/BVage1", subtitle_urls)
        self.assertIn("https://www.bilibili.com/video/BVage2", subtitle_urls)

    def test_age_gate_uses_max_age_days_from_config(self):
        keyword = bili_keyword(52, tag_id=9, term="short-age")
        self.start_server([make_config([keyword], maxAgeDays=3)])
        now = datetime.now(timezone.utc)

        def entry(index, title, delta):
            raw_entry = bili_entry(index)
            raw_entry["title"] = title
            raw_entry["url"] = f"https://www.bilibili.com/video/BVshort{index}"
            raw_entry["published_at"] = (now - delta).strftime("%Y-%m-%dT%H:%M:%SZ")
            return raw_entry

        entries = [
            entry(1, "4 天前", timedelta(days=4)),
            entry(2, "2 天前", timedelta(days=2)),
        ]
        reach = self.make_reach(
            {"search:short-age": reach_ok(entries)},
            defaults={"subtitle": reach_error("NOT_FOUND", "这些视频没有字幕")},
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("采集 1 条", summary)
        self.assertEqual(
            [item["title"] for item in self.server.ingest_requests[0]["items"]],
            ["2 天前"],
        )

    def test_x_no_items_upstream_broken_is_empty_success(self):
        keyword = x_keyword(32, tag_id=7, term="没有结果")
        self.start_server([make_config([keyword], xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {
                "search:没有结果": reach_error(
                    "UPSTREAM_BROKEN",
                    "OpenCLI finished but returned no items",
                )
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 成功", summary)
        self.assertIn("采集 0 条", summary)
        # 真实 Agent-Reach 用 UPSTREAM_BROKEN + "returned no items" 表示零结果，
        # 这是成功而不是信源失败。
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual(len(self.server.ingest_requests), 1)
        self.assertEqual(self.server.ingest_requests[0]["source"], "x")
        self.assertEqual(self.server.ingest_requests[0]["items"], [])

    def test_source_order_is_bilibili_then_x(self):
        keywords = [
            x_keyword(91, tag_id=1, term="x-first-in-config"),
            bili_keyword(92, tag_id=2, term="bili-second-in-config"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {
                "search:x-first-in-config": reach_ok([]),
                "search:bili-second-in-config": reach_ok([]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        self.assert_one_summary_line(completed)
        # spec 要求依次采集 B站、X、公众号；不能按配置里的先后顺序跑。
        self.assertEqual(
            [call[:2] for call in reach.calls() if call[1] == "search"],
            [
                ["bilibili", "search"],
                ["twitter", "search"],
            ],
        )
        self.assertEqual(
            [request["source"] for request in self.server.ingest_requests],
            ["bilibili", "x"],
        )

    def test_x_rate_limit_on_first_keyword_stops_all_later_searches(self):
        keywords = [
            x_keyword(41, tag_id=1, term="first"),
            x_keyword(42, tag_id=2, term="second"),
            x_keyword(43, tag_id=3, term="third"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {
                "search:first": reach_error("RATE_LIMITED", "API rate limit exceeded"),
                "search:second": reach_ok([x_entry(2)]),
                "search:third": reach_ok([x_entry(3)]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 失败", summary)
        self.assertIn("采集 0 条", summary)
        # 第一次限流就停止本轮 X：后面的关键词一个都不搜。
        self.assertEqual(
            [call for call in reach.calls() if call[1] == "search"],
            [["twitter", "search", "first", "--limit", "20"]],
        )
        # 没有条目时不推空批，只上报失败，避免成功记录盖住失败。
        self.assertEqual(self.server.ingest_requests, [])
        self.assertEqual(len(self.server.failure_requests), 1)
        failure = self.server.failure_requests[0]
        self.assertEqual(failure["source"], "x")
        self.assertIn("限流", failure["error"])
        self.assertIn("RATE_LIMITED", failure["error"])
        self.assertIn("API rate limit exceeded", failure["error"])
        self.assertIn("已入库 0 条", failure["error"])
        self.assertIn("限流", completed.stderr)
        self.assertIn("RATE_LIMITED", completed.stderr)

    def test_x_rate_limit_after_collected_items_keeps_them(self):
        keywords = [
            x_keyword(44, tag_id=1, term="first"),
            x_keyword(45, tag_id=2, term="second"),
            x_keyword(46, tag_id=3, term="third"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {
                "search:first": reach_ok([x_entry(1)]),
                "search:second": reach_error("RATE_LIMITED", "rate limited"),
                "search:third": reach_ok([x_entry(3)]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 失败", summary)
        self.assertIn("采集 1 条", summary)
        # 已经取到的条目照常入库，失败上报里写明已入库条数。
        self.assertEqual([item["externalId"] for item in self.server.ingest_requests[0]["items"]], ["1"])
        self.assertEqual(
            [call[2] for call in reach.calls() if call[1] == "search"],
            ["first", "second"],
        )
        failure = self.server.failure_requests[0]
        self.assertIn("限流", failure["error"])
        self.assertIn("已入库 1 条", failure["error"])

    def test_x_non_rate_limit_error_does_not_stop_later_keywords(self):
        keywords = [
            x_keyword(47, tag_id=1, term="broken"),
            x_keyword(48, tag_id=2, term="good"),
            x_keyword(49, tag_id=3, term="after"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {
                "search:broken": reach_error("TIMEOUT", "搜索超时"),
                "search:good": reach_ok([x_entry(2)]),
                "search:after": reach_ok([x_entry(3)]),
            }
        )

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 失败", summary)
        self.assertIn("采集 2 条", summary)
        self.assertEqual(
            [call[2] for call in reach.calls() if call[1] == "search"],
            ["broken", "good", "after"],
        )
        self.assertEqual(len(self.server.ingest_requests[0]["items"]), 2)
        failure = self.server.failure_requests[0]
        self.assertIn("TIMEOUT", failure["error"])
        self.assertIn("搜索超时", failure["error"])
        self.assertIn("已入库 2 条", failure["error"])

    def test_x_keyword_limit_warns_and_searches_only_first_keywords(self):
        keywords = [x_keyword(50 + index, tag_id=index, term=f"term{index}") for index in range(1, 9)]
        self.start_server(
            [make_config(keywords, xSearchIntervalSeconds=0, xKeywordLimit=6)]
        )
        reach = self.make_reach({}, defaults={"search": reach_ok([])})

        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 成功", summary)
        # 只搜前 6 个关键词，后面的完全不调用 Agent-Reach。
        self.assertEqual(
            [call[2] for call in reach.calls() if call[1] == "search"],
            [f"term{index}" for index in range(1, 7)],
        )
        self.assertIn("超过上限 6", completed.stderr)
        self.assertIn("只取前 6", completed.stderr)

    def test_x_search_interval_zero_between_searches(self):
        keywords = [
            x_keyword(61, tag_id=1, term="第一个"),
            x_keyword(62, tag_id=2, term="第二个"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach({}, defaults={"search": reach_ok([])})

        started = time.monotonic()
        completed = self.run_pusher(url=self.server.url, bin_path=reach.bin)
        elapsed = time.monotonic() - started

        summary = self.assert_one_summary_line(completed)
        self.assertIn("X 成功", summary)
        self.assertEqual(
            [call[2] for call in reach.calls() if call[1] == "search"],
            ["第一个", "第二个"],
        )
        # 间隔设为 0 就不能再等默认的 30 秒；两次搜索之间只 sleep(0)。
        self.assertLess(elapsed, 20)

    def test_wechat_maps_article_fields_and_subscription_topics(self):
        subscriptions = [
            wechat_subscription(7, "数字生命卡兹克"),
            wechat_subscription(9, "数字生命卡兹克"),
            # 重复订阅不能让文章被跳过或重复推送。
            wechat_subscription(7, "数字生命卡兹克"),
        ]
        self.start_server([make_config([], wechatSubscriptions=subscriptions, maxAgeDays=3650)])
        feed = wechat_feed()
        ssh = self.make_ssh(
            {
                wechat_replay_key("/api/open/feedList"): wechat_list(feed),
                wechat_replay_key(
                    "/api/open/getFeedArticleList", wxsId=feed["wxsId"], pageSize=20
                ): wechat_list(
                    wechat_article(1, publish_time="2026-12-12 00:02:00"),
                    wechat_article(2, content=None, publish_time="2026-12-12 08:00:00"),
                    wechat_article(3, publish_time="不是时间", content="   "),
                ),
            }
        )

        completed = self.run_pusher(url=self.server.url, env_overrides=self.wechat_env(ssh))

        summary = self.assert_one_summary_line(completed)
        self.assertIn("公众号 成功", summary)
        self.assertIn("采集 3 条", summary)
        self.assertIn("新增 3", summary)
        # 公众号没有字幕采集器，汇总行不能出现「字幕 0」。
        self.assertNotIn("字幕", summary)
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual(len(self.server.ingest_requests), 1)
        pushed = self.server.ingest_requests[0]
        self.assertEqual(pushed["source"], "wechat")
        items = pushed["items"]
        self.assertEqual(len(items), 3)

        first = items[0]
        self.assertEqual(first["title"], "文章 1")
        self.assertEqual(first["url"], "https://mp.weixin.qq.com/s/a1")
        self.assertEqual(first["author"], "数字生命卡兹克")
        # 服务器时区 +0800 的 00:02 换成 UTC 是前一天 16:02。
        self.assertEqual(first["publishedAt"], "2026-12-11T16:02:00Z")
        self.assertEqual(first["content"], "正文")
        self.assertEqual(first["externalId"], "A1")
        self.assertEqual(first["collectionMethod"], "account")
        self.assertEqual(first["collectionConditions"], {"pageSize": 20})
        self.assertEqual(first["tagIds"], [])
        for pushed_item in items:
            self.assertNotIn("topicIds", pushed_item)
        self.assertNotIn("keywordId", first)
        self.assertNotIn("searchTerm", first)
        self.assertNotIn("engagement", first)

        second = items[1]
        self.assertEqual(second["publishedAt"], "2026-12-12T00:00:00Z")
        self.assertNotIn("content", second)

        third = items[2]
        self.assertIsNone(third["publishedAt"])
        self.assertNotIn("content", third)

        # 密钥不能出现在 argv，只能出现在 stdin 的 curl 配置行里。
        for call in ssh.calls():
            self.assertEqual(call, ["tencent", "curl", "-sS", "-K", "-"])
            self.assertNotIn(WECHAT_KEY, json.dumps(call, ensure_ascii=False))
        stdins = ssh.stdins()
        self.assertEqual(len(stdins), 2)
        for text in stdins:
            self.assertIn(WECHAT_KEY, text)
            self.assertTrue(text.startswith('url = "http://127.0.0.1:8000/api/open/'))
        self.assertIn("pageSize=20", stdins[1])
        self.assertIn("wxsId=MP_WXS_1", stdins[1])

    def test_wechat_empty_title_is_a_problem_but_other_articles_push(self):
        self.start_server(
            [make_config([], wechatSubscriptions=[wechat_subscription(7, "数字生命卡兹克")])]
        )
        feed = wechat_feed()
        ssh = self.make_ssh(
            {
                wechat_replay_key("/api/open/feedList"): wechat_list(feed),
                wechat_replay_key(
                    "/api/open/getFeedArticleList", wxsId=feed["wxsId"], pageSize=20
                ): wechat_list(wechat_article(1, title=""), wechat_article(2)),
            }
        )

        completed = self.run_pusher(url=self.server.url, env_overrides=self.wechat_env(ssh))

        summary = self.assert_one_summary_line(completed)
        self.assertIn("公众号 失败", summary)
        self.assertIn("采集 1 条", summary)
        self.assertIn("已入库 1 条", summary)
        self.assertIn("缺少 title", completed.stderr)
        self.assertEqual(len(self.server.ingest_requests), 1)
        self.assertEqual(
            [item["title"] for item in self.server.ingest_requests[0]["items"]], ["文章 2"]
        )
        failure = self.server.failure_requests[0]
        self.assertEqual(failure["source"], "wechat")
        self.assertIn("缺少 title", failure["error"])

    def test_wechat_without_subscription_pushes_no_articles_and_warns(self):
        self.start_server([make_config([])])
        ssh = self.make_ssh(
            {
                wechat_replay_key("/api/open/feedList"): wechat_list(
                    wechat_feed(mp_name="没有订阅的号")
                ),
                wechat_replay_key(
                    "/api/open/getFeedArticleList", wxsId="MP_WXS_1", pageSize=20
                ): wechat_list(wechat_article(1, mp_name="没有订阅的号")),
            }
        )

        completed = self.run_pusher(url=self.server.url, env_overrides=self.wechat_env(ssh))

        summary = self.assert_one_summary_line(completed)
        self.assertIn("公众号 成功", summary)
        self.assertIn("采集 0 条", summary)
        self.assertIn("没有订阅的号", completed.stderr)
        self.assertIn("后台", completed.stderr)
        # 同一个公众号只提示一次，不能每篇文章刷一行。
        self.assertEqual(completed.stderr.count("没有匹配的主题订阅"), 1)
        self.assertEqual(self.server.failure_requests, [])
        # 没有主题可归时不推文章；仍然留下本轮 0 条的成功记录。
        for request in self.server.ingest_requests:
            self.assertEqual(request["items"], [])
        # 每个公众号都取文章列表，再按作者名过滤。
        self.assertEqual(len(ssh.calls()), 2)

    def test_wechat_one_account_failure_does_not_stop_next_account(self):
        subscriptions = [
            wechat_subscription(7, "失败号"),
            wechat_subscription(9, "正常号"),
        ]
        self.start_server([make_config([], wechatSubscriptions=subscriptions)])
        failed_feed = wechat_feed("MP_WXS_FAIL", "失败号")
        good_feed = wechat_feed("MP_WXS_OK", "正常号")
        ssh = self.make_ssh(
            {
                wechat_replay_key("/api/open/feedList"): wechat_list(failed_feed, good_feed),
                wechat_replay_key(
                    "/api/open/getFeedArticleList", wxsId="MP_WXS_FAIL", pageSize=20
                ): {"code": 500, "msg": "账号读取失败"},
                wechat_replay_key(
                    "/api/open/getFeedArticleList", wxsId="MP_WXS_OK", pageSize=20
                ): wechat_list(wechat_article(2, mp_name="正常号")),
            }
        )

        completed = self.run_pusher(url=self.server.url, env_overrides=self.wechat_env(ssh))

        summary = self.assert_one_summary_line(completed)
        self.assertIn("公众号 失败", summary)
        self.assertIn("采集 1 条", summary)
        self.assertIn("已入库 1 条", summary)
        self.assertIn("失败号", completed.stderr)
        self.assertIn("账号读取失败", completed.stderr)
        self.assertEqual(len(self.server.ingest_requests), 1)
        pushed = self.server.ingest_requests[0]["items"]
        self.assertEqual([item["author"] for item in pushed], ["正常号"])
        self.assertNotIn("topicIds", pushed[0])
        failure = self.server.failure_requests[0]
        self.assertEqual(failure["source"], "wechat")
        self.assertIn("失败号", failure["error"])
        self.assertIn("账号读取失败", failure["error"])
        self.assertIn("已入库 1 条", failure["error"])
        self.assertNotIn(WECHAT_KEY, failure["error"])

    def test_wechat_missing_key_skips_without_reports(self):
        self.start_server([make_config([bili_keyword(1, term="herdr")])])
        reach = self.make_reach({"search:herdr": reach_ok([])})
        ssh = self.make_ssh({})

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides={"WECHAT_SSH_BIN": str(ssh.bin)},
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertNotIn("公众号", summary)
        self.assertIn("未设置 ZLZCHAT_API_KEY，跳过公众号采集", completed.stderr)
        self.assertEqual(
            [request["source"] for request in self.server.ingest_requests], ["bilibili"]
        )
        self.assertEqual(self.server.failure_requests, [])
        # 没有密钥时完全不启动 ssh。
        self.assertEqual(ssh.calls(), [])

    def test_wechat_runs_even_with_zero_keywords(self):
        self.start_server([make_config([])])
        ssh = self.make_ssh({wechat_replay_key("/api/open/feedList"): wechat_list()})

        completed = self.run_pusher(url=self.server.url, env_overrides=self.wechat_env(ssh))

        summary = self.assert_one_summary_line(completed)
        self.assertIn("公众号 成功", summary)
        self.assertIn("采集 0 条", summary)
        # 没有关键词也照样调度公众号并留下运行记录。
        self.assertEqual(
            [request["source"] for request in self.server.ingest_requests], ["wechat"]
        )
        self.assertEqual(self.server.failure_requests, [])

    def test_source_order_is_bilibili_then_x_then_wechat(self):
        keywords = [
            x_keyword(91, term="x-first-in-config"),
            bili_keyword(92, term="bili-second-in-config"),
        ]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {
                "search:x-first-in-config": reach_ok([]),
                "search:bili-second-in-config": reach_ok([]),
            }
        )
        ssh = self.make_ssh({wechat_replay_key("/api/open/feedList"): wechat_list()})

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides=self.wechat_env(ssh),
        )

        self.assert_one_summary_line(completed)
        self.assertEqual(
            [request["source"] for request in self.server.ingest_requests],
            ["bilibili", "x", "wechat"],
        )

    def test_wechat_bad_api_code_reports_failure_while_other_sources_push(self):
        keywords = [bili_keyword(1, term="bili"), x_keyword(2, term="x")]
        self.start_server([make_config(keywords, xSearchIntervalSeconds=0)])
        reach = self.make_reach(
            {"search:bili": reach_ok([]), "search:x": reach_ok([])}
        )
        ssh = self.make_ssh(
            {
                wechat_replay_key("/api/open/feedList"): {
                    "code": 403,
                    "msg": "请求 key 不正确",
                }
            }
        )

        completed = self.run_pusher(
            url=self.server.url,
            bin_path=reach.bin,
            env_overrides=self.wechat_env(ssh),
        )

        summary = self.assert_one_summary_line(completed)
        self.assertIn("B站 成功", summary)
        self.assertIn("X 成功", summary)
        self.assertIn("公众号 失败", summary)
        self.assertIn("共 3 个信源，成功 2，失败 1", summary)
        self.assertEqual(
            [request["source"] for request in self.server.ingest_requests], ["bilibili", "x"]
        )
        failure = self.server.failure_requests[0]
        self.assertEqual(failure["source"], "wechat")
        self.assertIn("请求 key 不正确", failure["error"])
        self.assertNotIn(WECHAT_KEY, failure["error"])
        self.assertIn("请求 key 不正确", completed.stderr)
        self.assertNotIn(WECHAT_KEY, completed.stderr)

    def test_config_fetch_failure_exits_1_without_collection(self):
        self.start_server([make_config([])], token="server-token")
        reach = self.make_reach({})

        completed = self.run_pusher(token="client-token", url=self.server.url, bin_path=reach.bin)

        self.assertEqual(completed.returncode, 1)
        self.assertEqual(completed.stdout.strip(), "")
        self.assertIn("取配置失败", completed.stderr)
        self.assertIn("401", completed.stderr)
        self.assertEqual(reach.calls(), [])
        self.assertEqual(self.server.ingest_requests, [])
        self.assertEqual(self.server.failure_requests, [])
        self.assertEqual(self.server.config_requests, ["Bearer client-token"])

    def test_settings_precedence_token_only_env_and_dotenv(self):
        self.start_server([make_config([bili_keyword(1, term="herdr")])])
        reach = self.make_reach({"search:herdr": reach_ok([])})

        repo = self.tmp / "repo"
        (repo / "pusher").mkdir(parents=True)
        script = repo / "pusher" / "push.py"
        shutil.copy2(PUSH_PY, script)
        env_file = repo / ".env"
        sources_file = repo / "pusher" / "sources.json"

        env_file.write_text(
            "INGEST_TOKEN=\"dotenv-token\"  # 行尾注释应被忽略\n"
            f"GLEAN_URL={self.server.url}\n"
            f"AGENT_REACH_BIN={reach.bin}\n",
            encoding="utf-8",
        )
        # sources.json 里的地址和执行文件是坏的：如果 .env 没赢，这一轮会取配置失败。
        sources_file.write_text(
            json.dumps(
                {
                    "gleanUrl": "http://127.0.0.1:1",
                    "ingestToken": "json-token",
                    "agentReachBin": "/nonexistent/agent-reach",
                }
            ),
            encoding="utf-8",
        )

        # 1) 环境变量令牌优先于 .env；地址和执行文件来自 .env。
        self.server.token = "env-token"
        completed = self.run_pusher(script=script, token="env-token")
        self.assert_one_summary_line(completed)
        self.assertEqual(self.server.config_requests[-1], "Bearer env-token")

        # 2) 没有环境变量时 .env 优先于 sources.json（令牌、地址和执行文件都来自 .env）。
        self.server.token = "dotenv-token"
        completed = self.run_pusher(script=script, token=None)
        self.assert_one_summary_line(completed)
        self.assertEqual(self.server.config_requests[-1], "Bearer dotenv-token")

        # 3) sources.json 可以给地址和执行文件，但里面的 ingestToken 必须被忽略。
        env_file.unlink()
        sources_file.write_text(
            json.dumps(
                {
                    "gleanUrl": self.server.url,
                    "ingestToken": "json-token",
                    "agentReachBin": str(reach.bin),
                }
            ),
            encoding="utf-8",
        )
        config_calls_before = len(self.server.config_requests)
        completed = self.run_pusher(script=script, token=None)
        self.assertEqual(completed.returncode, 1)
        self.assertIn("缺少 INGEST_TOKEN", completed.stderr)
        self.assertEqual(len(self.server.config_requests), config_calls_before)

        # 4) 同一个 sources.json 配好地址/执行文件后，环境变量令牌照常工作。
        self.server.token = "env-token"
        completed = self.run_pusher(script=script, token="env-token")
        self.assert_one_summary_line(completed)
        self.assertEqual(self.server.config_requests[-1], "Bearer env-token")
        self.assertEqual(self.server.failure_requests, [])

    def test_missing_token_exits_1_before_contacting_server(self):
        self.start_server([make_config([])])
        reach = self.make_reach({})
        repo = self.tmp / "empty-repo"
        (repo / "pusher").mkdir(parents=True)
        script = repo / "pusher" / "push.py"
        shutil.copy2(PUSH_PY, script)

        completed = self.run_pusher(script=script, token=None, url=self.server.url, bin_path=reach.bin)

        self.assertEqual(completed.returncode, 1)
        self.assertEqual(completed.stdout.strip(), "")
        self.assertIn("缺少 INGEST_TOKEN", completed.stderr)
        self.assertEqual(self.server.config_requests, [])

    def test_invalid_subtitle_mode_exits_1_before_contacting_server(self):
        self.start_server([make_config([])])
        reach = self.make_reach({})
        repo = self.tmp / "bad-mode-repo"
        (repo / "pusher").mkdir(parents=True)
        script = repo / "pusher" / "push.py"
        shutil.copy2(PUSH_PY, script)
        (repo / "pusher" / "sources.json").write_text(
            json.dumps({"bilibiliSubtitleMode": "sometimes"}),
            encoding="utf-8",
        )

        completed = self.run_pusher(
            script=script,
            token=TOKEN,
            url=self.server.url,
            bin_path=reach.bin,
        )

        self.assertEqual(completed.returncode, 1)
        self.assertIn("BILIBILI_SUBTITLE_MODE", completed.stderr)
        self.assertEqual(self.server.config_requests, [])


if __name__ == "__main__":
    unittest.main()
