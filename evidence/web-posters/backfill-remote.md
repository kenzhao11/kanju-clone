# 生产 D1 海报回填记录（2026-12-24）

- 目标库：生产 D1 `kanju-db`（`shows` 共 5875 行）
- 结构变更：已执行 `worker/api/migrate-v13.sql`，新增 `poster_hd`、`backdrop_hd` 两列
- 回填脚本：`scripts/backfill-web-posters.mjs --remote --sql ... --concurrency ...`
- 匹配规则：中文标准化片名完全相等 + 年份完全相等；横图还必须宽度 >= 1280 且宽高比 >= 1.2
- 结果：
  - 有高清海报 `poster_hd`：2473 / 5875（42.1%）
  - 有合格横图 `backdrop_hd`：1654 / 5875（28.2%）
  - 严格匹配命中：2477（42.2%）；其余保持空，未伪造
  - 更新 `shows` 共 5875 行，写入 1050272 字节 SQL，D1 执行 5875 changes
- 首次并发 32 有 2882 条 TLS 握手失败，随后加 curl 重试并用 `--resume` 以并发 12 补跑完成，最终 errors=0
- 脚本同时修复：Windows 下 wrangler `--command` 参数被拆分的引号问题；本机代理环境 Node fetch 失败改为走 curl；支持 `--resume` 续跑
- 预览站 `https://zhuiju-web-posters-preview.kenzhao123.workers.dev` 已改为实时转发生产 API 并合并回填的 HD 字段：
  - 首页 100 卡片中 61 张带高清海报（其余为严格匹配未命中的旧海报）
  - 片库 117 卡片中 85 张带高清海报
  - 新聊斋：使用 w1280 横图背景；云初令：也已有合格横图背景（`mNff4Cv49lmJRBqZNAOpWbPUjCw.jpg`）
  - 桌面 1440×900 / 手机 390×844 静音 Chrome：pageerror=0
- 生产站 `zhuiju.dpdns.org` 尚未合并/部署新 API 与前端代码，因此正式站展示仍待后续部署上线
