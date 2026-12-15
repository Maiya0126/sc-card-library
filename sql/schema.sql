-- 装备拓展：在线卡库建库脚本（Supabase SQL Editor 执行）
-- 记录每张分享的卡牌：元数据 + like 明细（设备去重）+ download 计数
-- 幂等版本：可重复执行，不会报错

-- ---------- 表 ----------
create table if not exists share_cards (
  id           text primary key,                -- uuid 无短横线
  title        text not null,
  tier         int  not null check (tier between 1 and 5),
  effect_key   text not null,
  zoom         float8 not null default 1,
  offset_x     float8 not null default 0,
  offset_y     float8 not null default 0,
  sign         text not null,                   -- 档位防篡改签名
  author       text not null default '',
  tags         text not null default '',        -- 预设标签，逗号分隔（最多3个）
  device_id    text not null,                   -- 上传设备（限频与封禁粒度）
  likes        int  not null default 0,
  downloads    int  not null default 0,
  created_at   timestamptz not null default now()
);

create table if not exists card_likes (
  card_id   text not null references share_cards(id) on delete cascade,
  device_id text not null,
  liked_at  timestamptz not null default now(),
  primary key (card_id, device_id)
);

create table if not exists card_devices (
  device_id  text primary key,
  name       text not null default '',        -- 分享者昵称
  uploaded   int  not null default 0,
  banned     boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------- 索引 ----------
create index if not exists idx_share_cards_device_created on share_cards (device_id, created_at desc);
create index if not exists idx_card_likes_device on card_likes (device_id);

-- ---------- RLS ----------
alter table share_cards  enable row level security;
alter table card_likes   enable row level security;
alter table card_devices enable row level security;

-- ---------- 策略（幂等） ----------
drop policy if exists "public read cards"  on share_cards;
create policy "public read cards"  on share_cards  for select using (true);

drop policy if exists "public read likes"  on card_likes;
create policy "public read likes"  on card_likes   for select using (true);

drop policy if exists "public read device" on card_devices;
create policy "public read device" on card_devices for select using (true);

-- ---------- 权限（匿名只读，service_role 全权限，幂等） ----------
grant usage on schema public to anon, authenticated, service_role;
grant select on all tables in schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
