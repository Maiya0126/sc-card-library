#!/usr/bin/env python3
"""
装备拓展：在线卡库索引重建脚本
由 GitHub Actions 在图床仓库中调用：读取 Supabase 数据库中所有 share_cards 记录，
生成 index.json 写回仓库根目录。游戏客户端只读这一个静态文件。

所需环境变量（在仓库 Secrets 中配置）：
  SUPABASE_URL          项目地址
  SUPABASE_SERVICE_KEY  service role key（仅服务端使用，不得泄露）
"""
import json
import os
import sys
import urllib.request

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")
OUT = os.path.join(os.path.dirname(__file__), "..", "index.json")


def fetch_cards():
    url = f"{SUPABASE_URL}/rest/v1/share_cards?select=id,title,tier,effect_key,zoom,offset_x,offset_y,sign,author,tags,likes,downloads,created_at&order=created_at.desc"
    req = urllib.request.Request(url, headers={
        "apikey": SERVICE_KEY,
        "Authorization": f"Bearer {SERVICE_KEY}",
    })
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    if not SUPABASE_URL or not SERVICE_KEY:
        print("missing SUPABASE_URL / SUPABASE_SERVICE_KEY", file=sys.stderr)
        sys.exit(1)

    rows = fetch_cards()
    index = [
        {
            "id": r["id"],
            "title": r["title"],
            "tier": r["tier"],
            "effectKey": r["effect_key"],
            "author": r["author"],
            "createdAt": r["created_at"],
            "likes": r["likes"],
            "downloads": r["downloads"],
            "tags": [t for t in (r.get("tags") or "").split(",") if t],
            "zoom": r["zoom"],
            "offsetX": r["offset_x"],
            "offsetY": r["offset_y"],
            "sign": r["sign"],
        }
        for r in rows
    ]
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
    print(f"index.json rebuilt: {len(index)} cards")


if __name__ == "__main__":
    main()
