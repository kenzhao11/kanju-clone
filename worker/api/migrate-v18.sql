-- v18：全拼/首字母搜索、重复条目合并、播放地址真实格式缓存
-- 幂等注意：ALTER TABLE 重复执行会报 duplicate column；请用 scripts/round3-migrate.mjs 检查 PRAGMA 后执行一次。
-- 数据回填（拼音字段、merge_key、重复合并）由 scripts/round3-migrate.mjs 完成。
ALTER TABLE shows ADD COLUMN pinyin_full TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN pinyin_initials TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN merge_key TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS show_merges (
  old_id TEXT PRIMARY KEY,
  primary_id TEXT NOT NULL,
  merged_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_show_merges_primary ON show_merges(primary_id);

CREATE TABLE IF NOT EXISTS merged_sources (
  show_id TEXT NOT NULL,
  ep_idx INTEGER NOT NULL,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  origin_show_id TEXT NOT NULL DEFAULT '',
  origin_label TEXT NOT NULL DEFAULT '',
  url TEXT,
  kind TEXT,
  fingerprint TEXT,
  segments INTEGER,
  duration REAL,
  quality INTEGER,
  status TEXT,
  checked_at TEXT,
  PRIMARY KEY (show_id, ep_idx, provider, label)
);
CREATE INDEX IF NOT EXISTS idx_merged_sources_show ON merged_sources(show_id, ep_idx);

CREATE TABLE IF NOT EXISTS play_format_cache (
  show_id TEXT NOT NULL,
  ep_idx INTEGER NOT NULL,
  line_key TEXT NOT NULL,
  ext TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (show_id, ep_idx, line_key)
);
CREATE INDEX IF NOT EXISTS idx_shows_merge_key ON shows(merge_key);
