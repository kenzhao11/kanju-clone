-- v17：Netflix 周榜媒体命名空间独立记录（TMDB /movie 还是 /tv 对上的）
-- tmdb_media: 'movie' | 'tv' | ''（空串表示老数据未知，走兼容推断）。
-- 幂等注意：SQLite ALTER TABLE 重复执行会报 duplicate column，部署门禁/脚本按 PRAGMA 检查后执行一次。
ALTER TABLE shows ADD COLUMN tmdb_media TEXT NOT NULL DEFAULT '';
