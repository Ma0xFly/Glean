"""探测：B站 wbi 搜索接口能否按收藏/评论排序，以及结果行里有哪些互动字段。

复用 Agent-Reach 自带的签名函数，不改动它的代码。
"""
import sys
import time

sys.path.insert(0, "/home/myx/Projects/Agent-Reach")
from agent_reach.native import bilibili as b  # noqa: E402

cookies = b._resolve_cookies()
image, sub = b.get_wbi_keys(timeout=15, cookies=cookies)
seen = {}
for order in (None, "stow", "scores", "click", "pubdate"):
    params = {"search_type": "video", "keyword": "Claude Code 教程", "page": 1, "page_size": 30}
    if order:
        params["order"] = order
    try:
        payload = b.fetch_json(
            f"{b.API}/x/web-interface/wbi/search/type?{b.sign_wbi_params(params, image, sub)}",
            timeout=20, cookies=cookies, action="search",
        )
    except Exception as e:  # 接口报错也要看到原因
        print(order, "ERR", type(e).__name__, str(e)[:120])
        continue
    rows = (payload.get("data") or {}).get("result") or []
    label = order or "default"
    seen[label] = [r.get("bvid") for r in rows]
    stat_keys = sorted(k for k in (rows[0].keys() if rows else []) if k in
                      ("play", "video_review", "favorites", "like", "review", "danmaku", "favorites_rank", "attention"))
    print(f"== order={label}: code={payload.get('code')} n={len(rows)} 互动字段={stat_keys}")
    for r in rows[:5]:
        print("   ", r.get("bvid"), (r.get("title") or "")[:22], "play=", r.get("play"),
              "review=", r.get("video_review"), "fav=", r.get("favorites"), "like=", r.get("like"))
    time.sleep(1.5)

d = seen.get("default") or []
for k, v in seen.items():
    print(f"与默认结果前10重合: {k} -> {len(set(v[:10]) & set(d[:10]))}/10")
