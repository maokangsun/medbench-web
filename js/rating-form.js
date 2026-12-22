// The human scoring form: what is asked, when a follow-up question appears, and the checks.
// Same fields and checks as the fill-in workbook (audit/scoring_form/打分审计表_填写版_v0.1.xlsx,
// Scoring_Form_fill-in_v1_EN.xlsx). The scoring rules themselves are in rubric.js.
// No DOM in this file, so it can be tested on its own.

import { RUBRIC_CRITERIA, RUBRIC_GROUPS } from "./rubric.js";

const O = (value, zh, en) => ({ value, zh, en });
const YES_NO = [O("yes", "是", "Yes"), O("no", "否", "No")];
const HAS = [O("yes", "有", "Yes"), O("no", "无", "No")];

// Criteria where the rater records an evidence status when the score is below 2.
// C4, C5, C13 and C14 get theirs from the recorded items (see evidenceStatus); C11, C12, C15, C16 have none.
export const STATUS_CRITERIA = ["C1", "C2", "C3", "C6", "C7", "C8", "C9", "C10"];

export const STATUS_OPTIONS = [
  O("reported", "论文写清楚了做法，但这种做法只能得这个分", "The paper states what was done, but that only earns this score"),
  O("not_reported", "论文没写，或写得含糊、无法确认", "The paper does not say, or is too vague to tell"),
];

export const RECOMMEND_OPTIONS = [
  O(1, "不推荐", "Would not recommend"),
  O(2, "不太推荐", "Probably not"),
  O(3, "说不好", "Unsure"),
  O(4, "推荐", "Would recommend"),
  O(5, "强烈推荐", "Strongly recommend"),
];

export const ROLE_OPTIONS = [
  O("Clinician", "临床医生", "Clinician"),
  O("Medical AI Researcher", "医学 AI 研究者", "Medical AI researcher"),
  O("AI Engineer", "算法工程师", "AI engineer"),
  O("Student / Learner", "学生", "Student"),
];

/* Asked only for a paper a rater has just added: it has not been through this project's screening,
   so these cover the inclusion criteria (search_filter/SCOPE_v3.md). Not scored; the admin sees the
   answers when reviewing the paper. Stored as answers.scope. */
export const SCOPE_OPTIONS = [O("yes", "是", "Yes"), O("no", "否", "No"), O("unsure", "不确定", "Unsure")];
export const SCOPE_QUESTIONS = [
  { key: "medical", zh: "测试题本身是人类医学问题吗？", en: "Are the test items themselves human medical questions?",
    hintZh: "例如诊断、治疗、用药、预后、医患沟通、医学证据、公共卫生、健康指标测量。药物研发、动植物、脑机接口不算。",
    hintEn: "For example diagnosis, treatment, medication, prognosis, patient communication, medical evidence, public health or measuring a health indicator. Drug discovery, animals or plants, and brain–computer interfaces do not count." },
  { key: "proposed", zh: "这个 benchmark 是这篇论文自己提出的吗？", en: "Does this paper itself propose the benchmark?",
    hintZh: "数据集、测试集、挑战赛都算。只在别人的 benchmark 上比较模型的不算。",
    hintEn: "A dataset, test set or challenge also counts. Only comparing models on someone else’s benchmark does not." },
  { key: "defined", zh: "论文写明了任务、哪些数据用于测试、参考答案和评分方法吗？", en: "Does the paper state the task, which data are used for testing, the reference answers and how methods are scored?",
    hintZh: "四样都写了才选“是”。", hintEn: "Choose “Yes” only if all four are stated." },
  { key: "result", zh: "论文报告了至少一个模型或方法在它上面的结果吗？", en: "Does the paper report a result on it for at least one model or method?" },
];
export const scopeComplete = scope => SCOPE_QUESTIONS.every(q => scope?.[q.key]);

/* Follow-up questions per criterion.
   type: "one" (single choice) | "many" (tick all that apply) | "int" (whole number)
   when(a): shown only if true. optional: may stay empty. none: the option that excludes the others.
   lead: asked before the score, because it decides which scoring rules apply.
   case: option value -> case label (tz in rubric.js) whose rules are shown. */
export const RECORDS = {
  C4: [
    { key: "patient", type: "one", lead: true, options: YES_NO,
      zh: "测试数据含患者或受试者数据吗？", en: "Do the test data contain patient or participant data?",
      case: { yes: "含患者或受试者数据", no: "不含患者或受试者数据" } },
    { key: "elements", type: "many", none: "none", when: a => a.patient === "yes",
      zh: "论文写明了哪些？", en: "Which of these does the paper state?",
      options: [
        O("license", "许可或使用条件", "License or terms of use"),
        O("ethics", "伦理审批或豁免", "Ethics approval or waiver"),
        O("deid", "去标识化", "De-identification"),
        O("reuse", "沿用已公开的去标识数据集，并写明遵守原协议", "Reuses a public de-identified dataset and states compliance with its original terms"),
        O("none", "都没写", "None of these"),
      ] },
    { key: "license", type: "one", when: a => a.patient === "no",
      zh: "数据许可写到什么程度？", en: "What does the paper say about the data license?",
      options: [
        O("data", "写明了数据的许可或使用条件", "Data license or terms of use stated"),
        O("code", "只写了代码许可或范围不明", "Only a code license or scope unclear"),
        O("none", "都没写", "Nothing stated"),
      ] },
    { key: "demographics", type: "many", none: "none", when: a => a.patient === "yes",
      zh: "报告了哪些人口学分布？（不计分，全库的分布也算）", en: "Which demographic data are reported? (Not scored; whole-dataset figures count)",
      options: [
        O("age", "年龄", "Age"), O("sex", "性别", "Sex"),
        O("race", "种族或民族", "Race or ethnicity"), O("none", "都没有", "None"),
      ] },
  ],
  C5: [
    { key: "storage", type: "one",
      zh: "数据存放在哪里？（取最持久的一处）", en: "Where are the data stored? (The most persistent place)",
      options: [
        O("repository", "DOI 或机构存储库", "DOI or institutional repository"),
        O("platform", "正式数据平台", "Established data platform"),
        O("github", "GitHub", "GitHub"),
        O("personal", "个人网盘或个人、实验室主页", "Personal cloud drive or personal or lab web page"),
        O("request", "只能向作者索取", "Only on request from the authors"),
        O("none", "没有途径", "No route"),
      ] },
    { key: "maintenance", type: "one", options: HAS,
      zh: "有维护安排吗？", en: "Is there a maintenance arrangement?" },
  ],
  C9: [
    { key: "output", type: "one", lead: true,
      zh: "模型输出属于哪一类？（按主指标判断）", en: "Which type are the model outputs? (Judge by the primary metric)",
      options: [
        O("closed", "封闭：分类、检测、选择题、分割、预测等", "Closed: classification, detection, multiple choice, segmentation, prediction, …"),
        O("open", "开放：自由文本、开放问答、对话、生成的图像等", "Open: free text, open-ended QA, dialogue, generated images, …"),
      ],
      case: { closed: "封闭输出", open: "开放输出" } },
    { key: "open_scoring", type: "many", none: "none", when: a => a.output === "open",
      zh: "开放输出是怎么评分的？", en: "How were the open outputs scored?",
      options: [
        O("medical", "医学专业人员打分", "Medical professionals"),
        O("human", "其他人工打分", "Other human raters"),
        O("llm", "LLM 评分器", "LLM judge"),
        O("clinical_metric", "临床专用自动指标", "Clinical-specific automatic metric"),
        O("generic_metric", "通用相似度指标", "Generic similarity metric"),
        O("none", "未说明", "Not stated"),
      ] },
  ],
  C13: [
    { key: "settings", type: "one", zh: "关键设置写得齐全吗？", en: "Are the key settings complete?",
      options: [O("complete", "齐全", "Complete"), O("partial", "部分", "Partial"), O("none", "无", "None")] },
    { key: "randomness", type: "one", options: HAS, zh: "有随机性控制吗？", en: "Is there randomness control?" },
  ],
  C14: [
    { key: "size", type: "one", zh: "论文报告了测试集规模吗？", en: "Does the paper report the test set size?",
      options: [O("yes", "报告了", "Yes"), O("no", "没报告", "No")] },
    { key: "n", type: "int", min: 1, when: a => a.size === "yes",
      zh: "评测单位数（主指标按什么单位计算，就填该单位的数量）", en: "Number of evaluation units (the unit the primary metric is computed on)" },
    { key: "unit", type: "one", when: a => a.size === "yes", zh: "单位", en: "Unit",
      options: [
        O("patients", "患者或受试者", "Patients or participants"),
        O("images", "图像或切片", "Images or slices"),
        O("studies", "影像检查", "Imaging studies"),
        O("videos", "视频或片段", "Videos or clips"),
        O("records", "记录或时间窗", "Records or time windows"),
        O("questions", "题目或问答对", "Questions or QA pairs"),
        O("documents", "文档或报告", "Documents or reports"),
        O("other", "其他", "Other"),
      ] },
    { key: "n_patients", type: "int", min: 1, optional: true, when: (a, all) => a.unit !== "patients" && all?.C4?.patient !== "no",
      zh: "患者或受试者数（报告了才填）", en: "Number of patients or participants (only if reported)" },
    { key: "source", type: "one", options: YES_NO,
      zh: "论文写明了样本从哪里来、怎么选出来的吗？", en: "Does the paper say where the samples come from and how they were selected?" },
    { key: "distribution", type: "one", options: YES_NO,
      zh: "论文用数字给出了任务相关的分布吗？（如类别、病种、题型；人口学特征不算）", en: "Does the paper give numbers on the task-relevant distribution? (e.g., classes, diseases, question types; not demographics)" },
  ],
  C15: [
    { key: "analyses", type: "many", none: "none", zh: "做了哪几类分析？", en: "Which types of analysis were done?",
      options: [
        O("stratified", "分层结果", "Stratified results"),
        O("robustness", "稳健性或分布外检验", "Robustness or out-of-distribution testing"),
        O("errors", "错误或失败模式分析", "Error or failure-mode analysis"),
        O("none", "都没有", "None"),
      ] },
  ],
  C16: [
    { key: "methods", type: "one", zh: "评测了几种方法？", en: "How many methods were evaluated?",
      options: [O("3plus", "3 种及以上", "3 or more"), O("1to2", "1–2 种", "1–2"), O("none", "没有任何模型结果", "No model results")] },
    { key: "refs", type: "many", none: "none", when: a => a.methods !== "none", zh: "有哪些参照？", en: "Which reference points are given?",
      options: [
        O("trivial", "平凡基线", "Trivial baseline"),
        O("human", "人类、临床人员、商用系统或指南规则", "Humans, clinicians, commercial systems or guideline rules"),
        O("agreement", "标注者之间的一致性", "Inter-annotator agreement"),
        O("none", "无", "None"),
      ] },
  ],
};

// Criteria whose rules differ by case but where the case itself is not recorded:
// the form offers a filter that only changes which rules are shown.
export const CASE_FILTERS = {
  C7: { zh: "测试集答案属于哪一类？（只用来筛选下面的规则）", en: "What type are the test answers? (Only filters the rules below)" },
  C10: { zh: "属于哪种设计？（只用来筛选下面的规则）", en: "Which design is it? (Only filters the rules below)" },
};
export const BOTH_CASES = "两类都适用";

const criterion = id => RUBRIC_CRITERIA.find(c => c.id === id);

// Case labels of a criterion in rubric order: [{ tz, te }]
export function casesOf(id) {
  const c = criterion(id);
  const seen = new Map();
  for (const it of [...c.s2, ...c.s1, ...c.s0]) if (it.tz && it.tz !== BOTH_CASES) seen.set(it.tz, it.te);
  return [...seen].map(([tz, te]) => ({ tz, te }));
}

// The rules of one level, narrowed to a case when one is chosen
export function rulesFor(id, score, caseLabel = "") {
  const all = criterion(id)[`s${score}`];
  return caseLabel ? all.filter(it => !it.tz || it.tz === caseLabel || it.tz === BOTH_CASES) : all;
}

export const hasScore = a => a?.score === 0 || a?.score === 1 || a?.score === 2;

// Cases where the rule or a recorded item already says "not reported", so asking would be redundant
export function impliedStatus(id, a) {
  const notReported = (id === "C3" && a?.score === 0)        // metric names only, or nothing
    || (id === "C8" && a?.score === 0)                       // no involvement reported
    || (id === "C9" && hasScore(a) && a.score < 2 && a.output === "open" && a.open_scoring?.includes("none"));
  return notReported ? "not_reported" : "";
}

export function needsStatus(id, a) {
  return STATUS_CRITERIA.includes(id) && hasScore(a) && a.score < 2 && !impliedStatus(id, a);
}

// Follow-ups shown now. Lead questions come first; the rest wait for the score.
export function visibleRecords(id, a, all) {
  return (RECORDS[id] || []).filter(f => (f.lead || hasScore(a)) && (!f.when || f.when(a, all)));
}

function filled(f, a) {
  const v = a[f.key];
  if (f.type === "many") return Array.isArray(v) && v.length > 0;
  if (f.type === "int") return Number.isInteger(v) && v >= (f.min || 0);
  return v !== undefined && v !== null && v !== "";
}

// Keys still missing for one criterion ("score", "status" or a record key)
export function missingFor(id, a = {}) {
  const out = [];
  if (!hasScore(a)) out.push("score");
  if (needsStatus(id, a) && !a.status) out.push("status");
  for (const f of (RECORDS[id] || [])) {
    if (f.when && !f.when(a)) continue;
    if (!f.optional && !filled(f, a)) out.push(f.key);
  }
  return out;
}

export const toggleTick = (list, value, none) => {
  const cur = Array.isArray(list) ? list : [];
  if (cur.includes(value)) return cur.filter(v => v !== value);
  return value === none ? [value] : [...cur.filter(v => v !== none), value];
};

// Drop answers that no longer apply, e.g. the evidence status after the score becomes 2
export function clean(id, a, all) {
  const out = {};
  if (hasScore(a)) out.score = a.score;
  const status = needsStatus(id, a) ? a.status : impliedStatus(id, a);
  if (status) out.status = status;
  for (const f of (RECORDS[id] || [])) {
    // a question always comes after the one it depends on, so "out" already holds its valid answer
    if ((!f.when || f.when(out, all)) && filled(f, a)) out[f.key] = a[f.key];
  }
  return out;
}

const PERSISTENT = ["repository", "platform"];
const NO_RESULTS = "none"; // C16 "methods": the paper has no model results, so C12, C13, C15 and C16 are 0
const real = list => (list || []).filter(v => v !== "none");

/* Score the recorded items point to, or null when they do not settle it (same rules as the workbook).
   C2 is checked against C1. */
export function expectedScore(id, all) {
  const a = all[id] || {};
  if (id === "C2") return all.C1?.score === 0 ? 0 : null;
  if (["C12", "C13", "C15"].includes(id) && all.C16?.methods === NO_RESULTS) return 0;
  if (id === "C9") {
    const how = a.open_scoring || [];
    return a.output === "open" && how.length && how.every(v => v === "generic_metric" || v === "none") ? 0 : null;
  }
  if (!RECORDS[id] || RECORDS[id].some(f => (!f.when || f.when(a)) && !f.optional && !filled(f, a))) return null;
  if (id === "C4") {
    if (a.patient === "no") return { data: 2, code: 1, none: 0 }[a.license];
    const e = real(a.elements);
    if (e.includes("reuse")) return 2;
    return e.length === 3 ? 2 : e.length ? 1 : 0;
  }
  if (id === "C5") {
    const persistent = PERSISTENT.includes(a.storage) && all.C1?.score !== 0;
    return Number(persistent) + Number(a.maintenance === "yes");
  }
  if (id === "C13") return a.settings === "none" ? 0 : a.settings === "partial" || a.randomness === "no" ? 1 : 2;
  if (id === "C14") {
    const met = Number(a.size === "yes") + Number(a.source === "yes") + Number(a.distribution === "yes");
    return met === 3 ? 2 : met ? 1 : 0;
  }
  if (id === "C15") return Math.min(2, real(a.analyses).length);
  if (id === "C16") return a.methods === NO_RESULTS ? 0 : Number(a.methods === "3plus") + Number(real(a.refs).length > 0);
  return null;
}

// Score and recorded items disagree: { expected, zh, en } or null. A prompt to re-check, never a block.
export function mismatchFor(id, all) {
  const a = all[id] || {};
  const c1 = all.C1?.score;
  const check = (zh, en) => ({ expected: null, zh, en });
  if (id === "C5" && c1 === 0 && a.storage && a.storage !== "none") {
    return check("C1 是 0 分，表示论文没有给出获取数据的途径，这里却选了存放位置。请核对 C1 或存放位置。",
      "C1 = 0 means the paper gives no route to the data, but a storage location is chosen here. Please check C1 or the storage location.");
  }
  if (id === "C5" && c1 === 2 && (a.storage === "none" || a.storage === "request")) {
    return check("C1 是 2 分，表示论文给出了具体的获取途径，与这里选的存放位置不符。请核对 C1 或存放位置。",
      "C1 = 2 means the paper gives a concrete route to the data, which does not fit the storage location chosen here. Please check C1 or the storage location.");
  }
  if (id === "C7" && all.C6?.score === 0 && a.score > 0) {
    return check("C6 是 0 分（来源未说明，或自动标签没有人工核验）时，C7 一般也是 0 分。只有 C6 因论文声称过强而降级时例外。",
      "When C6 = 0 (source not stated, or automatic labels without human verification), C7 is normally 0 too. The exception is a C6 lowered because the paper overclaims.");
  }
  if (id === "C9" && a.output === "open" && hasScore(a)) {
    const how = real(a.open_scoring);
    const only = (...allowed) => how.length > 0 && how.every(v => allowed.includes(v));
    if (a.score === 2 && only("human", "generic_metric")) {
      return check("开放输出要得 2 分，需要医学专业人员打分，或经专家验证的自动评分器，但下面都没有选。",
        "For open outputs, 2 needs rating by medical professionals or an automatic judge validated against experts, and neither is ticked here.");
    }
    if (a.score === 0 && only("medical", "human", "clinical_metric")) {
      return check("用了人工打分或临床专用指标的，至少是 1 分。",
        "Human rating or a clinical-specific metric earns at least 1.");
    }
  }
  const exp = expectedScore(id, all);
  if (exp === null || !hasScore(a) || a.score === exp) return null;
  if (id === "C2") return { expected: exp, zh: "C1 是 0 分时，C2 应为 0 分。", en: "With C1 = 0, C2 should be 0." };
  if (["C12", "C13", "C15"].includes(id) && all.C16?.methods === NO_RESULTS) {
    return { expected: 0, zh: "C16 记录为没有任何模型结果，这一条应为 0 分。", en: "C16 records no model results, so this score should be 0." };
  }
  return { expected: exp,
    zh: `下面的记录对应 ${exp} 分，现在选的是 ${a.score} 分。`,
    en: `The recorded items point to ${exp}, but the score chosen is ${a.score}.` };
}

// Evidence status for every criterion that has one. C4, C5, C13, C14 follow from the records.
export function evidenceStatus(id, a) {
  if (!hasScore(a)) return "";
  const derived = ["C4", "C5", "C13", "C14"].includes(id);
  if (!derived && !STATUS_CRITERIA.includes(id)) return "";
  if (a.score === 2) return "fully_reported";
  if (!derived) return a.status || "";
  if (id === "C5") return a.maintenance === "yes" && a.storage !== "none" ? "reported" : "not_reported";
  return "not_reported";
}

export function groupScores(all) {
  const out = {};
  for (const g of RUBRIC_GROUPS) {
    const vals = g.ids.map(id => all[id]).filter(hasScore).map(a => a.score);
    out[g.code] = vals.length === g.ids.length ? 100 * vals.reduce((x, y) => x + y, 0) / (2 * vals.length) : null;
  }
  const v = Object.values(out);
  return { ...out, overall: v.includes(null) ? null : v.reduce((x, y) => x + y, 0) / v.length };
}

export const RUBRIC_IDS = RUBRIC_CRITERIA.map(c => c.id);
export const mismatches = all => RUBRIC_IDS.filter(id => mismatchFor(id, all));

export function optionLabel(options, value, lang) {
  const o = options.find(x => x.value === value);
  return o ? o[lang === "zh" ? "zh" : "en"] : String(value ?? "");
}

// One line per recorded item, for the admin console
export function describeRecords(id, a, lang) {
  const zh = lang === "zh";
  return (RECORDS[id] || []).filter(f => filled(f, a)).map(f => {
    const v = f.type === "many" ? a[f.key].map(x => optionLabel(f.options, x, lang)).join(zh ? "；" : "; ")
      : f.type === "int" ? a[f.key].toLocaleString("en-US") : optionLabel(f.options, a[f.key], lang);
    return { label: zh ? f.zh : f.en, value: v };
  });
}

/* Export columns, in the order of the workbook's "打分 / Scoring" sheet. Ticks become one column per
   option ("是 / Yes" or empty). Each column: [label, (rating) => value]. */
export function exportColumns(lang) {
  const zh = lang === "zh";
  const yes = zh ? "是" : "Yes";
  const cols = [];
  for (const c of RUBRIC_CRITERIA) {
    const at = r => r.answers?.[c.id] || {};
    const name = `${c.id} ${zh ? c.zh : c.en}`;
    cols.push([`${name} | ${zh ? "分数" : "Score"}`, r => at(r).score ?? ""]);
    if (STATUS_CRITERIA.includes(c.id)) {
      cols.push([`${name} | ${zh ? "证据状态" : "Evidence status"}`, r =>
        ({ reported: zh ? "写了" : "Reported", not_reported: zh ? "没写" : "Not reported" })[at(r).status] || ""]);
    }
    for (const f of RECORDS[c.id] || []) {
      const label = `${name} | ${zh ? f.zh : f.en}`;
      if (f.type === "many") {
        for (const o of f.options) cols.push([`${label} ${zh ? o.zh : o.en}`, r => (at(r)[f.key] || []).includes(o.value) ? yes : ""]);
      } else if (f.type === "int") {
        cols.push([label, r => at(r)[f.key] ?? ""]);
      } else {
        cols.push([label, r => at(r)[f.key] === undefined ? "" : optionLabel(f.options, at(r)[f.key], lang)]);
      }
    }
  }
  return cols;
}
