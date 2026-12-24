-- v16 数据库层回滚脚本：移除 stats / shows_fts 及触发器与新复合索引，恢复被删的两个旧索引。
-- 适用场景：新版本 Worker 已回滚到 8abf1d1，同时希望恢复 v16 之前的 D1 结构与写入放大开销。
-- 注意：只回滚 Worker 代码而不执行本文件也兼容（旧代码不读 stats/shows_fts，新索引不影响结果正确性）。
DROP TRIGGER IF EXISTS trg_stats_shows_ai;
DROP TRIGGER IF EXISTS trg_stats_shows_au;
DROP TRIGGER IF EXISTS trg_stats_shows_ad;
DROP TRIGGER IF EXISTS trg_stats_episodes_ai;
DROP TRIGGER IF EXISTS trg_stats_episodes_ad;
DROP TRIGGER IF EXISTS trg_stats_sources_ai;
DROP TRIGGER IF EXISTS trg_stats_sources_ad;
DROP TRIGGER IF EXISTS trg_stats_od_ai;
DROP TRIGGER IF EXISTS trg_stats_od_ad;
DROP TRIGGER IF EXISTS trg_shows_fts_ai;
DROP TRIGGER IF EXISTS trg_shows_fts_au;
DROP TRIGGER IF EXISTS trg_shows_fts_ad;

DROP TABLE IF EXISTS shows_fts;
DROP TABLE IF EXISTS stats;

DROP INDEX IF EXISTS idx_shows_kind_heat_updated;
CREATE INDEX IF NOT EXISTS idx_shows_kind ON shows(content_kind);
CREATE INDEX IF NOT EXISTS idx_shows_kind_heat ON shows(content_kind, heat_value DESC);
