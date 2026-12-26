-- D1 结构（与本地 SQLite 对齐）
CREATE TABLE IF NOT EXISTS shows (
  id TEXT PRIMARY KEY,
  work_id TEXT,
  export_id INTEGER,
  title TEXT,
  normalized_title TEXT,
  aliases TEXT,
  content_kind TEXT,
  year INTEGER,
  area TEXT,
  language TEXT,
  genres TEXT,
  actors TEXT,
  directors TEXT,
  poster TEXT,
  backdrop TEXT,
  poster_hd TEXT,
  backdrop_hd TEXT,
  tmdb_id INTEGER,
  tmdb_media TEXT NOT NULL DEFAULT '',
  netflix_regions TEXT NOT NULL DEFAULT '',
  netflix_original INTEGER NOT NULL DEFAULT 0,
  netflix_updated_at INTEGER,
  description TEXT,
  remarks TEXT,
  update_status TEXT,
  episode_progress TEXT,
  episode_count INTEGER,
  available_episode_count INTEGER,
  heat_value REAL,
  playback_count INTEGER,
  updated_at TEXT,
  updated_ts TEXT,
  synced_at TEXT,
  intro_end REAL,
  outro_from REAL,
  availability_state TEXT,
  availability_label TEXT,
  detail_url TEXT,
  fetched_at TEXT,
  pinyin_full TEXT NOT NULL DEFAULT '',
  pinyin_initials TEXT NOT NULL DEFAULT '',
  merge_key TEXT NOT NULL DEFAULT '',
  title_compact TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS episodes (
  show_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  number INTEGER,
  key TEXT,
  title TEXT,
  token TEXT,
  playback_count INTEGER,
  quality TEXT,
  line_label TEXT,
  provider TEXT,
  stream TEXT,
  stream_kind TEXT,
  resolved_at TEXT,
  PRIMARY KEY (show_id, idx)
);

CREATE TABLE IF NOT EXISTS sources (
  show_id TEXT NOT NULL,
  ep_idx INTEGER NOT NULL,
  provider TEXT NOT NULL,
  label TEXT,
  url TEXT,
  kind TEXT,
  fingerprint TEXT,
  segments INTEGER,
  duration REAL,
  quality INTEGER,
  status TEXT,
  checked_at TEXT,
  PRIMARY KEY (show_id, ep_idx, provider)
);

CREATE TABLE IF NOT EXISTS provider_health (
  show_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  verdict TEXT NOT NULL,
  detail TEXT,
  checked_at TEXT,
  PRIMARY KEY (show_id, provider)
);

CREATE TABLE IF NOT EXISTS provider_playback_stats (
  show_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY (show_id, provider)
);

CREATE TABLE IF NOT EXISTS provider_playback_attempts (
  attempt_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  show_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_playback_attempts_created ON provider_playback_attempts(created_at);

CREATE TABLE IF NOT EXISTS provider_baseline (
  show_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  ep_idx INTEGER,
  fingerprint TEXT,
  segments INTEGER,
  duration REAL,
  checked_at TEXT,
  PRIMARY KEY (show_id, provider)
);

CREATE TABLE IF NOT EXISTS progress (
  device TEXT NOT NULL,
  show_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  position REAL NOT NULL DEFAULT 0,
  duration REAL,
  updated TEXT NOT NULL,
  PRIMARY KEY (device, show_id)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  normalized_username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  avatar TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_progress (
  user_id TEXT NOT NULL,
  show_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  position REAL NOT NULL DEFAULT 0,
  duration REAL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, show_id)
);

CREATE TABLE IF NOT EXISTS auth_attempts (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS danmaku (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  show_id TEXT NOT NULL,
  ep_idx INTEGER NOT NULL,
  t REAL NOT NULL,
  text TEXT NOT NULL,
  color TEXT,
  device TEXT,
  created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_danmaku_ep ON danmaku(show_id, ep_idx, t);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_shows_heat ON shows(heat_value);
CREATE INDEX IF NOT EXISTS idx_shows_kind_area_heat ON shows(content_kind, area, heat_value DESC);
CREATE INDEX IF NOT EXISTS idx_shows_kind_area_updated ON shows(content_kind, area, updated_ts DESC);
CREATE INDEX IF NOT EXISTS idx_shows_kind_heat_updated ON shows(content_kind, heat_value DESC, updated_ts DESC);
CREATE INDEX IF NOT EXISTS idx_shows_kind_updated ON shows(content_kind, updated_ts DESC);
CREATE INDEX IF NOT EXISTS idx_shows_episode_count ON shows(episode_count);
CREATE INDEX IF NOT EXISTS idx_episodes_show ON episodes(show_id, idx);
CREATE INDEX IF NOT EXISTS idx_sources_show ON sources(show_id, ep_idx);
CREATE INDEX IF NOT EXISTS idx_health_verdict ON provider_health(verdict);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_user_progress_updated ON user_progress(user_id, updated_at DESC);

-- 原站默认线路对照：逐部实测原站播放页的默认线路，默认播放跟随它（见 src/origin-default.js）
CREATE TABLE IF NOT EXISTS origin_defaults (
  show_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  label TEXT,
  ep_idx INTEGER,
  ep_label TEXT,
  title TEXT,
  source TEXT,
  observed_at TEXT
);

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
CREATE INDEX IF NOT EXISTS idx_shows_tmdb_id ON shows(tmdb_id);
CREATE INDEX IF NOT EXISTS idx_shows_merge_key ON shows(merge_key);
CREATE VIRTUAL TABLE IF NOT EXISTS shows_aux USING fts5(
  title_compact, pinyin_full, pinyin_initials,
  content='shows', content_rowid='rowid', tokenize='trigram case_sensitive 0'
);

CREATE TRIGGER IF NOT EXISTS trg_shows_aux_ai AFTER INSERT ON shows BEGIN
  INSERT INTO shows_aux(rowid, title_compact, pinyin_full, pinyin_initials)
  VALUES (new.rowid, lower(replace(replace(replace(replace(replace(new.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(new.pinyin_full,''), COALESCE(new.pinyin_initials,''));
END;

CREATE TRIGGER IF NOT EXISTS trg_shows_aux_au AFTER UPDATE OF title, title_compact, pinyin_full, pinyin_initials ON shows
WHEN old.title IS NOT new.title OR old.title_compact IS NOT new.title_compact OR old.pinyin_full IS NOT new.pinyin_full OR old.pinyin_initials IS NOT new.pinyin_initials BEGIN
  INSERT INTO shows_aux(shows_aux, rowid, title_compact, pinyin_full, pinyin_initials)
  VALUES('delete', old.rowid, lower(replace(replace(replace(replace(replace(old.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(old.pinyin_full,''), COALESCE(old.pinyin_initials,''));
  INSERT INTO shows_aux(rowid, title_compact, pinyin_full, pinyin_initials)
  VALUES (new.rowid, lower(replace(replace(replace(replace(replace(new.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(new.pinyin_full,''), COALESCE(new.pinyin_initials,''));
END;

CREATE TRIGGER IF NOT EXISTS trg_shows_aux_ad AFTER DELETE ON shows BEGIN
  INSERT INTO shows_aux(shows_aux, rowid, title_compact, pinyin_full, pinyin_initials)
  VALUES('delete', old.rowid, lower(replace(replace(replace(replace(replace(old.title,' ',''),char(12288),''),char(9),''),char(10),''),char(13),'')), COALESCE(old.pinyin_full,''), COALESCE(old.pinyin_initials,''));
END;


-- v16：行数统计缓存表（替代列表 COUNT(*) 与后台多表 COUNT(*)）
CREATE TABLE IF NOT EXISTS stats (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO stats(key, value, updated_at) VALUES
  ('shows', 0, ''), ('episodes', 0, ''), ('sources', 0, ''), ('origin_defaults', 0, '');

CREATE TRIGGER IF NOT EXISTS trg_stats_shows_ai AFTER INSERT ON shows BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('shows', 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=value+1, updated_at=excluded.updated_at;
  INSERT INTO stats(key, value, updated_at) VALUES('kind:' || COALESCE(new.content_kind, ''), 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=value+1, updated_at=excluded.updated_at;
END;

CREATE TRIGGER IF NOT EXISTS trg_stats_shows_au AFTER UPDATE OF content_kind ON shows
WHEN old.content_kind IS NOT new.content_kind BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('kind:' || COALESCE(old.content_kind, ''), -1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=MAX(0, value-1), updated_at=excluded.updated_at;
  INSERT INTO stats(key, value, updated_at) VALUES('kind:' || COALESCE(new.content_kind, ''), 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=value+1, updated_at=excluded.updated_at;
END;

CREATE TRIGGER IF NOT EXISTS trg_stats_shows_ad AFTER DELETE ON shows BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('shows', -1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=MAX(0, value-1), updated_at=excluded.updated_at;
  INSERT INTO stats(key, value, updated_at) VALUES('kind:' || COALESCE(old.content_kind, ''), -1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=MAX(0, value-1), updated_at=excluded.updated_at;
END;

CREATE TRIGGER IF NOT EXISTS trg_stats_episodes_ai AFTER INSERT ON episodes BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('episodes', 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=value+1, updated_at=excluded.updated_at;
END;
CREATE TRIGGER IF NOT EXISTS trg_stats_episodes_ad AFTER DELETE ON episodes BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('episodes', -1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=MAX(0, value-1), updated_at=excluded.updated_at;
END;

CREATE TRIGGER IF NOT EXISTS trg_stats_sources_ai AFTER INSERT ON sources BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('sources', 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=value+1, updated_at=excluded.updated_at;
END;
CREATE TRIGGER IF NOT EXISTS trg_stats_sources_ad AFTER DELETE ON sources BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('sources', -1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=MAX(0, value-1), updated_at=excluded.updated_at;
END;

CREATE TRIGGER IF NOT EXISTS trg_stats_od_ai AFTER INSERT ON origin_defaults BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('origin_defaults', 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=value+1, updated_at=excluded.updated_at;
END;
CREATE TRIGGER IF NOT EXISTS trg_stats_od_ad AFTER DELETE ON origin_defaults BEGIN
  INSERT INTO stats(key, value, updated_at) VALUES('origin_defaults', -1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=MAX(0, value-1), updated_at=excluded.updated_at;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS shows_fts USING fts5(
  title, aliases, genres, actors, description,
  content='shows', content_rowid='rowid', tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_shows_fts_ai AFTER INSERT ON shows BEGIN
  INSERT INTO shows_fts(rowid, title, aliases, genres, actors, description)
  VALUES (new.rowid, new.title, new.aliases, new.genres, new.actors, new.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_shows_fts_au AFTER UPDATE OF title, aliases, genres, actors, description ON shows
WHEN old.title IS NOT new.title OR old.aliases IS NOT new.aliases OR old.genres IS NOT new.genres
  OR old.actors IS NOT new.actors OR old.description IS NOT new.description BEGIN
  INSERT INTO shows_fts(shows_fts, rowid, title, aliases, genres, actors, description)
  VALUES('delete', old.rowid, old.title, old.aliases, old.genres, old.actors, old.description);
  INSERT INTO shows_fts(rowid, title, aliases, genres, actors, description)
  VALUES (new.rowid, new.title, new.aliases, new.genres, new.actors, new.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_shows_fts_ad AFTER DELETE ON shows BEGIN
  INSERT INTO shows_fts(shows_fts, rowid, title, aliases, genres, actors, description)
  VALUES('delete', old.rowid, old.title, old.aliases, old.genres, old.actors, old.description);
END;


-- v18：全拼/首字母搜索字段、重复条目合并映射与追加线路、播放地址真实格式缓存
CREATE TABLE IF NOT EXISTS show_merges (
  old_id TEXT PRIMARY KEY,
  primary_id TEXT NOT NULL,
  merged_at TEXT NOT NULL DEFAULT '',
  content_kind TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_show_merges_primary ON show_merges(primary_id);
CREATE INDEX IF NOT EXISTS idx_show_merges_kind ON show_merges(content_kind, old_id);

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
