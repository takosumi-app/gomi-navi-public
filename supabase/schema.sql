-- 成田ゴミ袋ナビ：データベースの最初の形（2026-12-05）
-- Supabase の SQL Editor に貼り付けて「Run」で実行する。何度実行しても壊れないように作ってある。
-- 方針：だれでも「見る」ことはできる。「書く」のはサーバー（Cloudflare）だけが行う（不正対策のため）。

-- 1. お店（売り場）
create table if not exists public.shops (
  id          bigint generated always as identity primary key,
  name        text not null unique,            -- 例：コーナン そよら成田ニュータウン店
  chain       text,                            -- 例：コーナン
  area        text,                            -- 例：ニュータウン、大栄、下総
  floor       text,                            -- 同じ建物に売り場が複数あるとき（例：1階）
  lat         double precision,
  lng         double precision,
  in_narita   boolean not null default true,   -- 成田市外の店（富里など）は false
  city        text not null default 'narita' check (city in ('narita','tomisato')), -- お店のある市（2026-12-15 追加）
  handles_bag text not null default 'unknown' check (handles_bag in ('yes','no','unknown')),
  created_at  timestamptz not null default now()
);

-- 2. 値段の投稿
create table if not exists public.posts (
  id          bigint generated always as identity primary key,
  shop_id     bigint not null references public.shops(id),
  bag_type    text not null check (bag_type in ('kanen','pet','pla','binkan','kana','tmoyasu','tmoyasanai','tbin','tpet')), -- t〜 は富里市の袋（2026-12-15）
  bag_size    text not null check (bag_size in ('tokudai','dai','sho')),
  sheets      int  not null default 10 check (sheets between 1 and 100),
  price       int  not null check (price between 1 and 2000),   -- 1袋（1パック）の税込価格
  source      text not null check (source in ('receipt','photo','m-receipt','m-tag')),
  geo_ok      boolean not null default false,  -- 位置でお店を確認できたか
  seen_on     date not null,                   -- 買った日・見た日
  user_id     uuid references auth.users(id),  -- 登録した人の投稿だけ入る（未登録は null）
  status      text not null default 'pending' check (status in ('pending','ok','hidden')),
  image_hash  text,                            -- 同じ写真の使い回しを見つけるため（画像そのものは保存しない）
  created_at  timestamptz not null default now()
);
create index if not exists posts_lookup on public.posts (bag_type, bag_size, status, seen_on desc);
create index if not exists posts_image  on public.posts (image_hash);

-- 3. 登録した人のニックネームと経験値
create table if not exists public.profiles (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  nickname    text not null check (char_length(nickname) between 1 and 12),
  xp          int  not null default 0,
  blank_count int  not null default 0,          -- 埋めた空白マスの数
  created_at  timestamptz not null default now()
);

-- 4. お問い合わせ
create table if not exists public.contacts (
  id          bigint generated always as identity primary key,
  kind        text not null,
  message     text not null check (char_length(message) <= 2000),
  user_id     uuid references auth.users(id),
  created_at  timestamptz not null default now()
);

-- 安全装置（RLS）：全部のテーブルで有効にする
alter table public.shops    enable row level security;
alter table public.posts    enable row level security;
alter table public.profiles enable row level security;
alter table public.contacts enable row level security;

-- だれでも見てよいもの
drop policy if exists "shops are public" on public.shops;
create policy "shops are public" on public.shops for select using (true);

drop policy if exists "visible posts are public" on public.posts;
create policy "visible posts are public" on public.posts for select using (status <> 'hidden');

drop policy if exists "profiles are public" on public.profiles;
create policy "profiles are public" on public.profiles for select using (true);
-- お問い合わせは、だれも見られない（運営者は管理画面で見る）

-- 画面から読むための権限（書き込みは与えない）
grant select on public.shops, public.posts, public.profiles to anon, authenticated;

-- 最初のお店（取扱い確認済み）と、実データ第1号
insert into public.shops (name, chain, area, handles_bag)
values ('コーナン そよら成田ニュータウン店', 'コーナン', 'ニュータウン', 'yes')
on conflict (name) do nothing;

insert into public.posts (shop_id, bag_type, bag_size, sheets, price, source, seen_on, status)
select id, 'kanen', 'sho', 10, 52, 'receipt', date '2026-12-04', 'ok'
from public.shops where name = 'コーナン そよら成田ニュータウン店'
and not exists (select 1 from public.posts p join public.shops s on s.id = p.shop_id
                where s.name = 'コーナン そよら成田ニュータウン店' and p.price = 52 and p.seen_on = date '2026-12-04');

-- サーバー（Cloudflare、secret キー＝service_role）が読み書きするための権限（2026-12-05 追加）
-- 新しいプロジェクトでは自動で付かないことがあるため、明示的に与える
grant usage on schema public to service_role;
grant select, insert, update on public.shops, public.posts, public.profiles, public.contacts to service_role;
grant usage, select on all sequences in schema public to service_role;

-- お店の住所（Google の Places API で座標を調べたときに一緒に保存。2026-12-07 追加）
alter table public.shops add column if not exists address text;

-- 使われ方の記録（行動ログ）と、気づいたこと（長文OK）（2026-12-08 追加）
create table if not exists public.events (
  id          bigint generated always as identity primary key,
  device      text,                              -- 端末ごとのランダムな番号（名前・連絡先は入れない）
  name        text not null check (char_length(name) <= 20),   -- open / page / click / miss / rage / read / post / fix / mood / feedback / jserr
  screen      text,
  detail      jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists events_name_time on public.events (name, created_at desc);
create index if not exists events_device on public.events (device, created_at);
alter table public.events enable row level security;      -- だれも見られない（運営者は管理画面で見る）
grant select, insert on public.events to service_role;
alter table public.contacts add column if not exists screen text;
alter table public.contacts add column if not exists device text;
alter table public.contacts drop constraint if exists contacts_message_check;
alter table public.contacts add constraint contacts_message_check check (char_length(message) <= 10000);
grant usage, select on all sequences in schema public to service_role;

-- 返信ボックスと「みんなの声で直したこと」（2026-12-08 追加）
alter table public.contacts add column if not exists nickname text;     -- 紹介してよい名前（任意）
alter table public.contacts add column if not exists reply text;        -- 運営者からの返事
alter table public.contacts add column if not exists replied_at timestamptz;
create table if not exists public.changes (
  id          bigint generated always as identity primary key,
  title       text not null check (char_length(title) <= 80),
  body        text,
  credit      text,                              -- 「〇〇さんの意見です」の〇〇（任意）
  contact_id  bigint references public.contacts(id) on delete set null,
  created_at  timestamptz not null default now()
);
alter table public.changes enable row level security;
grant select, insert, update, delete on public.changes to service_role;
grant usage, select on all sequences in schema public to service_role;

-- デマ対策：投稿した端末の番号と、確認待ちになった理由（2026-12-09 追加）
alter table public.posts add column if not exists device text;
alter table public.posts add column if not exists note text;
create index if not exists posts_device_time on public.posts (device, created_at desc);

-- Googleログインの受け渡し（ログイン画面 → アプリ本体）。15分以内に1回だけ受け取れる（2026-12-09 追加）
create table if not exists public.auth_handoff (
  pid         text primary key,
  session     jsonb not null,
  created_at  timestamptz not null default now()
);
alter table public.auth_handoff enable row level security;   -- だれも直接は見られない
grant select, insert, update, delete on public.auth_handoff to service_role;

-- 2026-12-09 新しいお店の確認（いたずら対策）：投稿で新しく作られたお店は reviewed=false。運営者がOKするまで地図に出さない
alter table public.shops add column if not exists reviewed boolean not null default true;

-- 2026-12-15 富里版（Issue #14/#15）：本番には次を実行済み
-- alter table public.shops add column if not exists city text not null default 'narita' check (city in ('narita','tomisato'));
-- update public.shops set city='tomisato' where name like '%富里%';
-- alter table public.posts drop constraint if exists posts_bag_type_check;
-- alter table public.posts add constraint posts_bag_type_check check (bag_type in ('kanen','pet','pla','binkan','kana','tmoyasu','tmoyasanai','tbin','tpet'));
