# MedBench Atlas — Medical AI Benchmark Audit & Community Platform (Beta Design Proposal)

> **定位**：基于 `medbench-audit`（2022.12–2026.10 全模态医学 AI 基准全景审计项目）打造的**交互式医学 Benchmark 导航、审计与社区打分平台**。解决研究者“面对海量医学 benchmark 不知如何筛选 2–3 个高质量基准”的核心痛点，同时开放社区人工评分与新基准提交入口。

---

## 1. 优秀 Web Template 调研与美学参考

结合学术基准排行榜（Benchmark Leaderboard）与临床数据图谱的使用场景，调研并融合了以下 5 个业界公认高水准的设计范式与开源模板思路：

| 参考平台 / 模板 | 值得借鉴的核心设计 | 本项目适配策略 |
|---|---|---|
| **Stanford HELM** (`crfm.stanford.edu/helm`) | 极高透明度的多维度矩阵、可追溯证据、分场景/分能力筛选 | 完整展示 5 大审计领域（CV/DP/RS/EV/TR）与 21 个细项的 `0/1/2/NA` 证据矩阵及论文原文引文 |
| **Artificial Analysis** (`artificialanalysis.ai`) | 极佳的信息层级、主表格内嵌微可视化进度条、散点象限图、丝滑筛选条 | 主榜内嵌 5 域色块微图、引用速率徽章、四象限散点图（高引高严谨 vs 被低估宝藏基准） |
| **Epoch AI Data Hub** (`epoch.ai/data`) | 学术出版物级的浅色编辑排版、精确的等宽对齐数字（tabular-nums）、开放科学元数据 | 采用“临床编辑美学”（Clinical Editorial）：暖白纸面底色 + 深海军蓝文字 + 外科青绿（Surgical Teal）主色 + 明暗双主题 |
| **LMSYS Chatbot Arena / OpenCompass** | 社区众包打分 + 多视角排序 + 清晰的 Top 推荐卡 | 每个医学方向顶部配备 **Top 3 推荐台（Top Recommendations）**，并支持人人参与多维度人工打分 |
| **MTEB Leaderboard (`embeddings-benchmark/leaderboard-frontend`) & `shadcn/ui + TanStack Table`** | 高性能客户端大表格排序/分页、侧边抽屉（Slide-over Drawer）查看详情 | 支持 2,138 篇真实基准毫秒级检索、排序、分页，点击行滑出审计详情抽屉，并支持 2–3 个基准并排对比 |

---

## 2. 核心功能架构

### 2.1 方向划分（9 大医学方向 + 多维筛选）
直接对齐 `data/final/benchmarks_final.csv` 的真实分类体系（共 2,138 篇论文 / 2,122 个独立基准）：
1. **临床诊疗 (Clinical Care & Diagnosis)** — 1,342
2. **医学知识 (Medical Knowledge)** — 323
3. **临床基因组与病理 (Clinical Genomics & Pathology)** — 134
4. **健康指标测量 (Health Measurement & Signals)** — 105
5. **医学证据 (Medical Evidence & Literature)** — 92
6. **公共卫生 (Public Health)** — 54
7. **临床药理 (Clinical Pharmacology)** — 43
8. **疾病与治疗信息 (Disease & Treatment Info)** — 33
9. **其他医学 (Other Medicine)** — 12

辅助筛选器：审计状态（全部 / 已完成 v1.5 深度审计 / 已有社区评分 / 社区新提交）、证据层级（Peer-Reviewed / High-Cited Preprint / Published Other）、基准角色（Benchmark/Challenge / Community Dataset / Method+Benchmark）、是否评测 LLM、发表年份、数据开放度、模态筛选。

### 2.2 四维排序与可调权重综合分（透明且兼顾学术严谨）
在论文本身遵循 `audit/framework.md`“**各维度单独报告、不做单一黑盒总分**”的基础上，Web 平台为了方便用户快速排序和筛选，采用**完全透明、用户可实时调权**的四维排序体系：

1. **Citation Impact（引用影响力）**
   - 数据来源：OpenAlex 与 Semantic Scholar 缓存的真实引用数（覆盖 1,996+ 篇），同时计算**月均引用速率（Citation Velocity）**，避免 2025–2026 新基准因发表时间短被老基准完全碾压。
   - 归一化：`Citation Score = 0.65 × logNorm(citations) + 0.35 × logNorm(citations_per_month)`（0–100）。

2. **LLM Audit Score（LLM 审计分）**
   - 数据来源：严格按照 `scripts/audit_rules.py` v1.5 的 5 大领域、21 个客观事实维度计算（`CV2-3`, `DP1-4`, `RS1-7`, `EV1-5`, `TR1-3`，每项 `0/1/2/NA`）。
   - 计算方式：对所有非 `NA` 维度求得分率（0–100），同时展示 5 个子域分（CV / DP / RS / EV / TR）与每项**论文原文引文（Verbatim Evidence Quotes）**，杜绝黑盒打分。

3. **Human Community Score（人工 / 社区评分）**
   - 开放给临床医生（Clinician）、医学 AI 研究者（Medical AI Researcher）、算法工程师与学生参与打分。
   - 4 个直观评估维度（每项 1–5 分，汇总映射到 0–100）：
     - **Clinical Relevance（临床相关性）**
     - **Gold Standard Trust（标准答案可信度）**
     - **Usability & Reproducibility（易用与可复现性）**
     - **Discrimination & Timeliness（区分度与时效性）**
   - 展示评分数与评审人角色标签，支持附简短评语。
   - *注：测试版内置了一批清晰标注为 `Beta Demo Seed` 的初始社区评分以便演示排序与打分体验，支持一键隐藏或新增真实评分。*

4. **Total Score（综合推荐分 — 支持自定义权重滑块）**
   - 默认权重：**45% LLM Audit + 35% Human Score + 20% Citation Impact**。
   - 内置 4 套场景预设（平衡推荐 / 临床严谨优先 65-25-10 / 社区口碑优先 25-60-15 / 高引影响优先 25-20-55），用户拖动滑块时排行榜与 Top 推荐会实时重算。
   - 对于尚未完成 v1.5 深度审计的目录条目，明确标示 `Catalog Screened · Pending Audit`，不伪造 LLM 审计分。

### 2.3 Top Recommendations（分方向精选推荐）
切换任意医学方向或筛选条件时，页面顶部自动生成该方向的 **Top 3 推荐基准卡片**：
- 自动提炼“推荐理由标签”（如 `全量临床核验 RS1=2`、`报告一致性统计 RS5=2`、`数据公开 TR1=2`、`按患者防泄漏划分 EV1=2`、`高引用速率`、`社区高口碑`）。
- 一键触发 **审计详情**、**我来打分** 或 **加入 2–3 基准对比篮**，直接回应 `hope.md` 筛选 2–3 个优质数据集的初衷。

### 2.4 基准对比器（Side-by-Side Compare）
允许勾选任意 2–3 个基准进行并排深度对比：叠加 5 域雷达图、21 项审计得分逐行比对、引用与社区评分对比、模态与访问权限对照。

### 2.5 社区添加新 Benchmark（Submit Benchmark）
提供两步式结构化提交流程：
- **Step 1 论文与资源信息**：Benchmark 名称、论文标题、医学方向、期刊/会议、年份、DOI/arXiv、数据/代码链接、模态、任务描述。
- **Step 2 可选 v1.5 快速自审清单**：勾选临床核验、多人独立标注、一致性统计、测试集防泄漏、外部验证、开放获取等事实项，实时预览自审预估分。
- 提交后立即可见（带 `Community Submitted` 标签），持久化保存，并支持一键导出兼容本项目 schema 的 JSON 文件用于后续审稿/PR 合入。

---

## 3. 测试版（Beta）与正式版（Production）技术方案对比

### 当前测试版（已实现于 `/web`）
为了保证**零外部依赖、离线开箱即用、100% 读写隔离在 `/web` 文件夹内**：
- **数据管线**：`web/scripts/build_dataset.py` 只读解析 `../data/final/benchmarks_final.csv`、`../data/tier/{openalex,s2}_cache.jsonl` 与 `../data/audit/{gt,claude_v1.5_test}/*.json`，输出静态数据包 `web/data/benchmarks.json`。
- **前端**：模块化原生 ES6 + 自定义 Clinical Editorial CSS 设计系统 + 原生 SVG 雷达图/柱状图/四象限散点图，毫秒级操作 2,138 条真实记录，内置中/英双语切换与浅/深色主题。
- **轻量持久化后端**：`web/server.py`（Python 3 标准库实现，零 pip 依赖），提供 `/api/state`、`/api/rate`、`/api/submit`、`/api/reset-demo`，将真实打分与新提交写入 `web/data/community_state.json`；若直接以静态网页托管（如 GitHub Pages），则自动降级到 `localStorage`。

### 后续正式上线演进路线（Production Roadmap）
当测试版验证完交互与指标体系后，可平滑升级为公网多用户平台：
1. **前端框架升级**：迁移至 **Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui + TanStack Table**，利用 SSR/ISR 优化学术搜索 SEO（每个 Benchmark 拥有独立永久链接 `/benchmark/<bibkey>`）。
2. **数据库与身份认证**：接入 **Supabase (PostgreSQL + Auth + RLS)** 或 FastAPI + PostgreSQL；支持 ORCID / Google Scholar / 机构邮箱验证，区分“认证临床医生评分”与“普通社区评分”（可加权统计）。
3. **自动 LLM 审计流水线**：用户提交新 Benchmark（DOI/arXiv PDF）后，后端队列自动触发 `prompts/audit.md` + `scripts/audit_rules.py` 双模型（Claude + DeepSeek）审计并校验原文引文，生成待审报告后由维护者一键通过入库。
4. **定时引用同步**：通过 GitHub Actions / Cron 每月自动拉取 OpenAlex & Semantic Scholar 最新引用数，刷新 Citation Velocity 与 SOTA 快照。
