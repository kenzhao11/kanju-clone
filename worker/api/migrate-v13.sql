-- v13：网页海报高清化（TMDB 匹配成功才写入；相对路径 /api/img/tmdb/<尺寸>/<文件>，由 kanju-api 代理并缓存）
ALTER TABLE shows ADD COLUMN poster_hd TEXT;
ALTER TABLE shows ADD COLUMN backdrop_hd TEXT;
