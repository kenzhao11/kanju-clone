# 网页片库展示急修报告（fix/web-catalog-display）

- 分支：`fix/web-catalog-display`（基于 `main d164127`，独立 worktree）
- 测试先行提交：`75fa7ac`（新增 `Tests/web-catalog-display.test.mjs`，旧代码上全红）
- 修复提交：`63825e6`
- 审核结论：审核开发复审通过（问题清单：无；专项 10/10、全量 328/328、构建通过、原生依赖 109/109、门禁静态 14/14）
- 生产部署：`main` `e5ec2ec` 已部署到 `kanju-api` 与 `zhuiju-web`；`gh-pages` 不算生产。
- 门禁：专项 10/10；全量 `node --test Tests/*.test.mjs` **328/328**；`check-web-native-deps` **109/109**；构建通过
- 常驻门禁：`scripts/check-web-catalog-display.mjs`（静态 14/14；本地 after API+真实浏览器 **91/91**）

## 一、根因

### 1. 卡片没片名
- `src/styles-premium.css` 中 `.pcard-link .p-title/.p-meta` 绝对定位在海报上且 `opacity: 0`，只在 hover 时显示；小字只有「年份 · 题材」，没有类型/更新状态。
- 继续观看卡片把标题/进度压在图上，meta 是「第3集 · 2:00 · 4%」，没有「看到第N集」。

### 2. 海报糊/显示不全
- 竖版海报（接口实测 200–270 宽、约 2:3）被塞进 `16:9` 卡片用 `object-fit: cover` 裁剪放大；详情相关推荐同样是 16:9 cover。
- 首页大轮播/继续观看在没有横图时也直接用竖图 cover；没有模糊背景与 contain 兜底。
- 接口图片字段盘点：
  - `/api/list`：只有 `poster`（竖图），没有 `backdrop`。
  - `/api/home-feed`、`/api/show`：`poster`（竖图）+ `backdrop`（横图 1920×1080）。
  - `poster` 为百度 `gimg` 代理 URL，参数只有 `fmt=webp`，无 w/h/quality 压缩参数；接口没有多尺寸/srcset 字段。实测宽度分布：200×280、210×300、213×316、218×304、270×405。
- 修复：竖版卡固定 2:3，`poster` 用 `object-fit: contain`；容器用同图模糊背景；图片宽高 `auto` + `max-width/max-height:100%`，**原图小于容器时按原始尺寸居中，不硬放大**。横图只在有 `backdrop` 时使用（轮播/继续观看）；无横图时竖图 contain + 模糊背景。加载失败回退片名占位 SVG。
- 分辨率结论：桌面 DPR1 下改后 `原始宽度 < 显示宽度×dpr` 为 0；DPR2 手机 174 CSS px 需 348px，超过接口 poster 最大 270px，属**接口本身只有小图**，未硬放大，仅报告。

### 3. 《交锋》集数虚高
- 根因在 D1 分集同步：`worker/api/src/episodes.js` 在已有 48 行时按 `offset=48` 再拉一页，上游返回第 1–40 集又被写入 idx 48–87，形成「第1–48集 + 第1–40集」共 88 行；`/api/show` 直接返回原始行，没有按集号去重，也没有按官方集数收口。
- 修复：
  - 新增 `worker/api/src/episode-merge.js`：按集号去重（同号保留先出现的正片，先不可播后出现可播则替换）；过滤预告/花絮/彩蛋/片花/幕后/特辑等进 `extras`；综艺「上/下/加更版」按完整期标签保留并按播出顺序排序；按 `remarks`（更新至 N 集/全 N 集）或 episodeCount 裁到官方集数。
  - `/api/show` 返回合并后的 `episodes`、`extras`、`episodeCount`/`availableEpisodeCount`；`/api/list` 卡片集数按官方集数收口。
  - `syncEpisodes` 已有分集 ≥ 标称集数时不再翻页追加，并裁掉 idx≥官方集数 的旧重复行；按上游集号落 idx，避免 offset 错位重复写入。
  - 前端 `src/episode-list.js` 用同一规则兜底（`data.js`、`player.js`），保证卡片小字、选集、自动下一集、批量下载使用同一份去重列表。

### 4. 分类页只有 23–24 部（追加项）
- 前端 `BROWSE_PAGE=24`，没有自动分页；`#browseMore` 在占位海报去重后 `items.length < 24` 时被隐藏，所以只剩 23–24 部且无路加载更多。
- `/api/list` 返回的 `total` 实际是 `rows.length`（当前页条数），不是真实总数；分类热榜只在 `offset < 100` 用 `hot_rank`，之后切回 heat 排序，跨页会重复/跳条；没有地区分组筛选。
- 修复：
  - 前端 `BROWSE_PAGE=60`，首屏自动补足到 ≥100（或片库结束）；`IntersectionObserver` 监听 `#browseSentinel` 自动分页直到 `total`，底部显示「已经到底了」；按 id 去重。
  - 电视剧页新增地区子分类：全部/国产/韩国/日本/欧美；`areaGroup` 传后端；选择写入 `sessionStorage(kj-lib-tv-area)`，返回时保持子分类与滚动位置（`kj-lib-scroll:*`）。
  - `/api/list` 返回 `COUNT(*)` 真实 total；分类热榜用 `LEFT JOIN hot_rank` 统一排序（hot_rank 前 100 后按热度补足，全部分页同一口径，加 id 稳定 tiebreak）；新增 `areaGroup` 过滤（国产=中国大陆；韩国=韩国；日本=日本；欧美=美国/英国/加拿大/澳大利亚/欧洲各国等）。
  - 接口地区字段：2320 部电视剧中 30 部（1.3%）地区为空，只在「全部」显示；其余按接口 `area` 字段归类。日本子分类片库实际只有 71 部（不足 100，已注明）。

## 二、验收数字（脚本生成）

脚本：`evidence/web-catalog-display/measure.json`（改前=线上生产，改后=本地生产构建 + 修复后的 API 逻辑；桌面 1440×900、手机 390×844，DPR=1）。

### 片名覆盖率（可见片名/卡片）
| 页面 | 改前桌面 | 改后桌面 | 改前手机 | 改后手机 |
|---|---|---|---|---|
| 首页 | 0/100（0%） | 100/100（100%） | 0/90（0%） | 100/100（100%） |
| 全部页首屏 | 0/24（0%） | 119/119（100%） | 0/24（0%） | 119/119（100%） |
| 搜索结果 | 0/24（0%） | 5/5（100%） | 0/24（0%） | 5/5（100%） |
| 继续观看 | 标题可见；meta「第3集 · 2:00 · 4%」 | 标题可见；meta「看到第3集 · 2:00 · 4%」 | 同左 | 同左 |

### 海报分辨率/裁切（脚本遍历已加载卡片）
| 页面/视口 | 竖图裁成横图 前→后 | 原始宽度 < 显示宽度×dpr 前→后 |
|---|---|---|
| 首页桌面 1440 | 11 → 0 | 3 → 0 |
| 首页手机 390 | 6 → 0 | 0 → 0 |
| 搜索桌面 1440 | 23 → 0 | 1 → 0 |
| 搜索手机 390 | 23 → 0 | 1 → 0 |
| 分类页顶部（电视/电影/综艺/动漫） | 21–24 → 0 | 1–3 → 0 |

### 《交锋》集数
| 指标 | 改前 | 改后 |
|---|---|---|
| `/api/show` 原始 episodes 行数 | 88 | 40 |
| 页面去重后可见集名数 | 48（1–48，1–40 重复） | 40（第1–40集） |
| 页面 `.ep` 按钮总数（多列表） | 176 | 80 |
| 详情/卡片小字 | 共 88 集 / 88 行 | 共 40 集 / 更新至第40集 |

抽查对比表（热门剧 20 + 综艺 5 + 动漫 5）：见 `episode-spotcheck.md`。改前有 5 部剧超官方（隐瞒之事 12/11、疾风劲草 13/12、嫁金钗 55/30、火场追凶 21/16、今天是太阳雨 26/24），改后全部 ≤ 官方，重复 0。综艺按期保留并去重（如《现在就出发 第4季》135→105，原为多条/重复期）。

### 分类分页与地区子分类
| 页面 | 改前可见数 | 改后首屏/滚到≥100可见 | 改后全库（API total） | 重复数 |
|---|---|---|---|---|
| 电视剧 | 23 | 119 | 2320 | 0 |
| 电影 | 24 | 120 | 1237 | 0 |
| 综艺 | 23 | 118 | 1033 | 0 |
| 动漫 | 24 | 120 | 1011 | 0 |
| 电视剧-国产 | 无子分类 | 117 | 1738 | 0 |
| 电视剧-韩国 | 无子分类 | 120 | 136 | 0 |
| 电视剧-日本 | 无子分类 | 71（全部，片库不足 100） | 71 | 0 |
| 电视剧-欧美 | 无子分类 | 120 | 276 | 0 |

- 桌面/手机计数一致（同一 API 数据）；每个子分类抽查 20 部核对地区字段，归错 0；港台/泰国等其他地区只在「全部」。
- 滚动到底提示「已经到底了」；日本子分类 71 部滚到底显示到底提示；无重复、无跳条。

## 三、截图（1440 / 390，改前 → 改后）
目录：`evidence/web-catalog-display/before/`、`after/`：
- 首页：`{desktop,mobile}-home.png`、`{desktop,mobile}-home-cards.png`
- 全部页/片库：`{desktop,mobile}-all.png`、`{desktop,mobile}-tv-top.png`、`{desktop,mobile}-{movie,variety,anime}-top.png`
- 搜索：`{desktop,mobile}-search.png`
- 继续观看：`{desktop,mobile}-continue.png`
- 《交锋》详情选集：`{desktop,mobile}-jiaofeng-detail.png`
- 分类滚动到第 100 部附近：`{desktop,mobile}-{tv,movie,variety,anime}-scrolled.png`
- 电视剧地区子分类：`{desktop,mobile}-tv-{cn,jp}.png`

## 四、门禁与测试
- 常驻脚本：`scripts/check-web-catalog-display.mjs`（配套 `scripts/catalog-browser-audit.py`），已写入 `README.md` 送审清单。
  - 检查项：`card-title` 片名覆盖率、`poster` 分辨率/裁切、`episode` 抽查集数不超官方与《交锋》40 集、`category` 每类 ≥100 且无重复 + 地区归类 + 到底提示。
- 本地 after 门禁结果：**91/91 passed**（含 API 与真实浏览器 DOM 检查）。
- 线上真实浏览器验收（`https://zhuiju.dpdns.org`）：桌面/手机卡片标题覆盖 100%，海报硬放大与裁切均 0；电视/电影/综艺/动漫滚动后 118–120 部且重复 0；国产 117、韩国 120、日本 76（实际总数不足 100）、欧美 120，重复 0；《交锋》40 集。
- 线上滚动截图校验：桌面/手机顶部与滚动截图 SHA-256 均不同，滚动位置实际变化；播放器可见第 1/20/40 集，设置菜单含 2.5x/3x。
- 回归测试：`Tests/web-catalog-display.test.mjs` 10 条（旧代码红、修复后全绿）。
- 全量：`node --test Tests/*.test.mjs` **328/328**；`check-web-native-deps` **109/109**；`npx vite build` 通过。
- 未改红线：`src/runtime.js`（字节未变）、`src/catalog.gen.js`、播放器缓冲/倍速逻辑、线路竞速/自动换源、下载线路排序、注入层、auth/数据库结构/中转。

## 五、改动文件
- `src/catalog-display.js`（新增）：类型/状态小字与卡片 meta。
- `src/episode-list.js`（新增）：前端分集去重/官方集数收口。
- `src/shell.js`：卡片片名/小字常显、2:3 竖版海报与占位兜底。
- `src/pages/home.js`：继续观看「看到第N集」、分类自动分页/到底提示、电视剧地区子分类与记忆/滚动恢复、无横图模糊背景。
- `src/pages/player.js`、`src/data.js`：统一使用去重后的集列表。
- `src/styles-premium.css`：竖版 2:3 contain 卡片、常显标题/小字、继续观看/轮播无横图兜底、分类到底提示。
- `worker/api/src/episode-merge.js`（新增）、`worker/api/src/index.js`、`worker/api/src/episodes.js`：集数合并/同步修复、`/api/list` total/稳定排序/areaGroup、`/api/show` 去重。
- `Tests/web-catalog-display.test.mjs`（新增）：10 条回归。
- `scripts/check-web-catalog-display.mjs`、`scripts/catalog-browser-audit.py`（新增）：常驻门禁。
- `README.md`：送审清单加入常驻门禁。
