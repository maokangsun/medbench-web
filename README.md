# MedBench Atlas (Beta Web App)

面向 `medbench-audit` 的交互式医学 AI Benchmark 导航、审计与社区评分平台。本目录完全独立，所有文件均位于 `/web` 内，不改动项目其他目录。

## 两种运行模式

1. **GitHub Pages + Supabase 线上多用户审核模式（推荐公测）**
   - 详见 [SUPABASE_SETUP.md](file:///Users/sunmaokang/Downloads/medbench-audit/web/SUPABASE_SETUP.md)。
   - 在 Supabase `medbench` 项目运行 `supabase/schema.sql`，填入 `js/config.js` 的公开 `SUPABASE_URL` 与 `SUPABASE_ANON_KEY`，即可实现：
     - GitHub 一键登录打分（每人每基准 1 条可更新评分）
     - 投稿时自动通过 OpenAlex / Crossref 核验 DOI/arXiv 并查重
     - 投稿强制先入 `pending` 队列，仅管理员 GitHub 账号登录后可见「审核队列」并审批上线。
2. **本地单机演示模式（零配置开箱即用）**
   ```bash
   python3 web/server.py --port 8765
   ```
   浏览器打开 `http://127.0.0.1:8765`，社区打分与投稿会保存在 `web/data/community_state.json`。

## 当上游审计数据更新时重新生成数据包

当你在主项目完成更多论文的 v1.5 审计或更新引用缓存后，只需运行：

```bash
python3 web/scripts/build_dataset.py
```

该脚本**只读** `../data/`，自动重新生成 `web/data/catalog.json`、`web/data/audits.json` 与 `web/data/seed_community.json`。

## 文件结构

```text
web/
├── DESIGN_PROPOSAL.md        # 方案设计、模板选型参考与正式版演进路线
├── SUPABASE_SETUP.md         # GitHub Pages + Supabase 完整上线配置指南
├── README.md                 # 本说明文件
├── server.py                 # 零依赖 Python 本地调试服务 + JSON 持久化 API
├── index.html                # 主页面（排行榜 / 全景洞察 / v1.5 标准 / 管理员审核队列）
├── styles.css                # Clinical Editorial 浅/深色双主题设计系统
├── supabase/
│   └── schema.sql            # PostgreSQL 建表、防刷触发器与 RLS 权限隔离策略
├── deploy-templates/
│   ├── deploy-pages.yml      # 可选 GitHub Actions Pages 部署模板
│   └── supabase-keepalive.yml# 防止 Supabase 免费版 7 天无访问休眠的保活定时任务
├── js/
│   ├── config.js             # Supabase 公开配置（URL & anon key）
│   ├── supabase-client.js    # Supabase 登录、评分与审核状态机接口封装
│   ├── verifier.js           # OpenAlex / Crossref CORS 直连核验与本地查重
│   ├── app.js                # 交互主控（筛选、排序、抽屉详情、打分、对比、提交、审核）
│   ├── scoring.js            # 透明加权综合分 & Top 3 推荐引擎
│   ├── charts.js             # 原生 SVG 雷达图、趋势图、四象限散点图、21 维热力分布
│   └── i18n.js               # 中/英双语词典与 v1.5 21 维度审计量表元数据
├── scripts/
│   └── build_dataset.py      # 上游真实数据只读编译脚本
└── data/
    ├── catalog.json          # 2,138 篇真实医学基准目录 + 引用数 + 审计摘要
    ├── audits.json           # 80 篇详细审计记录（70 篇 v1.4/1.5 + 10 篇 Pilot v0.8）
    └── seed_community.json   # 清晰标注的 Beta 演示社区评分
```
