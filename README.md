# MedBench Atlas (Beta Web App)

面向 `medbench-audit` 的交互式医学 AI Benchmark 导航、审计与社区评分平台。本目录完全独立，所有文件均位于 `/web` 内，不改动项目其他目录。

## 两种运行模式

1. **GitHub Pages + Supabase 线上多用户审核模式（推荐公测）**
   - 详见 [SUPABASE_SETUP.md](file:///Users/sunmaokang/Downloads/medbench-audit/web/SUPABASE_SETUP.md)。
   - 在 Supabase `medbench` 项目依次运行 `supabase/schema.sql` 和 `supabase/ratings.sql`，填入 `js/config.js` 的公开 `SUPABASE_URL` 与 `SUPABASE_ANON_KEY`，即可实现：
     - GitHub 登录后按 16 条标准打分（每人每基准 1 份，可修改），见下方“打分与控制台”
     - 投稿时自动通过 OpenAlex / Crossref 核验 DOI/arXiv 并查重
     - 投稿强制先入 `pending` 队列，管理员在控制台审批后上线。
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
- 公开页面只显示打分人填写的姓名。GitHub 用户名只返回给管理员，由 `supabase/ratings.sql` 在数据库里限制。
- 控制台（管理员登录后出现在顶部导航）有三个标签：评分（查看、隐藏、删除、导出 CSV）、打分人、投稿审核。

## 当上游审计数据更新时重新生成数据包

当审计流程写入新的审计记录，或更新了引用数据后，运行：

```bash
python3 web/scripts/build_dataset.py
```

该脚本**只读**上游数据，重新生成 `web/data/catalog.json`：名单取自 `search_filter/final_list/audit_master.csv`（审计总表），资源与任务描述取自 `search_filter/data/subdir/input.jsonl`。旧名单的审计结果和数据都不再使用。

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
├── index.html                # 主页面（排行榜 / 全景洞察 / 审计标准 / 管理员控制台）
├── rate.html                 # 打分页
├── styles.css                # Clinical Editorial 浅/深色双主题设计系统
├── supabase/
│   ├── schema.sql            # 账号、管理员名单与投稿：建表、触发器与 RLS
│   └── ratings.sql           # 评分表和读写函数（在 schema.sql 之后运行）
├── deploy-templates/
│   ├── deploy-pages.yml      # 可选 GitHub Actions Pages 部署模板
│   └── supabase-keepalive.yml# 防止 Supabase 免费版 7 天无访问休眠的保活定时任务
├── js/
│   ├── config.js             # Supabase 公开配置（URL & anon key）
│   ├── supabase-client.js    # Supabase 登录、评分与投稿审核接口
│   ├── verifier.js           # OpenAlex / Crossref CORS 直连核验与本地查重
│   ├── app.js                # 交互主控（筛选、排序、抽屉详情、对比、提交、审核）
│   ├── rate.js               # 打分页
│   ├── rating-form.js        # 打分表的问题、选项、追问条件与一致性检查
│   ├── admin.js              # 控制台的评分与打分人标签、CSV 导出
│   ├── util.js               # 共用小工具（转义、链接、CSV、提示）
│   ├── scoring.js            # 透明加权综合分 & Top 3 推荐引擎
│   ├── charts.js             # 原生 SVG 趋势图、方向分布、四象限散点图、16 条标准得分分布
│   ├── i18n.js               # 中/英双语词典与方向分类
│   └── rubric.js             # 打分审计表的 16 条标准、提示标记与证据状态（审计标准页、抽屉、对比、自审清单共用）
├── scripts/
│   └── build_dataset.py      # 上游真实数据只读编译脚本
└── data/
    ├── catalog.json          # 审计总表 2,319 篇 + 引用数 + 主方向
    ├── citations_manual.csv  # 总表缺引用数的论文，人工或补查得到的引用数填在这里，重跑构建脚本生效
    └── audits.json           # 审计记录（尚未审计，目前为空；构建脚本只读不写）
```
