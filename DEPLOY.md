# 在线卡库部署说明（card-share-server）

整套架构与云蓝图同构：**Supabase 负责上传与点赞（数据库 + Edge Functions），GitHub 仓库存放卡面图与静态 index.json，GitHub Actions 按数据库记录重建索引**。玩家在游戏内浏览/下载/点赞，下载的卡牌只是配方，制作实体卡需按上传者设定的档位**原价**消耗材料（DLL 内签名校验防改档）。

## 一、Supabase 项目

1. 到 [supabase.com](https://supabase.com) 新建免费项目。
2. SQL Editor 中执行 [`sql/schema.sql`](sql/schema.sql)。
3. 部署 Edge Functions（需要 Supabase CLI 登录并关联项目）：

```bash
supabase functions deploy upload-card
supabase functions deploy like-card
supabase secrets set CARD_SHARE_SALT=换成一段随机长字符串
supabase secrets set GITHUB_TOKEN=可写存储仓库内容的 PAT
supabase secrets set GITHUB_OWNER=你的GitHub用户名
supabase secrets set GITHUB_REPO=你的存储仓库名
supabase secrets set GITHUB_BRANCH=main
```

4. 侧边栏 Settings → API 记下 **Project URL** 与 **anon public key**（只需这两个公开值）。

## 二、图床仓库（blueprint-storage 结构）

把 [`blueprint-storage/`](blueprint-storage/) 的内容推送到任意 GitHub 仓库，并在该仓库 Settings → Secrets 添加：

- `SUPABASE_URL`、`SUPABASE_SERVICE_KEY`（update-index.yml 用它读数据库重建 index.json）

工作流 `update-index.yml` 会在每次 push 或每天定时跑一次 `generate_index.py`，把数据库最新记录（含点赞数）写入 `index.json` 并回推仓库。

## 三、模组端配置

编辑 `Source/SocketsAndCards/Core/Network/CardShareConfig.cs`，填入：

- `SupabaseUrl` / `SupabaseAnonKey`（第一步所得）
- `GitHubOwner` / `GitHubRepo` / `GitHubBranch`（第二步仓库）
- `SignSalt`（与 Edge Function 的 `CARD_SHARE_SALT` **完全一致**）

重新编译部署模组，锻造页右上出现「在线卡库」按钮即配置成功。

## 四、签名机制（防改档白嫖）

- 上传：Edge Function 用 `SHA256(id|title|tier|effectKey|zoom|offsetX|offsetY|SALT)` 生成签名，与元数据一起写入 index.json。
- 制作：模组端用内置 SALT 重算比对；任何字段（尤其 tier）被本地篡改即拒绝制作。
- 注意：SALT 随 DLL 分发，防的是"用记事本改 JSON 的普通玩家"，不是逆向高手；数据公平性由档位配方公开、原价扣费保证。

## 五、目录结构

```
card-share-server/
├── DEPLOY.md                          本文件
├── sql/schema.sql                     建库脚本
├── supabase/functions/upload-card/    上传分享（写GitHub+入库）
├── supabase/functions/like-card/      点赞（设备限频）
└── blueprint-storage/                 图床仓库内容
    ├── cards/                         卡面 PNG 与元数据
    ├── scripts/generate_index.py      索引重建脚本
    └── .github/workflows/update-index.yml
```
