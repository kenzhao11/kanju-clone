-- v16：降低 kanju-db D1 读取量（列表 COUNT/排序、搜索全表扫、后台多表 COUNT）
-- 编号说明：v15 已由 feat/netflix-badge 使用，本迁移固定为 v16，互不冲突。
-- 可在 schema.sql 之后重复执行（幂等）。

CREATE TABLE IF NOT EXISTS stats (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);

-- 初始/重算四个全表计数
INSERT INTO stats(key, value, updated_at) VALUES('shows', (SELECT COUNT(*) FROM shows), datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;
INSERT INTO stats(key, value, updated_at) VALUES('episodes', (SELECT COUNT(*) FROM episodes), datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;
INSERT INTO stats(key, value, updated_at) VALUES('sources', (SELECT COUNT(*) FROM sources), datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;
INSERT INTO stats(key, value, updated_at) VALUES('origin_defaults', (SELECT COUNT(*) FROM origin_defaults), datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;

-- 每个 content_kind 的 shows 计数（NULL 归入 key='kind:'）
INSERT INTO stats(key, value, updated_at)
SELECT 'kind:' || COALESCE(content_kind, ''), COUNT(*), datetime('now') FROM shows GROUP BY COALESCE(content_kind, '')
ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;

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

-- 复合索引支撑 content_kind=? ORDER BY heat_value DESC, updated_ts DESC 走索引序，不再临时 B 树全排。
CREATE INDEX IF NOT EXISTS idx_shows_kind_heat_updated ON shows(content_kind, heat_value DESC, updated_ts DESC);
-- 清理被新索引/现有索引完全覆盖的旧索引，减少每次 shows 写入的索引维护成本。
DROP INDEX IF EXISTS idx_shows_kind;
DROP INDEX IF EXISTS idx_shows_kind_heat;

-- FTS5 中文 trigram 索引（覆盖原 LIKE 的 5 个字段）；外部内容模式不重复存正文，由触发器同步。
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

-- 存量回填/重建（官方 rebuild 命令直接从 content='shows' 全量重建，幂等且不产生重复文档）
INSERT INTO shows_fts(shows_fts) VALUES('rebuild');
