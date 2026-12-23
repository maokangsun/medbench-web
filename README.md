# MedBench Atlas (Beta Web App)

面向 `medbench-audit` 的交互式医学 AI Benchmark 导航、审计与社区评分平台。本目录完全独立，所有文件均位于 `/web` 内，不改动项目其他目录。

## 两种运行模式

1. **GitHub Pages + Supabase 线上多用户审核模式（推荐公测）**
   - 详见 [SUPABASE_SETUP.md](file:///Users/sunmaokang/Downloads/medbench-audit/web/SUPABASE_SETUP.md)。
   - 在 Supabase `medbench` 项目依次运行 `supabase/schema.sql` 和 `supabase/ratings.sql`，填入 `js/config.js` 的公开 `SUPABASE_URL` 与 `SUPABASE_ANON_KEY`，即可实现：
     - GitHub 登录后按 16 条标准打分（每人每基准 1 份，可修改），见下方“打分与控制台”
     - 投稿时自动通过 OpenAlex / Crossref 核验 DOI/arXiv 并查重
     - 投稿是否先审核由控制台的开关决定，见“增加论文”
2. **本地单机演示模式（零配置开箱即用）**
   ```bash
   python3 web/server.py --port 8765
   ```
   浏览器打开 `http://127.0.0.1:8765`，投稿会保存在 `web/data/community_state.json`。打分只在 Supabase 模式下可用。

## 打分与控制台

- 在详情抽屉点“开始打分”，进入 `rate.html?bib=<bibkey>`。先填整体评价并确认，然后给 C1–C16 选 0/1/2 分。
- 追问按需出现：只有 0/1 分才问证据状态，其他记录项看前面的回答。规则都在 `js/rating-form.js`，选项与填写版 Excel 一致。
- 分数与记录不一致时只提醒，不拦截提交。草稿自动存在浏览器里。
- 人工分是所有公开评分总分的平均；每份总分是三组得分的平均，由数据库计算。
- 公开页面只显示打分人填写的姓名。GitHub 用户名只返回给管理员（投稿人能看到自己的），评分由 `supabase/ratings.sql`、投稿由 `supabase/schema.sql` 在数据库里限制。
- 数据存放：论文名单是仓库里的 `data/catalog.json`，引用量是 `data/citations_live.json`；新提交的论文在 Supabase 的 `submissions` 表，人工评分在 `ratings` 表，这两张表不会写回仓库。
- 控制台（管理员登录后在右上角头像菜单里）有五个标签：评分（查看、隐藏、删除、导出 CSV）、打分人、投稿（审核开关，可批量通过、拒绝或下架）、批量导入、引用更新。
- 标注阶段的上限：每人 24 小时最多新增 200 份评分、200 篇投稿，待审核投稿最多 200 篇，管理员不限。要改时，修改 `supabase/schema.sql` 和 `supabase/ratings.sql` 里的 `c_limit`，再在 Supabase 重新运行这两个文件。

## 增加论文

- 成批新增：重跑 `search_filter` 的检索筛选流程，更新审计总表，再运行 `scripts/build_dataset.py`。
- 打分人发现缺了某篇：点右上角“添加 Benchmark”，填好论文信息后选“下一步：给这篇论文打分”。也可以选“先保存，稍后打分”，留给自己或其他人之后再打。
  - 是否需要审核由控制台“投稿”标签里的开关决定（存在 `site_settings` 表，默认关闭）。关闭时论文保存后直接公开，管理员可以随时下架；开启时先进入待审核，投稿人可以先打分，通过后论文和评分一起公开。切换开关不改变已有论文的状态。
  - 没有经管理员审核的新论文，打分页比平时多一张“收录确认”卡（4 个问题，对应 `search_filter/SCOPE_v3.md` 的纳入标准）。它不计分，和评分一起保存在 `answers.scope`，显示在控制台的投稿标签里。
  - 开启审核时，投稿人看不到别人待审核的论文，所以两个人可能重复添加；控制台会在较晚的那一条上标“疑似重复”。
- 零散几篇到几百篇：用控制台的“批量导入”。粘贴 DOI 或 arXiv 编号，或上传 CSV（页面上可下载模板），自动补全信息并查重；选好方向后导入；开启审核时先进入待审核，关闭时直接公开。这些论文没有经过纳入标准，页面标为社区投稿，不计入审计总表的篇数。

## 我的贡献

登录后，右上角头像菜单里有“我的贡献”：列出自己添加的论文、提交的评分和没提交的草稿，可以修改或删除。规则由数据库执行：

- 自己的评分随时可以修改或删除。
- 自己添加的论文，在别人打分之前可以编辑或删除（删除时自己的评分一起删除）；别人打过分后只有管理员能改。
- 开启审核时，已公开的论文只有管理员能编辑。被拒绝或下架的论文，投稿人随时可以修改，保存后重新进入待审核。

## 引用数每周更新

- `.github/workflows/update-citations.yml` 每周一（北京时间 11:23 左右）运行 `scripts/update_citations.py`，写入 `data/citations_live.json` 并重新发布网页。也可以在仓库的 Actions 页面手动运行。
- 规则与筛选时相同：只用标题一致的记录，取 OpenAlex 和 Semantic Scholar 中较大的一个。
- 某个来源没有返回时沿用它上次的数字；新数字比原来少 20% 以上时保留旧值，列在控制台的“引用更新”里。
- `data/catalog.json` 里的引用数是 2026-11-28 的筛选快照，供论文使用，不会被每周更新改动。
- 建议在仓库 Settings → Secrets and variables → Actions 添加两个免费密钥：`OPENALEX_API_KEY`（openalex.org/settings/api）和 `S2_API_KEY`（semanticscholar.org/product/api）。没有密钥时，任务与其他人共用公共额度，可能查不全或失败；失败时网页保留上一次的数字。
- 任务会向 `main` 提交，所以本地推送前要先 `git pull --rebase`。

## 当上游审计数据更新时重新生成数据包

当审计流程写入新的审计记录，或审计总表有变化后，运行：

```bash
python3 web/scripts/build_dataset.py
```

该脚本**只读**上游数据，重新生成 `web/data/catalog.json` 和 `web/data/citation_ids.json`：名单取自 `search_filter/final_list/audit_master.csv`（审计总表），资源与任务描述取自 `search_filter/data/subdir/input.jsonl`。旧名单的审计结果和数据都不再使用。

审计结果按打分审计表（`audit/scoring_form/`，以中文 Word 版为准；网页用的规则在 `js/rubric.js`）写在 `web/data/audits.json`，以 bibkey 为键。每条记录包含 16 条标准（C1–C16）各自的分数 0/1/2、证据状态、原文摘录和位置，格式见 `scripts/build_dataset.py` 开头的说明。构建脚本只读这个文件，据此计算：
- 三组得分（可用、可信、可解释，0–100%）和总分（三组平均）；
- 提示标记：C1 = 0 为“不可获取”，C2 = 0 为“无法评测”，另有“快照日不可用”和“发表时已接近满分”。前三种标记的基准不进入推荐。

## 文件结构

```text
web/
├── DESIGN_PROPOSAL.md        # 方案设计、模板选型参考与正式版演进路线
├── SUPABASE_SETUP.md         # GitHub Pages + Supabase 完整上线配置指南
├── README.md                 # 本说明文件
├── server.py                 # 零依赖 Python 本地调试服务 + JSON 持久化 API
├── index.html                # 主页面（排行榜 / 全景洞察 / 审计标准 / 我的贡献 / 管理员控制台）
├── rate.html                 # 打分页
├── styles.css                # Clinical Editorial 浅/深色双主题设计系统
├── supabase/
│   ├── schema.sql            # 账号、管理员名单、审核开关与投稿：建表、触发器与 RLS
│   └── ratings.sql           # 评分表和读写函数（在 schema.sql 之后运行）
├── .github/workflows/
│   ├── update-citations.yml  # 每周更新引用数并重新发布
│   └── supabase-keepalive.yml# 每天读 4 次数据库，防止 Supabase 免费版因不活跃被暂停
├── deploy-templates/
│   └── deploy-pages.yml      # 可选 GitHub Actions Pages 部署模板
├── js/
│   ├── config.js             # Supabase 公开配置（URL & anon key）
│   ├── mine.js               # “我的贡献”页面
│   ├── contrib-api.js        # 审核开关与编辑投稿的接口
│   ├── supabase-client.js    # Supabase 登录、评分与投稿审核接口
│   ├── verifier.js           # OpenAlex / Crossref / DataCite 直连核验、批量查询与本地查重
│   ├── citations.js          # 引用数：读取每周更新的数字、来源说明、控制台的引用更新标签
│   ├── batch-import.js       # 控制台的批量导入标签
│   ├── app.js                # 交互主控（筛选、排序、抽屉详情、对比、提交、审核）
│   ├── rate.js               # 打分页
│   ├── rating-form.js        # 打分表的问题、选项、追问条件与一致性检查
│   ├── admin.js              # 控制台的评分与打分人标签、CSV 导出
│   ├── util.js               # 共用小工具（转义、链接、CSV、提示）
│   ├── scoring.js            # 透明加权综合分 & Top 3 推荐引擎
│   ├── charts.js             # 原生 SVG 趋势图、方向分布、四象限散点图、16 条标准得分分布
│   ├── i18n.js               # 中/英双语词典、方向分类与投稿的模态选项
│   ├── rubric.js             # 打分审计表的 16 条标准、提示标记与证据状态（审计标准页、打分页、抽屉、对比共用）
│   └── rubric-page.js        # 审计标准页：16 个简短问题，点开看完整规则
├── scripts/
│   ├── build_dataset.py      # 上游真实数据只读编译脚本
│   └── update_citations.py   # 每周引用更新脚本，只用标准库
└── data/
    ├── catalog.json          # 审计总表 2,319 篇 + 引用快照（2026-11-28）+ 主方向
    ├── citation_ids.json     # 每篇论文在 OpenAlex 和 Semantic Scholar 的记录编号
    ├── citations_live.json   # 每周更新的引用数，网页显示用
    ├── display_names.csv     # 人工指定的显示名；named_in_paper 填 no 表示论文没起名、显示的是描述，改完重跑构建脚本生效
    ├── citations_manual.csv  # 总表缺引用数的论文，人工或补查得到的引用数填在这里，重跑构建脚本生效
    └── audits.json           # 审计记录（尚未审计，目前为空；构建脚本只读不写）
```
