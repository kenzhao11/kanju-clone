-- v15：Netflix 上架标识（基于 TMDB id 的 JustWatch watch/providers 结果）与官方 Top 10 周榜
-- 只给已有 tmdb_id 的片写 netflix_* 字段；未匹配保持空字符串/0，绝不按片名猜对应关系。
ALTER TABLE shows ADD COLUMN tmdb_id INTEGER;
ALTER TABLE shows ADD COLUMN netflix_regions TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN netflix_original INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shows ADD COLUMN netflix_updated_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_shows_tmdb_id ON shows(tmdb_id);

CREATE TABLE IF NOT EXISTS netflix_top10_meta (
  week_start TEXT PRIMARY KEY,
  week_end TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL DEFAULT 0,
  entry_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS netflix_top10_entries (
  week_start TEXT NOT NULL,
  week_end TEXT NOT NULL,
  region TEXT NOT NULL,
  media_type TEXT NOT NULL,
  rank INTEGER NOT NULL,
  netflix_title TEXT NOT NULL DEFAULT '',
  season_title TEXT NOT NULL DEFAULT '',
  match_status TEXT NOT NULL DEFAULT 'unmatched',
  tmdb_id INTEGER,
  show_id TEXT,
  in_library INTEGER NOT NULL DEFAULT 0,
  display_title TEXT NOT NULL DEFAULT '',
  poster TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (week_start, region, media_type, rank)
);
CREATE INDEX IF NOT EXISTS idx_netflix_entries_period ON netflix_top10_entries(week_start, region, media_type);
