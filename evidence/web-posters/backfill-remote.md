# 生产 D1 海报回填记录（2026-12-24）

- 目标库：生产 D1 `kanju-db`（`shows` 共 5875 行）
- 结构变更：已执行 `worker/api/migrate-v13.sql`，新增 `poster_hd`、`backdrop_hd` 两列
- 回填脚本：`scripts/backfill-web-posters.mjs --remote --sql ... --concurrency ...`（2026-12-24 第二轮：支持分季/特别篇/缺年份重复条目）
- 匹配规则：中文标准化片名完全相等 + 年份完全相等；横图还必须宽度 >= 1280 且宽高比 >= 1.2
- 最终结果（v2，含分季匹配）：
  - 有高清海报 `poster_hd`：3570 / 5875（60.8%）
  - 有合格横图 `backdrop_hd`：3306 / 5875（56.3%）
  - 匹配命中：3574（60.8%）；其余保持空，未伪造
  - 新增分季条目 1060 部、带 `·` 特别篇 19 部、缺年份重复条目 17 部；分季按 TMDB 该季海报且季播出年份一致（明确第N季允许相邻一年误差）
  - 指定 8 部全部补齐：现在就出发 第4季、请再好好活一次（含无年份重复条目）、欢迎来我家、鹊刀门传奇 第1季、风骚律师 第2季、奔跑吧·大湾区篇、王牌对王牌 第9季、色戒；海报/横图均经预览站代理返回 200
  - 更新 `shows` 共 5875 行，D1 执行 5875 changes
- 首次并发 32 有 2882 条 TLS 握手失败，随后加 curl 重试并用 `--resume` 以并发 12 补跑完成，最终 errors=0
- 脚本同时修复：Windows 下 wrangler `--command` 参数被拆分的引号问题；本机代理环境 Node fetch 失败改为走 curl；支持 `--resume` 续跑；标题标准化识别 `‧` 等间隔号；分季与特别篇匹配；缺年份仅在 TMDB 同名唯一时采用
- 预览站 `https://zhuiju-web-posters-preview.kenzhao123.workers.dev` 已改为实时转发生产 API 并合并回填的 HD 字段：
  - 首页 100 卡片中 61 张带高清海报（其余为未匹配旧海报）
  - 片库 117 卡片中 85 张带高清海报
  - 新聊斋、云初令均使用 w1280 横图背景
  - 桌面 1440×900 / 手机 390×844 静音 Chrome：pageerror=0
- 生产站 `zhuiju.dpdns.org` 部署上线见后续部署记录

- 测试：`Tests/web-posters.test.mjs` 16 条；全量 `node --test Tests/*.test.mjs` 347/347 通过
