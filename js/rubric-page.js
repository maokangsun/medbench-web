// The “Audit Rubric” page: 16 short questions first, the full rule of each one on click.
// The rules come word for word from js/rubric.js. The short questions, the three steps and
// “More scoring rules” are written for readers of the site and are not part of the scoring form.

import { RUBRIC_GROUPS, RUBRIC_CRITERIA, RUBRIC_DATE } from "./rubric.js";
import { esc } from "./util.js";

const QUESTIONS = {
  C1: ["能拿到测试数据，或至少能提交评测吗？", "Can you get the test data, or at least be scored on it?"],
  C2: ["能得到可与论文比较的分数吗？", "Can you get a score comparable with the paper’s?"],
  C3: ["能按论文的方式算出同样的指标吗？", "Can you compute the metrics the way the paper did?"],
  C4: ["写明使用条件、伦理和隐私保护了吗？", "Are the terms of use, ethics and privacy stated?"],
  C5: ["过几年，数据还在、还有人维护吗？", "Will the data still be there, and maintained, in a few years?"],
  C6: ["标准答案从哪里来，来源可靠吗？", "Where do the answers come from, and is that source reliable?"],
  C7: ["答案里的误差有没有控制或评估过？", "Were errors in the answers controlled or measured?"],
  C8: ["有医学专业人员参与构建吗？", "Did medical professionals help build it?"],
  C9: ["给模型输出打分的方法可靠吗？", "Is the way model outputs are scored reliable?"],
  C10: ["模型会不会已经见过测试数据？", "Could the models have seen the test data before?"],
  C11: ["有证据表明分数能反映临床用途吗？", "Is there evidence that the scores reflect clinical use?"],
  C12: ["主要结果有多确定？", "How certain are the main results?"],
  C13: ["复现主要结果所需的设置写清了吗？", "Are the settings needed to reproduce the results given?"],
  C14: ["测试集里有什么，是怎么选出来的？", "What is in the test set, and how was it chosen?"],
  C15: ["模型在哪些情况下会变差或出错？", "Where do models do worse or fail?"],
  C16: ["这些分数有什么可以对照？", "What can the scores be compared with?"],
};

const open = new Set();   // criteria the reader has opened; kept when the language changes
let moreOpen = false;

export function renderRubricPage(host, lang) {
  if (host.dataset.lang === lang) return;   // the content depends on the language only
  host.dataset.lang = lang;
  const zh = lang === "zh";
  const T = (z, e) => (zh ? z : e);
  const X = (z, e) => esc(T(z, e));
  const byId = new Map(RUBRIC_CRITERIA.map(c => [c.id, c]));

  const chip = n => `<span class="score-pill sp-${n}">${n}</span>`;
  const anyOf = `<span class="rb-any">${T("满足任一条即可", "Any one of these")}</span>`;

  const level = (n, items) => `
    <div class="rb-level">
      ${chip(n)}
      <div>${items.length > 1
        ? `${anyOf}<ul class="rubric-list">${items.map(i => `<li>${X(i.zh, i.en)}</li>`).join("")}</ul>`
        : X(items[0].zh, items[0].en)}</div>
    </div>`;

  // One row of three levels, or one row per case when the rule depends on the kind of data or task
  const levels = c => {
    const cases = [];
    for (const i of [...c.s2, ...c.s1, ...c.s0]) if (!cases.some(k => k.tz === i.tz)) cases.push({ tz: i.tz, te: i.te });
    return cases.map(k => {
      const rows = [2, 1, 0].map(n => [n, c[`s${n}`].filter(i => i.tz === k.tz)]).filter(([, list]) => list.length);
      return `
        <div class="rb-case">
          ${k.tz ? `<div class="rb-case-name">${X(k.tz, k.te)}</div>` : ""}
          <div class="rb-levels n${rows.length}">${rows.map(([n, list]) => level(n, list)).join("")}</div>
        </div>`;
    }).join("");
  };

  const item = id => {
    const c = byId.get(id);
    return `
      <details class="rb-item" data-id="${id}"${open.has(id) ? " open" : ""}>
        <summary>
          <span class="rubric-id">${id}</span>
          <span class="rb-name">${X(c.zh, c.en)}</span>
          <span class="rb-q">${X(...QUESTIONS[id])}</span>
        </summary>
        <div class="rb-body">
          <p class="rb-desc">${X(c.descZh, c.descEn)}</p>
          ${levels(c)}
          ${c.notes ? `
            <div class="rb-notes">
              <h5>${T("判定细则", "Detailed rules")}</h5>
              <ul class="rubric-list">${c.notes.map(n => `<li>${X(n.zh, n.en)}</li>`).join("")}</ul>
            </div>` : ""}
        </div>
      </details>`;
  };

  host.innerHTML = `
    <div class="rb-steps">
      <div class="rb-step">
        <h3>${T("只看论文", "Read the paper, nothing else")}</h3>
        <ul class="rb-key">
          <li><span class="rb-mark yes" aria-hidden="true">✓</span> ${T("正文、表图、附录和补充材料", "Text, tables, figures, appendix and supplement")}</li>
          <li><span class="rb-mark" aria-hidden="true">✕</span> ${T("不打开代码库，不下载数据", "No repository opened, no data downloaded")}</li>
          <li><span class="rb-mark" aria-hidden="true">✕</span> ${T("不运行 benchmark", "No benchmark run")}</li>
        </ul>
      </div>
      <div class="rb-step">
        <h3>${T("每个问题打 0、1 或 2 分", "Score each question 0, 1 or 2")}</h3>
        <ul class="rb-key">
          <li>${chip(2)} ${T("做到了", "Fully met")}</li>
          <li>${chip(1)} ${T("做到一部分", "Partly met")}</li>
          <li>${chip(0)} ${T("没做到，或论文没写", "Not met, or not reported")}</li>
        </ul>
        <p>${T("说得含糊时，取较低的分数。", "When the evidence is vague, the lower score applies.")}</p>
      </div>
      <div class="rb-step">
        <h3>${T("三组各占三分之一", "Three groups, one third each")}</h3>
        <div class="rb-thirds">${RUBRIC_GROUPS.map(g => `<div><b>${X(g.zh, g.en)}</b><span>${g.ids.length} ${T("个问题", "questions")}</span></div>`).join("")}</div>
        <p>${T("总分是三组得分的平均，为 0–100%。", "The total is the mean of the three group scores, 0–100%.")}</p>
      </div>
    </div>

    <div class="rb-bar">
      <p>${T("点开任意一条，看怎样得 2、1、0 分。", "Open a question to see what earns 2, 1 or 0.")}</p>
      <button type="button" class="btn btn-xs btn-secondary" id="rb-toggle-all"></button>
    </div>

    ${RUBRIC_GROUPS.map(g => `
      <section class="rb-group">
        <div class="rb-group-head">
          <h3>${X(g.zh, g.en)}</h3>
          <p>${X(g.qZh, g.qEn)}</p>
        </div>
        <div class="rb-list">${g.ids.map(item).join("")}</div>
      </section>`).join("")}

    <details class="rb-more"${moreOpen ? " open" : ""}>
      <summary>${T("更多打分规则", "More scoring rules")}</summary>
      <div class="rb-more-body">
        <div>
          <h5>${T("总的规则", "General")}</h5>
          <ul class="rubric-list">
            <li>${T("16 条标准对所有论文都适用，没有“不适用”。", "All 16 criteria apply to every paper; there is no N/A.")}</li>
            <li>${T("数据来源、参考标准、划分和构成只看测试集。", "Data source, reference standard, split and composition are judged on the test set.")}</li>
            <li>${T("同一项证据原则上只计一处。两条标准问的是不同问题时都计分：医学专业人员标注计入 C6 和 C8，标注者之间的一致性计入 C7 和 C16。", "The same evidence is in principle counted once. It counts twice where two criteria ask different questions: annotation by medical professionals counts under C6 and C8, and inter-annotator agreement under C7 and C16.")}</li>
            <li>${T("组得分 = 该组得分之和 ÷ 该组满分（可用 10 分、可信 12 分、可解释 10 分）。", "Group score = the group’s points ÷ its maximum (Usability 10, Trustworthiness 12, Interpretability 10).")}</li>
            <li>${T("排名和比较在同一主方向内进行。", "Rankings and comparisons are made within the same main direction.")}</li>
            <li>${T("LLM 审计另附逐字的原文摘录。", "LLM audits also attach verbatim quotes.")}</li>
          </ul>
        </div>
        <div>
          <h5>${T("证据状态", "Evidence status")}</h5>
          <ul class="rubric-list">
            <li>${T("只在低于 2 分时判断一件事：得到更高一档所需的信息，论文写了没有。它不影响分数，只说明为什么丢分。", "For scores below 2 only: did the paper report what the next level needs? It does not change the score; it shows why points were lost.")}</li>
            <li>${T("<strong>写了</strong>：论文写到了，只是做法按规则只够这一档（含明确说没有做的）。", "<strong>Reported</strong>: the paper describes it, but it only qualifies for this level (including an explicit “no”).")}</li>
            <li>${T("<strong>没写</strong>：正文、表图和附录中都找不到，或说得含糊、无法确认。缺的不止一项时，有一项没写就算没写。", "<strong>Not reported</strong>: not found in the text, tables, figures or appendix, or too vague to confirm. If several things are missing, one unreported item is enough.")}</li>
            <li>${T("C11、C12、C15、C16 不记证据状态。", "C11, C12, C15 and C16 carry no evidence status.")}</li>
          </ul>
        </div>
        <div>
          <h5>${T("提示标记（由程序得出，不进总分）", "Flags (set by program, not in the total)")}</h5>
          <ul class="rubric-list">
            <li>${T("C1 = 0 标为“不可获取”，C2 = 0 标为“无法评测”，不进入推荐短名单。", "C1 = 0 is flagged “not obtainable” and C2 = 0 “not evaluable”; neither enters a shortlist.")}</li>
            <li>${T("快照日不可用：数据链接失效，或评测平台已停止提交且测试数据不发布。", "Unavailable on the snapshot date: dead data links, or a closed evaluation platform with unreleased test data.")}</li>
            <li>${T("饱和提示：剩余空间 =（满分 − 最好成绩）÷（满分 − 平凡基线）低于 0.1（阈值初定）时，标为“发表时已接近满分”。所需数值另行提取，不属于打分内容。", "Saturation: when headroom = (max − best) ÷ (max − trivial baseline) is below 0.1 (provisional), flagged “near ceiling at publication”. The numbers are extracted separately, not as part of scoring.")}</li>
          </ul>
        </div>
      </div>
    </details>

    <p class="rb-source">${T(
      `来源：医学 AI Benchmark 打分审计表（试用版，${RUBRIC_DATE}），规则将在人工试标后冻结。描述项审计只用于区分使用场景、不打分，未在本页列出。`,
      `Source: Medical Benchmark Audit: Scoring Form (pilot version, ${RUBRIC_DATE}); the rules will be frozen after human pilot annotation. The descriptive items are used only to tell use cases apart, are not scored, and are not listed here.`)}</p>`;

  const items = [...host.querySelectorAll(".rb-item")];
  const allBtn = host.querySelector("#rb-toggle-all");
  const syncBtn = () => { allBtn.textContent = open.size === items.length ? T("全部收起", "Collapse all") : T("全部展开", "Expand all"); };
  items.forEach(d => d.addEventListener("toggle", () => {
    d.open ? open.add(d.dataset.id) : open.delete(d.dataset.id);
    syncBtn();
  }));
  allBtn.addEventListener("click", () => {
    const to = open.size !== items.length;
    items.forEach(d => { d.open = to; });
  });
  const more = host.querySelector(".rb-more");
  more.addEventListener("toggle", () => { moreOpen = more.open; });
  syncBtn();
}
