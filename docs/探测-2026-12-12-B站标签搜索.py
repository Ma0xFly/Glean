"""探测：B站 能否按标签取视频，以及它和关键词搜索（按收藏、限 30 天）的重合情况。

复用 Agent-Reach 自带的签名函数，不改动它的代码。运行方式：

    PYTHONDONTWRITEBYTECODE=1 /home/myx/Projects/Agent-Reach/.venv/bin/python3 -B -I \\
        /home/myx/Projects/Glean/docs/探测-2026-12-12-B站标签搜索.py

-B 和 -I 是为了不在 Agent-Reach 目录里写出 __pycache__（-I 会忽略环境变量，所以两个都给）。

要点：
- 所有请求串行，两次之间至少隔 3 秒；一次运行最多 MAX_CALLS 次请求，超了就停。
- 只用四个接口：取 wbi key、关键词搜索、查标签信息、列标签下的视频。不取字幕、不读详情。
- 不打印、不保存任何 Cookie；登录态只输出有或无。
- 结果只打印摘要。配套说明见同目录《调研-2026-12-12-按标签搜索.md》。
"""
import collections
import html
import re
import statistics
import sys
import time

sys.path.insert(0, "/home/myx/Projects/Agent-Reach")
from agent_reach.native import bilibili as b  # noqa: E402

DAYS = 30         # 时间窗，和 `bilibili search --days 30` 一致
SEARCH_SIZE = 50  # 关键词搜索取多少条（按收藏排序）
PAGE_SIZE = 40    # 标签视频列表每页条数。实测上限是 40：传 50 也只返回 40
MAX_PAGES = 3     # 标签视频列表最多翻几页
SLEEP = 3
MAX_CALLS = 40

# 对象、关键词搜索用的词、这个对象名对应的标签。
# 标签区分大小写：Omarchy 和 omarchy 是两个不同的标签（tag_id 不同），要分别列。
OBJECTS = (
    ("Omarchy", "Omarchy", ("Omarchy", "omarchy")),
    ("herdr", "herdr", ("Herdr", "herdr")),
    ("FDE", "FDE", ("FDE",)),
    ("多 Agent 协作", "多agent协作", ("多Agent协作",)),
)
COLUMNS = ("title", "description", "tag")

NOW = int(time.time())
CUTOFF = NOW - DAYS * 86400
_calls = 0
_done = 0.0
COOKIES = {}
_WBI = ("", "")
_FIRST_PAGE = {}  # tag_id -> 不传 order 时第 1 页的 bvid 列表
_LOG = []         # 每次请求一行：序号、路径、参数、结果


def call(path, params=None, *, signed=False):
    """GET 一个接口。出错不抛出，返回带 `_error` 的字典。"""
    global _calls, _done
    if _calls >= MAX_CALLS:
        return {"_error": f"已达请求上限 {MAX_CALLS}，停止"}
    if _calls:
        time.sleep(max(0.0, SLEEP - (time.time() - _done)))
    _calls += 1
    shown = {k: v for k, v in (params or {}).items() if k not in ("pubtime_begin_s", "pubtime_end_s")}
    try:
        if signed:
            query = b.sign_wbi_params(dict(params or {}), _WBI[0], _WBI[1])
            payload = b.fetch_json(f"{b.API}{path}?{query}", timeout=20, cookies=COOKIES, action="search")
        else:
            payload = b.fetch_json(f"{b.API}{path}", params or {}, timeout=20, cookies=COOKIES, action="search")
    except Exception as e:  # 要登录、被限流、接口报错：记下原因，继续下一项
        payload = {"_error": f"{type(e).__name__} {getattr(e, 'code', '')} {str(e)[:120]}".strip()}
    _done = time.time()
    _LOG.append(f"   #{_calls} GET {path} {shown} -> {status(payload)}")
    return payload


def status(payload):
    return payload.get("_error") or f"code={payload.get('code')}"


def clean(text):
    """去掉搜索结果标题里的 <em class="keyword"> 之类的标记。"""
    return html.unescape(re.sub(r"<[^>]+>", "", text or ""))


def day(ts):
    return time.strftime("%Y-%m-%d", time.localtime(ts or 0))


def nums(rows, key):
    return [r[key] for r in rows if isinstance(r[key], (int, float))]


def median(values):
    return f"{statistics.median(values):g}" if values else "无"


def tag_videos(tag_id):
    """标签下的视频，最多 MAX_PAGES 页。不传 order 时最新在前。

    某一页最新在前、且已经出现早于时间窗的视频（后面的页只会更早），或者这一页不满一页，就算列完了。
    返回 (视频列表, 翻了几页, 是否列完, 是否始终最新在前, 标签下总共多少条)。
    """
    rows, pages, complete, ordered, total = [], 0, False, True, None
    for pn in range(1, MAX_PAGES + 1):
        payload = call("/x/tag/ranking/archives", {"tag_id": tag_id, "pn": pn, "ps": PAGE_SIZE})
        if "_error" in payload:
            print(f"   标签 {tag_id} 第 {pn} 页: {status(payload)}")
            break
        data = payload.get("data") or {}
        arcs = [a for a in (data.get("archives") or []) if isinstance(a, dict)]
        pages += 1
        total = (data.get("page") or {}).get("count")
        if not arcs:
            complete = True
            break
        if pn == 1:
            _FIRST_PAGE[tag_id] = [a.get("bvid") for a in arcs]
        pubs = [a.get("pubdate") or 0 for a in arcs]
        newest_first = pubs == sorted(pubs, reverse=True)
        ordered = ordered and newest_first
        rows.extend(arcs)
        print(f"   标签 {tag_id} 第 {pn} 页: {status(payload)}，取回 {len(arcs)} 条，"
              f"{day(min(pubs))} .. {day(max(pubs))}，最新在前={'是' if newest_first else '否'}")
        if newest_first and min(pubs) < CUTOFF:  # 已经翻到时间窗之前
            complete = True
            break
        if len(arcs) < PAGE_SIZE:  # 最后一页
            complete = True
            break
    return rows, pages, complete, ordered, total


def search_videos(keyword):
    """关键词搜索的原始结果行。和 `bilibili search --order stow --days 30` 同样的参数。"""
    params = {
        "search_type": "video", "keyword": keyword, "page": 1, "page_size": SEARCH_SIZE,
        "order": "stow", "pubtime_begin_s": str(CUTOFF), "pubtime_end_s": str(NOW),
    }
    payload = call("/x/web-interface/wbi/search/type", params, signed=True)
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    rows = [r for r in (data.get("result") or []) if isinstance(r, dict)]
    return payload, data, rows


def from_archive(a):
    stat = a.get("stat") or {}
    return {"bvid": a.get("bvid"), "title": a.get("title") or "",
            "author": (a.get("owner") or {}).get("name") or "",
            "fav": stat.get("favorite"), "view": stat.get("view"), "pubdate": a.get("pubdate") or 0}


def from_search(r):
    fav, play = r.get("favorites"), r.get("play")
    return {"bvid": r.get("bvid"), "title": clean(r.get("title")), "author": r.get("author") or "",
            "fav": fav if isinstance(fav, (int, float)) else None,
            "view": play if isinstance(play, (int, float)) else None,
            "pubdate": r.get("pubdate") or 0,
            "tags": [t for t in (r.get("tag") or "").split(",") if t],
            "tag_raw": r.get("tag"),
            "hit": [c for c in (r.get("hit_columns") or []) if isinstance(c, str)]}


def squash(text):
    return re.sub(r"\s+", "", text or "").lower()


def own_hits(keyword, r):
    """自己按子串判断关键词落在哪一列，用来和接口给的 hit_columns 对账。"""
    key = squash(keyword)
    return {col for col in COLUMNS if key in squash(clean(r.get(col)))}


def show(row):
    return f"《{row['title'][:36]}》 {row['author'][:16]} 收藏 {row['fav']} 播放 {row['view']} {day(row['pubdate'])}"


def top(rows, n):
    return sorted(rows, key=lambda r: -(r["fav"] if isinstance(r["fav"], (int, float)) else -1))[:n]


def compare(name, keyword, tag_names):
    print(f"\n-- {name}：关键词「{keyword}」，标签 {'、'.join(tag_names)}")
    by_tag = {}   # 标签名 -> 近 DAYS 天的视频数
    tag_set = {}  # A：各标签的视频取并集，按 bvid 去重
    for tag_name in tag_names:
        payload = call("/x/tag/info", {"tag_name": tag_name})
        info = payload.get("data")
        if not isinstance(info, dict) or "tag_id" not in info:
            print(f"   标签「{tag_name}」: 查不到（{status(payload)}）")
            continue
        count = info.get("count") or {}
        archives, pages, complete, ordered, total = tag_videos(info["tag_id"])
        fresh = [from_archive(x) for x in archives if (x.get("pubdate") or 0) >= CUTOFF]
        by_tag[tag_name] = len(fresh)
        for video in fresh:
            tag_set.setdefault(video["bvid"], video)
        print(f"   标签「{tag_name}」: tag_id={info['tag_id']}，被使用 {count.get('use')} 次，订阅 {count.get('atten')} 人，"
              f"列表共 {total} 条；翻 {pages} 页取回 {len(archives)} 条，近 {DAYS} 天 {len(fresh)} 条"
              f"{'' if complete else '（3 页没翻完，时间窗内可能还有）'}{'' if ordered else '（顺序不是最新在前）'}")

    payload, data, raw = search_videos(keyword)
    in_window = [(r, from_search(r)) for r in raw if (r.get("pubdate") or 0) >= CUTOFF]
    k_rows = [row for _, row in in_window]
    k = {row["bvid"]: row for row in k_rows}
    print(f"   关键词搜索: {status(payload)}，numResults={data.get('numResults')} numPages={data.get('numPages')}，"
          f"取回 {len(raw)} 条，时间窗内 {len(k_rows)} 条")

    hit = collections.Counter()
    for row in k_rows:
        hit.update(set(row["hit"]))
    no_title = [row for row in k_rows if "title" not in row["hit"]]
    not_text = [row for row in no_title if "description" not in row["hit"]]
    print(f"   命中在哪一列（{len(k_rows)} 条里，一条可命中多列）: 标题 {hit['title']}，简介 {hit['description']}，"
          f"标签 {hit['tag']}，作者 {hit['author']}；标题没命中 {len(no_title)} 条，"
          f"标题和简介都没命中、只靠标签（或作者加标签）的 {len(not_text)} 条")
    if re.fullmatch(r"[A-Za-z0-9-]+", keyword):  # 中文词会被分词，只对单个英文词做自检
        bad = sum(1 for r, row in in_window if own_hits(keyword, r) != set(row["hit"]) & set(COLUMNS))
        print(f"   自检（自己按子串判断命中列，和 hit_columns 比）: 不一致 {bad} 条")

    only_a = tag_set.keys() - k.keys()
    only_k = k.keys() - tag_set.keys()
    both = tag_set.keys() & k.keys()
    with_tag = sum(1 for row in k_rows if set(row["tags"]) & set(tag_names))
    print(f"   搜索结果里带上面这些标签之一的: {with_tag}/{len(k_rows)}")
    print(f"   A={len(tag_set)}（{'、'.join(f'{t} {n}' for t, n in by_tag.items())}） K={len(k)} "
          f"重合 {len(both)} 只在 A {len(only_a)} 只在 K {len(only_k)}")
    for label, rows in (("A", list(tag_set.values())), ("K", list(k.values()))):
        fav, view = nums(rows, "fav"), nums(rows, "view")
        print(f"   {label}: 收藏中位数 {median(fav)}（最小 {min(fav, default=0)}，最大 {max(fav, default=0)}），"
              f"播放中位数 {median(view)}")
    k_median = statistics.median(nums(list(k.values()), "fav")) if k else 0
    fav_only_a = nums([tag_set[v] for v in only_a], "fav")
    bucket = collections.Counter(
        "0" if f == 0 else "1-9" if f < 10 else "10-49" if f < 50 else "50+" for f in fav_only_a)
    print(f"   只在 A 的 {len(only_a)} 条：收藏为 0 的 {bucket['0']} 条，1-9 的 {bucket['1-9']} 条，"
          f"10-49 的 {bucket['10-49']} 条，50 以上的 {bucket['50+']} 条；"
          f"不低于 K 的收藏中位数（{k_median:g}）的 {sum(1 for f in fav_only_a if f >= k_median)} 条")
    for i, video in enumerate(top([tag_set[v] for v in only_a], 3), 1):
        print(f"     只在 A {i}: {show(video)}")
    for i, video in enumerate(top([k[v] for v in only_k], 3), 1):
        print(f"     只在 K {i}: {show(video)}")
    same = {r["bvid"] for r in top(list(tag_set.values()), 5)} & {r["bvid"] for r in top(list(k.values()), 5)}
    print(f"   A 自己按收藏排的前 5，和 K 的前 5 重合 {len(same)} 条")
    return k_rows


def order_check(tag_id):
    """标签视频列表的 order 和 ps 实际表现。1 次请求：传 order=likes、ps=50。"""
    print(f"\n== 4. 标签视频列表的 order 和 ps（标签 {tag_id}，传 order=likes、ps=50）")
    payload = call("/x/tag/ranking/archives", {"tag_id": tag_id, "pn": 1, "ps": 50, "order": "likes"})
    if "_error" in payload:
        print(f"   {status(payload)}")
        return
    data = payload.get("data") or {}
    arcs = data.get("archives") or []
    page = data.get("page") or {}
    favs = [(a.get("stat") or {}).get("favorite") or 0 for a in arcs]
    likes = [(a.get("stat") or {}).get("like") or 0 for a in arcs]
    pubs = [a.get("pubdate") or 0 for a in arcs]
    base = _FIRST_PAGE.get(tag_id) or []
    print(f"   返回 {len(arcs)} 条，page.size={page.get('size')}，page.count={page.get('count')}；"
          f"和不传 order 的第 1 页: {'相同' if [a.get('bvid') for a in arcs] == base[:len(arcs)] else '不同'}")
    print(f"   按收藏降序={'是' if favs == sorted(favs, reverse=True) else '否'}，"
          f"按点赞降序={'是' if likes == sorted(likes, reverse=True) else '否'}，"
          f"按发布时间降序={'是' if pubs == sorted(pubs, reverse=True) else '否'}")


def main():
    global COOKIES, _WBI, _calls, _done
    COOKIES = b._resolve_cookies()
    print(f"时间窗: {day(CUTOFF)} .. {day(NOW)}（近 {DAYS} 天）；登录态: {'有' if COOKIES.get('SESSDATA') else '无'}")
    try:
        _calls += 1  # 取 wbi key 也是一次请求
        _WBI = b.get_wbi_keys(timeout=15, cookies=COOKIES)
        _done = time.time()
    except Exception as e:
        print(f"取 wbi key 失败: {type(e).__name__} {getattr(e, 'code', '')} {str(e)[:120]}")
        return 1

    print("\n== 1. 标签信息和关键词搜索（A 是标签下近 30 天的视频，K 是关键词搜索按收藏排序的结果）")
    all_rows = {}
    for name, keyword, tag_names in OBJECTS:
        all_rows[name] = compare(name, keyword, tag_names)

    print("\n== 2. 搜索结果里的 tag 字段长什么样")
    for name, rows in all_rows.items():
        per = [len(r["tags"]) for r in rows]
        if not rows:
            print(f"   {name}: 没有结果")
            continue
        print(f"   {name}: {len(rows)} 条，每条 {min(per)} 到 {max(per)} 个标签，平均 {statistics.mean(per):.1f} 个")
        print(f"     样例（原样）: {rows[0]['tag_raw']}")

    print("\n== 3. 搜索结果里最常一起出现的标签（按视频条数，一个标签在一条视频里只算一次）")
    for name, rows in all_rows.items():
        counter = collections.Counter()
        for row in rows:
            counter.update(set(row["tags"]))
        print(f"   {name}（{len(rows)} 条）: " + "，".join(f"{t} {c}" for t, c in counter.most_common(30 if name == "Omarchy" else 10)))

    if _FIRST_PAGE:  # 用第一个查到的标签看 order 和 ps
        order_check(next(iter(_FIRST_PAGE)))

    print(f"\n== 5. 请求清单（共 {_calls} 次，含第 1 次取 wbi key；两次之间至少隔 {SLEEP} 秒）")
    print(f"   #1 GET /x/web-interface/nav {{}} -> 取 wbi key")
    print("\n".join(_LOG))
    return 0


if __name__ == "__main__":
    sys.exit(main())
