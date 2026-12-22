# MedBench Atlas · Supabase + GitHub Pages 完整配置指南

> **已经上线、只是更新到新版打分表：** 先在 Supabase 的 SQL Editor 里运行一次 `supabase/ratings.sql`，再推送网页代码。不用重跑 `schema.sql`。

你已经在 Supabase 创建好了 **`medbench`** 项目。按照下面 **4 个步骤**（约 5 分钟）操作，即可让项目通过 `https://<你的用户名>.github.io/<仓库名>/` 对外开放，并同时具备：
- 全网用户使用 GitHub 登录打分（16 条标准，每人每基准 1 份，可修改）
- 新 Benchmark 投稿自动核验 DOI / arXiv 与查重，并强制先进入 `pending` 审核队列
- **仅你的管理员 GitHub 账号**登录后才可见「控制台」，管理评分、查看打分人的 GitHub 用户名、审核投稿

---

## 第 1 步：在 Supabase 初始化数据库与管理员权限

1. 打开 Supabase 控制台 → 进入你的 **`medbench`** 项目 → 左侧栏点 **SQL Editor** → **New query**。
2. 打开本文件夹下的 [supabase/schema.sql](file:///Users/sunmaokang/Downloads/medbench-audit/web/supabase/schema.sql)，全选复制。
3. **重点修改最后一行**（将 `'YOUR_GITHUB_USERNAME'` 改成你自己的 GitHub 用户名，比如 `'octocat'`，注意是 `@` 后面的登录名而不是昵称）：
   ```sql
   insert into public.admin_allowlist (github_username, note)
   values ('你的GitHub用户名', 'Primary GitHub Admin')
   on conflict (github_username) do nothing;
   ```
4. 点击 **Run** 执行。成功后，数据库会自动建好 `admin_allowlist`、`profiles`、`submissions` 三张表、行级安全规则（RLS）及访问授权（GRANT）。脚本可重复执行：更新后整份重新运行一次即可，不会删除已有投稿；但会清空旧投稿里的自评分，以及不以 http(s) 开头的仓库链接。
5. 新建一个查询，把 `supabase/ratings.sql` 全选复制进去，再点 **Run**。它建立评分表和读写函数，也可以重复执行，不会删除已有评分。

> ℹ️ **为什么这样设计最安全？**
> 我们没有在前端硬编码管理员密码，也没有信任用户自己可篡改的 `user_metadata`；而是在 PostgreSQL 触发器里只采信 GitHub OAuth 首次注册时的真实身份，并由数据库的 `public.is_admin()` 函数在服务端校验权限。

---

## 第 2 步：在 GitHub & Supabase 绑定 GitHub OAuth 登录

### 2.1 在 GitHub 创建 OAuth App
1. 打开 GitHub → 右上角头像 → **Settings** → 最下方 **Developer settings** → **OAuth Apps** → **New OAuth App**。
2. 按以下格式填写：
   - **Application name**：`MedBench Atlas`
   - **Homepage URL**：`https://<你的GitHub用户名>.github.io/medbench-atlas/`
     *(请把 `<你的GitHub用户名>` 和仓库名 `medbench-atlas` 换成你实际要建的仓库名)*
   - **Authorization callback URL**：先去 Supabase 控制台 → **Authentication → Providers → GitHub** 页面，把里面显示的 **Callback URL** 原封不动复制过来（形如 `https://<project-ref>.supabase.co/auth/v1/callback`）。
3. 点击 **Register application** 后，点击 **Generate a new client secret**，记下生成的 **Client ID** 和 **Client Secret**。

### 2.2 把密钥填回 Supabase
1. 回到 Supabase **`medbench`** 项目 → **Authentication → Providers → GitHub**：
   - 打开 **GitHub enabled** 开关
   - 填入刚才拿到的 **Client ID** 和 **Client Secret** → 点 **Save**。
2. 进入 **Authentication → URL Configuration**：
   - **Site URL**：填入 `https://<你的GitHub用户名>.github.io/medbench-atlas/`
   - **Redirect URLs**：添加下面两条（方便你本地调试 + 线上访问）：
     - `https://<你的GitHub用户名>.github.io/medbench-atlas/**`
     - `http://127.0.0.1:8765/**`

---

## 第 3 步：填写前端公开配置 `web/js/config.js`

1. 在 Supabase 控制台进入 **Project Settings → Data API**（或 **API Keys**），复制：
   - **Project URL**（只要主域名 `https://xxxxxx.supabase.co`，⚠️ **千万不要复制成带 `/rest/v1` 后缀的 Data API Endpoint！**）
   - **`Publishable key` 或 `anon public` key**（⚠️ 注意：只填公开 Key，**绝对不要填 `Secret key` / `service_role` key**！）
2. 打开 [js/config.js](file:///Users/sunmaokang/Downloads/medbench-audit/web/js/config.js)，填入这两个值：
   ```js
   export const APP_CONFIG = {
     SUPABASE_URL: "https://你的项目ID.supabase.co",
     SUPABASE_ANON_KEY: "你的anon-public-key",
     POLITE_EMAIL: "可选填你的邮箱（加速OpenAlex核验）",
   };
   ```
3. 本地验证一下（可选）：
   ```bash
   python3 web/server.py --port 8765
   ```
   打开 `http://127.0.0.1:8765`，此时页面顶部会显示 `Cloud Persistence (Supabase)` 与 **GitHub 登录** 按钮；用你的管理员 GitHub 账号登录后，顶部导航栏会自动出现 **`控制台`** 标签！

---

## 第 4 步：发布 `/web` 到 GitHub Pages

⚠️ **切记不要把外层的 `medbench-audit` 整个推到公开仓库**（外层包含 31 GB 数据与 `secret/` 目录）。只发布干净的 `/web` 目录即可（总大小约 3.6 MB）：

```bash
# 1. 复制干净的发布目录到桌面（不改动原项目任何文件）
cp -R /Users/sunmaokang/Downloads/medbench-audit/web ~/Desktop/medbench-atlas-site
cd ~/Desktop/medbench-atlas-site

# 2. 移除仅本地 Python 调试用的文件
rm -f server.py data/community_state.json

# 3. （强烈推荐）启用每 5 天保活脚本，防止 Supabase 免费版 7 天无访问休眠
mkdir -p .github/workflows
cp deploy-templates/supabase-keepalive.yml .github/workflows/supabase-keepalive.yml

# 4. 推送到你在 GitHub 新建的公开仓库（例如 medbench-atlas）
git init -b main
git add .
git commit -m "Launch MedBench Atlas with Supabase moderation"
git remote add origin https://github.com/<你的GitHub用户名>/medbench-atlas.git
git push -u origin main
```

5. 在 GitHub 仓库 → **Settings → Pages**：
   - **Source**：`Deploy from a branch`
   - **Branch**：`main` / `/ (root)` → **Save**。
6. 若你启用了上面的保活工作流，别忘了在 GitHub 仓库 → **Settings → Secrets and variables → Actions** 中添加两个 Repository Secrets：`SUPABASE_URL` 和 `SUPABASE_ANON_KEY`。

1～2 分钟后访问 `https://<你的GitHub用户名>.github.io/medbench-atlas/`，即可全网公测！
