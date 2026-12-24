// The rating page (rate.html?bib=...): one long form, scored with the mouse.
// What is asked and when a follow-up appears is defined in rating-form.js.

import { DIRECTIONS, IMAGING_DOMAINS } from "./i18n.js";
import { RUBRIC_GROUPS, RUBRIC_CRITERIA, RUBRIC_SCHEMA } from "./rubric.js";
import {
  RUBRIC_IDS, RECORDS, CASE_FILTERS, RECOMMEND_OPTIONS, ROLE_OPTIONS, STATUS_OPTIONS, SCOPE_QUESTIONS, SCOPE_OPTIONS, scopeComplete,
  casesOf, rulesFor, visibleRecords, needsStatus, impliedStatus, missingFor, mismatchFor, mismatches,
  toggleTick, clean, hasScore, optionLabel,
} from "./rating-form.js";
import {
  isSupabaseConfigured, signInWithGitHub, loadAuthProfile, fetchRatings, fetchMyRating, saveRating, fetchSubmissions,
} from "./supabase-client.js";
import { esc, paperUrl, safeHttpUrl, showToast } from "./util.js";

const RETURN_KEY = "medbench_rate_return";   // sign-in drops the query string, so the paper is kept here
const UI_KEY = "medbench_ui";                // language and theme, for this browser tab only
const NAME_KEY = "medbench_rater";           // name and role typed last time

const ui = { lang: "en", theme: "light", ...readJson(sessionStorage, UI_KEY) };
const S = {
  bib: "", item: null, needLogin: false, auth: { user: null }, others: [], mine: null, hidden: false,
  form: null, showMissing: false, saving: false, result: null, openNotes: new Set(), error: "",
};

const T = (zh, en) => ui.lang === "zh" ? zh : en;
const main = document.getElementById("rate-main");
// A submitted paper that is not public yet
const isPending = () => S.item?.status === "pending";
// A submitted paper that no admin has checked: its raters also answer the scope questions
const asksScope = () => Boolean(S.item?.submission_id) && !S.item.reviewed_at;

function readJson(store, key) {
  try { return JSON.parse(store.getItem(key)) || {}; } catch { return {}; }
}
function writeJson(store, key, value) {
  try { store.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

// ==================== Form state and draft ====================
const draftKey = () => `medbench_rating_draft_v1:${S.auth.user.id}:${S.item.bibkey}`;
const saveDraft = () => writeJson(localStorage, draftKey(), { ...S.form, form_version: RUBRIC_SCHEMA });

function emptyForm() {
  const saved = readJson(localStorage, NAME_KEY);
  const last = saved.uid === S.auth.user.id ? saved : {};   // not the name of someone else on this computer
  return {
    reviewer: last.reviewer || "", role: last.role || "", track: "", recommend: null, concern: "", locked: false,
    scope: {}, answers: {}, cases: {}, note: "",
  };
}

function formFromRating(r) {
  return {
    reviewer: r.reviewer, role: r.role, track: r.track || "", recommend: r.recommend, concern: r.concern, locked: true,
    scope: r.answers?.scope || {}, answers: r.answers || {}, cases: {}, note: r.note || "",
  };
}

const ans = id => S.form.answers[id] || {};
const isDone = id => missingFor(id, ans(id)).length === 0;

// Everything still to be filled in: [{ anchor, label }]
function missingList() {
  const f = S.form;
  const out = [];
  if (!f.reviewer.trim()) out.push({ anchor: "card-about", label: T("姓名", "Your name") });
  if (!f.role) out.push({ anchor: "card-about", label: T("身份", "Your role") });
  if (asksScope() && !scopeComplete(f.scope)) out.push({ anchor: "card-scope", label: T("收录确认", "Scope check") });
  if (!f.recommend) out.push({ anchor: "card-overall", label: T("推荐程度", "Recommendation") });
  if (!f.locked && f.recommend) out.push({ anchor: "card-overall", label: T("确认整体评价", "Confirm the overall rating") });
  if (f.locked) for (const id of RUBRIC_IDS) if (!isDone(id)) out.push({ anchor: `card-${id}`, label: id });
  return out;
}

// ==================== Rendering ====================
function render() {
  document.documentElement.lang = ui.lang === "zh" ? "zh-CN" : "en";
  document.documentElement.setAttribute("data-theme", ui.theme);
  document.getElementById("btn-lang").textContent = ui.lang === "zh" ? "EN" : "CN";
  const back = document.getElementById("link-back");
  back.textContent = T("← 返回", "← Back");
  back.href = homeUrl();
  document.title = `${S.item ? `${T("打分", "Rate")} ${S.item.name}` : T("打分", "Rate a benchmark")} · MedBench Atlas`;

  if (S.needLogin) { main.innerHTML = loginHTML(); return; }
  if (S.error || !S.item) {
    main.innerHTML = `<div class="chart-card"><p>${esc(S.error || T("加载中…", "Loading…"))}</p></div>`;
    return;
  }
  if (!S.auth.user) {
    main.innerHTML = headHTML() + loginHTML();
    return;
  }
  if (S.result) { main.innerHTML = headHTML() + resultHTML(); return; }

  main.innerHTML = `${headHTML()}
    <div class="rate-layout">
      <nav class="rate-nav" id="rate-nav" aria-label="${T("打分进度", "Progress")}"></nav>
      <div class="rate-cards">
        ${aboutHTML()}
        ${asksScope() ? `<section class="rate-card" id="card-scope">${scopeHTML()}</section>` : ""}
        <section class="rate-card" id="card-overall">${overallHTML()}</section>
        ${S.form.locked ? criteriaHTML() : `<p class="rate-locked-note">${T("先填好并确认整体评价，C1–C16 才会打开。", "C1–C16 open once the overall rating is filled in and confirmed.")}</p>`}
      </div>
    </div>`;
  renderNav();
  renderFinish();
}

const loginHTML = () => `
  <div class="auth-gate-box">
    <span>${T("请先用 GitHub 登录再打分。每人对每个 benchmark 保留一份评分，提交后可以修改。你的 GitHub 用户名只有管理员能看到。",
      "Please sign in with GitHub to rate. Each person keeps one rating per benchmark and can change it later. Your GitHub username is visible to admins only.")}</span>
    <button type="button" class="btn btn-github" data-act="login">${T("GitHub 登录", "Sign in with GitHub")}</button>
  </div>`;

const homeUrl = () => S.item && !isPending() ? `./index.html?open=${encodeURIComponent(S.item.bibkey)}` : "./index.html";

function headHTML() {
  const it = S.item;
  const url = paperUrl(it);
  const dir = DIRECTIONS.find(d => d.key === it.category);
  const dom = IMAGING_DOMAINS.find(d => d.key === it.imaging_domain);
  const area = [dir, dom].filter(Boolean).map(d => T(d.zh, d.en)).join(" · ");
  const others = S.others.filter(r => !r.is_mine);
  const repo = safeHttpUrl(it.repo_url);
  return `${S.item.is_mine && asksScope() && !S.mine ? `
    <p class="step-line"><span>${T("第 1 步：论文信息 ✓", "Step 1: Paper ✓")} →</span> <b>${T("第 2 步：按 16 条标准打分", "Step 2: Score the 16 criteria")}</b></p>` : ""}
    <div class="page-banner rate-head">
      <h1 class="section-title">${T("打分：", "Rate: ")}${esc(it.name)}</h1>
      ${it.title && it.title !== it.name ? `<p class="section-subtitle">${esc(it.title)}</p>` : ""}
      <p class="rate-meta">${[esc(it.venue || ""), it.year && !(it.venue || "").includes(String(it.year)) ? it.year : "", esc(area),
        url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(it.doi || (it.arxiv ? `arXiv:${it.arxiv}` : T("论文链接", "Paper")))} ↗</a>` : "",
        repo ? `<a href="${esc(repo)}" target="_blank" rel="noopener">${T("数据或代码", "Data or code")} ↗</a>` : ""].filter(Boolean).join(" · ")}</p>
      ${isPending() && !S.result ? `<div class="verify-banner ok">${T("论文已保存，正在等管理员审核。你现在就可以打分；审核通过后，论文和你的评分会一起公开显示。",
        "The paper is saved and waiting for an admin’s review. You can score it now; the paper and your rating appear on the site once it is approved.")}</div>` : ""}
      ${others.length ? `<p class="rate-others">${T("已经评过这篇的人：", "Already rated by: ")}${others.map(r =>
        `${esc(r.reviewer)} (${esc(optionLabel(ROLE_OPTIONS, r.role, ui.lang))}, ${esc(r.updated_at.slice(0, 10))})`).join(T("；", "; "))}</p>` : ""}
      ${S.hidden ? `<div class="verify-banner warn">${T("管理员隐藏了你的这份评分：它不公开显示，也不计入人工分。你仍然可以修改。", "An admin has hidden this rating: it is not shown publicly or counted. You can still edit it.")}</div>` : ""}
    </div>`;
}

function chip({ type, name, value, checked, label, data, disabled }) {
  return `<label class="rate-chip${checked ? " on" : ""}${disabled ? " off" : ""}">
    <input type="${type}" name="${esc(name)}" value="${esc(value)}" id="${esc(name)}-${esc(value)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""} ${data} />
    <span>${esc(label)}</span></label>`;
}

function aboutHTML() {
  const f = S.form;
  return `
    <section class="rate-card" id="card-about">
      <h2 class="rate-card-title">${T("你的信息", "About you")}</h2>
      <div class="rate-field">
        <label class="rate-q" for="f-reviewer">${T("姓名或称呼", "Your name")}</label>
        <input type="text" class="input-ctrl" id="f-reviewer" data-text="reviewer" maxlength="80" value="${esc(f.reviewer)}" />
        <p class="small-muted">${T("会公开显示在你的评分旁。", "Shown publicly next to your rating.")}</p>
      </div>
      <fieldset class="rate-field"><legend class="rate-q">${T("身份", "Your role")}</legend>
        ${ROLE_OPTIONS.map(o => chip({ type: "radio", name: "role", value: o.value, checked: f.role === o.value, label: T(o.zh, o.en), data: `data-pick="role"` })).join("")}
      </fieldset>
      <div class="rate-field">
        <label class="rate-q" for="f-track">${T("所评测试集（选填）", "Test set assessed (optional)")}</label>
        <input type="text" class="input-ctrl" id="f-track" data-text="track" maxlength="200" value="${esc(f.track)}" />
        <p class="small-muted">${T("论文含多个可单独选用的子测试集时，只评其中一个，并写明是哪一个。", "If the paper has several sub-test sets that can each be used on their own, assess only one and name it here.")}</p>
      </div>
    </section>`;
}

// New papers only: has it a place in this list? Comes before the overall rating, and is not scored.
function scopeHTML() {
  const { scope } = S.form;
  return `
    <h2 class="rate-card-title">${T("收录确认", "Scope check")}</h2>
    <p class="rate-desc">${T("这篇论文还没有经过本项目的筛选。这 4 个问题不计分，供管理员参考。", "This paper has not been through our screening yet. These four questions are not scored; they help the admin decide.")}</p>
    ${SCOPE_QUESTIONS.map(q => `<fieldset class="rate-field${S.showMissing && !scope[q.key] ? " missing" : ""}"><legend class="rate-q">${esc(T(q.zh, q.en))}</legend>
      ${SCOPE_OPTIONS.map(o => chip({ type: "radio", name: `scope-${q.key}`, value: o.value, checked: scope[q.key] === o.value, label: T(o.zh, o.en), data: `data-scope="${q.key}"` })).join("")}
      ${q.hintZh ? `<p class="small-muted">${esc(T(q.hintZh, q.hintEn))}</p>` : ""}</fieldset>`).join("")}
    ${Object.values(scope).includes("no") ? `<div class="verify-banner warn">${isPending() ? T("选了“否”的论文可能不符合收录范围。你可以先不打分，等管理员审核后再决定；也可以继续。",
      "A paper with a “No” may be outside the scope of this list. You can wait for the admin’s decision before scoring, or carry on.")
      : T("有一项选了“否”，这篇论文可能不在收录范围内。你可以继续打分，管理员会看到这个回答。",
      "A paper with a “No” may be outside the scope of this list. You can carry on; the admin will see this answer.")}</div>` : ""}`;
}

function overallHTML() {
  const f = S.form;
  return `
    <h2 class="rate-card-title">${T("整体评价", "Overall rating")}</h2>
    <p class="rate-desc">${T("通篇读完论文之后、打分之前填写。凭整体印象作答，不参考任何评分标准；确认后不能再改。",
      "Fill this in after reading the full paper and before scoring. Answer from your overall impression, without consulting any scoring criteria. It cannot be changed once confirmed.")}</p>
    <fieldset class="rate-field"><legend class="rate-q">${T("如果同方向的同事要挑一个 benchmark 来评测模型，你会推荐这一个吗？", "If a colleague in the same field were choosing a benchmark to evaluate a model, would you recommend this one?")}</legend>
      ${RECOMMEND_OPTIONS.map(o => chip({ type: "radio", name: "recommend", value: o.value, checked: f.recommend === o.value, disabled: f.locked, label: `${o.value} ${T(o.zh, o.en)}`, data: `data-pick="recommend"` })).join("")}
    </fieldset>
    <div class="rate-field">
      <label class="rate-q" for="f-concern">${T("最大的顾虑（一句话，选填）", "Main concern (one sentence, optional)")}</label>
      <input type="text" class="input-ctrl" id="f-concern" data-text="concern" maxlength="500" value="${esc(f.concern)}" ${f.locked ? "readonly" : ""} />
      <p class="small-muted">${T("会公开显示。", "Shown publicly.")}</p>
    </div>
    ${f.locked
      ? `<p class="rate-ok">✓ ${T("已确认", "Confirmed")}</p>`
      : `<button type="button" class="btn btn-primary" data-act="lock">${T("确认，开始打分", "Confirm and start scoring")}</button>`}`;
}

function criteriaHTML() {
  return RUBRIC_GROUPS.map(g => `
    <h2 class="rate-group">${T(g.zh, g.en)} <span>${T(g.qZh, g.qEn)}</span></h2>
    ${g.ids.map(id => `<section class="rate-card" id="card-${id}">${criterionHTML(id)}</section>`).join("")}
  `).join("") + `<section class="rate-card" id="card-finish"></section>`;
}

function recordHTML(id, f) {
  const a = ans(id);
  const q = T(f.zh, f.en);
  const miss = S.showMissing && missingFor(id, a).includes(f.key);
  if (f.type === "int") {
    return `<div class="rate-field${miss ? " missing" : ""}"><label class="rate-q" for="${id}-${f.key}">${esc(q)}</label>
      <input type="number" inputmode="numeric" class="input-ctrl rate-num" id="${id}-${f.key}" min="${f.min}" step="1" value="${a[f.key] ?? ""}" data-int="${id}.${f.key}" /></div>`;
  }
  const many = f.type === "many";
  return `<fieldset class="rate-field${miss ? " missing" : ""}"><legend class="rate-q">${esc(q)}${many ? ` <span class="small-muted">${T("可多选", "Tick all that apply")}</span>` : ""}</legend>
    ${f.options.map(o => chip({
      type: many ? "checkbox" : "radio", name: `${id}-${f.key}`, value: o.value, label: T(o.zh, o.en),
      checked: many ? (a[f.key] || []).includes(o.value) : a[f.key] === o.value,
      data: `data-rec="${id}.${f.key}"`,
    })).join("")}</fieldset>`;
}

function caseLabelFor(id) {
  const lead = (RECORDS[id] || []).find(f => f.case);
  return lead ? lead.case[ans(id)[lead.key]] || "" : S.form.cases[id] || "";
}

function criterionHTML(id) {
  const c = RUBRIC_CRITERIA.find(x => x.id === id);
  const a = ans(id);
  const caseLabel = caseLabelFor(id);
  const filter = CASE_FILTERS[id];
  const recs = visibleRecords(id, a, S.form.answers);
  const miss = S.showMissing ? missingFor(id, a) : [];

  const tile = score => {
    const rules = rulesFor(id, score, caseLabel);
    const li = rules.map((it, i) => {
      const tag = !caseLabel && it.tz && it.tz !== rules[i - 1]?.tz ? `<span class="rubric-type">${esc(T(it.tz, it.te))}</span>` : "";
      return `<li>${tag}${esc(T(it.zh, it.en))}</li>`;
    }).join("");
    return `<label class="score-tile lv-${score}${a.score === score ? " on" : ""}">
      <input type="radio" name="${id}-score" id="${id}-score-${score}" value="${score}" ${a.score === score ? "checked" : ""} data-score="${id}" />
      <span class="score-tile-num">${score}</span><ul class="${rules.length === 1 ? "single" : ""}">${li}</ul></label>`;
  };

  return `
    <h3 class="rate-card-title"><span class="rubric-id">${id}</span> ${esc(T(c.zh, c.en))}</h3>
    <p class="rate-desc">${esc(T(c.descZh, c.descEn))}</p>
    ${c.notes ? `<details class="rate-notes" data-notes="${id}" ${S.openNotes.has(id) ? "open" : ""}><summary>${T("定义和判分规则", "Definitions and rules")}</summary>
      <ul>${c.notes.map(n => `<li>${esc(T(n.zh, n.en))}</li>`).join("")}</ul></details>` : ""}
    ${recs.filter(f => f.lead).map(f => recordHTML(id, f)).join("")}
    ${filter ? `<fieldset class="rate-field rate-filter"><legend class="rate-q">${T(filter.zh, filter.en)}</legend>
      ${[{ tz: "", te: "" }, ...casesOf(id)].map(k => chip({ type: "radio", name: `${id}-case`, value: k.tz || "all", checked: caseLabel === k.tz,
        label: k.tz ? T(k.tz, k.te) : T("全部", "All"), data: `data-case="${id}" data-label="${esc(k.tz)}"` })).join("")}</fieldset>` : ""}
    <div class="score-tiles${miss.includes("score") ? " missing" : ""}" role="radiogroup" aria-label="${id} ${T("分数", "score")}">${[0, 1, 2].map(tile).join("")}</div>
    ${needsStatus(id, a) || recs.some(f => !f.lead) ? `<div class="rate-followups">
      ${needsStatus(id, a) ? `<fieldset class="rate-field${miss.includes("status") ? " missing" : ""}">
        <legend class="rate-q">${T("为什么没有得更高的分？", "Why not a higher score?")}</legend>
        ${STATUS_OPTIONS.map(o => chip({ type: "radio", name: `${id}-status`, value: o.value, checked: a.status === o.value, label: T(o.zh, o.en), data: `data-status="${id}"` })).join("")}
        <p class="small-muted">${T("有多个原因时，只要其中一项是论文没写，就选“论文没写”。", "If there are several reasons and any of them is something the paper does not say, choose “does not say”.")}</p></fieldset>` : ""}
      ${recs.filter(f => !f.lead).map(f => recordHTML(id, f)).join("")}
    </div>` : ""}
    <div id="mis-${id}">${mismatchHTML(id)}</div>`;
}

function refreshMismatch(id) {
  const el = document.getElementById(`mis-${id}`);
  if (el) el.innerHTML = mismatchHTML(id);
}

function mismatchHTML(id) {
  const mis = mismatchFor(id, S.form.answers);
  return mis ? `<div class="verify-banner warn rate-mismatch"><span>${T(mis.zh, mis.en)}</span>
      ${mis.expected !== null ? `<button type="button" class="btn btn-xs btn-secondary" data-fix="${id}" data-to="${mis.expected}">${T(`改为 ${mis.expected} 分`, `Change to ${mis.expected}`)}</button>` : ""}</div>` : "";
}

function renderNav() {
  const nav = document.getElementById("rate-nav");
  if (!nav) return;
  const scrolled = nav.querySelector(".rate-nav-list")?.scrollLeft || 0; // on phones the list scrolls sideways
  const f = S.form;
  const done = f.locked ? RUBRIC_IDS.filter(isDone).length : 0;
  const link = (anchor, label, state, right = "") => `<button type="button" class="rate-nav-item ${state}" data-go="${anchor}"><span>${label}</span><span class="rate-nav-mark">${right}</span></button>`;
  const aboutOk = f.reviewer.trim() && f.role;
  nav.innerHTML = `
    <div class="rate-progress"><strong>${done} / 16</strong><div class="micro-bar"><div class="micro-bar-fill fill-teal" style="width:${done / 16 * 100}%"></div></div></div>
    <div class="rate-nav-list">
      ${link("card-about", T("你的信息", "About you"), aboutOk ? "done" : "", aboutOk ? "✓" : "")}
      ${asksScope() ? link("card-scope", T("收录确认", "Scope check"), scopeComplete(f.scope) ? "done" : "", scopeComplete(f.scope) ? "✓" : "") : ""}
      ${link("card-overall", T("整体评价", "Overall rating"), f.locked ? "done" : "", f.locked ? "✓" : "")}
      ${f.locked ? RUBRIC_GROUPS.map(g => `<div class="rate-nav-group">${T(g.zh, g.en)}</div>` + g.ids.map(id => {
        const c = RUBRIC_CRITERIA.find(x => x.id === id);
        const a = ans(id);
        const warn = mismatchFor(id, f.answers);
        const mark = !hasScore(a) ? "" : warn ? "!" : isDone(id) ? "✓" : "…";
        return link(`card-${id}`, `<b>${id}</b> <span class="rate-nav-name">${esc(T(c.zh, c.en))}</span>`, warn ? "warn" : isDone(id) ? "done" : hasScore(a) ? "part" : "",
          `${hasScore(a) ? `<span class="score-pill sp-${a.score}">${a.score}</span>` : ""}<span aria-hidden="true">${mark}</span>`);
      }).join("")).join("") + link("card-finish", T("备注与提交", "Notes and submit"), "") : ""}
    </div>`;
  nav.querySelector(".rate-nav-list").scrollLeft = scrolled;
}

function renderFinish() {
  const el = document.getElementById("card-finish");
  if (!el) return;
  const focusNote = document.activeElement?.id === "f-note";
  if (!focusNote) {
    el.innerHTML = `
      <h2 class="rate-card-title">${T("备注与提交", "Notes and submit")}</h2>
      <div class="rate-field"><label class="rate-q" for="f-note">${T("备注（选填）", "Notes (optional)")}</label>
        <textarea class="input-ctrl" id="f-note" rows="3" maxlength="2000" data-text="note">${esc(S.form.note)}</textarea>
        <p class="small-muted">${T("只有你和管理员能看到。分数和记录不一致、但你确认无误的，请在这里说明。", "Visible only to you and the admins. If a score and its records disagree but you are sure, explain it here.")}</p></div>
      <div id="finish-status"></div>
      <div class="rate-submit">
        <button type="button" class="btn btn-primary" data-act="submit" id="btn-submit">${S.mine ? T("更新我的评分", "Update my rating") : T("提交评分", "Submit rating")}</button>
        <button type="button" class="btn-link" data-act="reset">${S.mine ? T("放弃修改", "Discard my changes") : T("清空重填", "Clear the form")}</button>
        <span class="small-muted">${T("草稿自动保存在这个浏览器里。", "Your draft is saved in this browser.")}</span>
      </div>`;
  }
  const missing = missingList();
  const mis = mismatches(S.form.answers);
  const go = (anchor, label) => `<button type="button" class="preset-btn" data-go="${anchor}">${esc(label)}</button>`;
  document.getElementById("finish-status").innerHTML = `
    ${missing.length ? `<div class="rate-todo"><span>${T(`还有 ${missing.length} 处没填完：`, `Still to fill in (${missing.length}):`)}</span> ${missing.map(m => go(m.anchor, m.label)).join(" ")}</div>`
      : `<p class="rate-ok">✓ ${T("全部填完，可以提交。", "Everything is filled in.")}</p>`}
    ${mis.length ? `<div class="rate-todo warn"><span>${T("分数与记录不一致，请核对：", "Scores that disagree with their records:")}</span> ${mis.map(id => go(`card-${id}`, id)).join(" ")}</div>` : ""}`;
}

function resultHTML() {
  const r = S.result;
  return `<section class="rate-card rate-result">
    <h2 class="rate-card-title">${T("评分已保存，谢谢！", "Rating saved. Thank you!")}</h2>
    <p class="rate-total">${Number(r.overall).toFixed(1)} <span>/ 100</span></p>
    <div class="rate-group-bars">${RUBRIC_GROUPS.map(g => `<div><span>${T(g.zh, g.en)}</span>
      <div class="micro-bar"><div class="micro-bar-fill fill-indigo" style="width:${Number(r[g.code])}%"></div></div><b>${Number(r[g.code]).toFixed(0)}%</b></div>`).join("")}</div>
    <p class="small-muted">${T("总分是三组得分的平均，与 LLM 审计的算法相同。", "The total is the mean of the three group scores, computed the same way as the LLM audit.")}</p>
    ${isPending() ? `<p class="small-muted">${T("论文通过审核后，这份评分才会公开显示。", "Your rating appears on the site once the paper is approved.")}</p>` : ""}
    <div class="rate-submit">${isPending() ? "" : `<a class="btn btn-primary" href="${esc(homeUrl())}">${T("查看这个 benchmark", "View this benchmark")}</a>`}
      ${S.item.is_mine ? `<a class="btn ${isPending() ? "btn-primary" : "btn-secondary"}" href="./index.html?submit=1">${T("再添加一篇论文", "Add another paper")}</a>` : ""}
      <a class="btn btn-secondary" href="./index.html?view=mine">${T("我的贡献", "My contributions")}</a>
      <button type="button" class="btn-link" data-act="edit">${T("继续修改", "Edit again")}</button></div>
  </section>`;
}

// Re-draw one card without moving the page or losing keyboard focus
function refreshCard(id) {
  const el = document.getElementById(`card-${id}`);
  if (el) {
    const focusId = el.contains(document.activeElement) ? document.activeElement.id : "";
    el.innerHTML = id === "scope" ? scopeHTML() : criterionHTML(id);
    if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  }
}

function setAnswer(id, next) {
  // The reason for a lost point belongs to one score: ask again when the score or an implied reason changes
  if (next.score !== ans(id).score || (impliedStatus(id, ans(id)) && !impliedStatus(id, next))) delete next.status;
  S.form.answers[id] = clean(id, next, S.form.answers);
  if (id === "C4" && S.form.answers.C14) {   // no patient data: C14 does not ask for the number of patients
    S.form.answers.C14 = clean("C14", ans("C14"), S.form.answers);
    refreshCard("C14");
  }
  saveDraft();
  refreshCard(id);
  for (const other of RUBRIC_IDS) if (other !== id) refreshMismatch(other);  // some checks span two criteria
  renderNav();
  renderFinish();
}

function goTo(anchor) {
  const el = document.getElementById(anchor);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  const list = document.querySelector(".rate-nav-list");
  const item = list?.querySelector(`[data-go="${anchor}"]`);
  if (item) list.scrollLeft = item.offsetLeft - list.offsetLeft - 60;
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1200);
}

// ==================== Events ====================
main.addEventListener("change", e => {
  const el = e.target;
  const d = el.dataset;
  if (d.score) return setAnswer(d.score, { ...ans(d.score), score: Number(el.value) });
  if (d.status) return setAnswer(d.status, { ...ans(d.status), status: el.value });
  if (d.scope) {
    S.form.scope = { ...S.form.scope, [d.scope]: el.value };
    saveDraft(); refreshCard("scope"); renderNav(); renderFinish();
    return;
  }
  if (d.case) { S.form.cases[d.case] = d.label; saveDraft(); return refreshCard(d.case); }
  if (d.rec) {
    const [id, key] = d.rec.split(".");
    const f = RECORDS[id].find(x => x.key === key);
    const value = f.type === "many" ? toggleTick(ans(id)[key], el.value, f.none) : el.value;
    return setAnswer(id, { ...ans(id), [key]: value });
  }
  if (d.pick) {
    if (d.pick === "recommend" && S.form.locked) return;
    S.form[d.pick] = d.pick === "recommend" ? Number(el.value) : el.value;
    el.closest("fieldset").querySelectorAll(".rate-chip").forEach(c => c.classList.toggle("on", c.contains(el)));
    saveDraft(); renderNav(); renderFinish();
  }
});

main.addEventListener("input", e => {
  const d = e.target.dataset;
  if (d.text) {
    S.form[d.text] = e.target.value;
  } else if (d.int) {
    const [id, key] = d.int.split(".");
    const n = e.target.value === "" ? undefined : Number(e.target.value);
    const next = { ...ans(id), [key]: n };
    if (!Number.isInteger(n) || n < 1) delete next[key];
    S.form.answers[id] = next;
    refreshMismatch(id);
  } else return;
  saveDraft(); renderNav(); renderFinish();
});

main.addEventListener("toggle", e => {
  const id = e.target.dataset?.notes;
  if (id) S.openNotes[e.target.open ? "add" : "delete"](id);
}, true);

main.addEventListener("click", async e => {
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (d.go) return goTo(d.go);
  if (d.fix) return setAnswer(d.fix, { ...ans(d.fix), score: Number(d.to) });
  if (d.act === "login") {
    sessionStorage.setItem(RETURN_KEY, S.bib);
    try { await signInWithGitHub(); } catch (err) { showToast(err.message || "Login failed"); }
  }
  if (d.act === "lock") {
    if (!S.form.recommend) return showToast(T("请先选推荐程度。", "Choose a recommendation first."));
    S.form.locked = true;
    saveDraft(); render(); goTo("card-C1");
  }
  if (d.act === "reset") {
    if (!confirm(S.mine ? T("放弃这次修改，恢复到已提交的评分？", "Discard your changes and go back to the submitted rating?") : T("清空这份表单？已填的内容会丢失。", "Clear the form? What you have filled in will be lost."))) return;
    localStorage.removeItem(draftKey());
    S.form = S.mine ? formFromRating(S.mine) : emptyForm();
    S.showMissing = false;
    render(); window.scrollTo(0, 0);
  }
  if (d.act === "edit") { S.result = null; render(); window.scrollTo(0, 0); }
  if (d.act === "submit") submit();
});

async function submit() {
  if (S.saving) return;
  const missing = missingList();
  if (missing.length) {
    S.showMissing = true;
    ["scope", ...RUBRIC_IDS].forEach(refreshCard);
    showToast(T(`还有 ${missing.length} 处没填完，已跳到第一处。`, `${missing.length} left to fill in. Showing the first one.`));
    return goTo(missing[0].anchor);
  }
  S.saving = true;
  const btn = document.getElementById("btn-submit");
  btn.textContent = T("正在保存…", "Saving…");
  try {
    const f = S.form;
    const answers = Object.fromEntries(RUBRIC_IDS.map(id => [id, clean(id, ans(id), S.form.answers)]));
    if (scopeComplete(f.scope)) answers.scope = f.scope;
    const key = draftKey();
    S.result = await saveRating({
      bibkey: S.item.bibkey, form_version: RUBRIC_SCHEMA, reviewer: f.reviewer.trim(), role: f.role, track: f.track.trim(),
      recommend: f.recommend, concern: f.concern.trim(), note: f.note.trim(), answers,
    });
    writeJson(localStorage, NAME_KEY, { uid: S.auth.user.id, reviewer: f.reviewer.trim(), role: f.role });
    localStorage.removeItem(key);
    S.mine = { ...f, answers };
    S.showMissing = false;
    render(); window.scrollTo(0, 0);
  } catch (err) {
    showToast(T("没有保存成功：", "Couldn't save: ") + (err.message || err) + T("。草稿还在，可以再试。", ". Your draft is kept; try again."));
    btn.textContent = S.mine ? T("更新我的评分", "Update my rating") : T("提交评分", "Submit rating");
  } finally {
    S.saving = false;
  }
}

document.getElementById("btn-lang").addEventListener("click", () => { ui.lang = ui.lang === "zh" ? "en" : "zh"; writeJson(sessionStorage, UI_KEY, ui); render(); });
document.getElementById("btn-theme").addEventListener("click", () => { ui.theme = ui.theme === "light" ? "dark" : "light"; writeJson(sessionStorage, UI_KEY, ui); render(); });

// ==================== Start ====================
async function boot() {
  render();
  if (!isSupabaseConfigured()) {
    S.error = T("打分需要先配置 Supabase（见 js/config.js）。", "Rating needs Supabase to be configured (see js/config.js).");
    return render();
  }
  const bib = new URLSearchParams(location.search).get("bib") || sessionStorage.getItem(RETURN_KEY) || "";
  const [catalog, auth, ratings] = await Promise.all([
    fetch("./data/catalog.json").then(r => r.json()), loadAuthProfile(), fetchRatings(),
  ]);
  S.item = catalog.items.find(x => x.bibkey === bib)
    || (await fetchSubmissions()).find(x => x.bibkey === bib) || null;   // others' pending papers are not returned
  S.bib = bib;
  if (!S.item && !auth.user && bib.startsWith("community_")) {   // may be the visitor's own pending paper
    S.needLogin = true;
    return render();
  }
  if (!S.item || S.item.status === "rejected") {
    S.error = S.item ? T("这篇论文没有通过审核，不能打分。", "This paper was not accepted, so it cannot be scored.") : T("没有找到这篇论文，请从排行榜重新进入。", "Benchmark not found. Please open it again from the leaderboard.");
    return render();
  }
  sessionStorage.removeItem(RETURN_KEY);
  history.replaceState({}, "", `${location.pathname}?bib=${encodeURIComponent(bib)}`);
  S.auth = auth;
  S.others = ratings[bib] || [];
  if (auth.user) {
    S.mine = await fetchMyRating(bib);
    S.hidden = Boolean(S.mine?.hidden);
    const draft = readJson(localStorage, draftKey());
    S.form = draft.form_version === RUBRIC_SCHEMA ? { ...emptyForm(), ...draft } : S.mine ? formFromRating(S.mine) : emptyForm();
  }
  render();
}

boot().catch(err => {
  console.error("Rating page failed:", err);
  S.error = T("页面加载失败：", "The page could not be loaded: ") + (err.message || err);
  render();
});
