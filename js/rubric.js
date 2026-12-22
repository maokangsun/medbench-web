// The 16 scored criteria (C1–C16), as in the author's scoring form (audit/scoring_form/):
//   Chinese: 打分审计表_试用版_v0.1.docx (master copy, 2026-12-09)
//   English: Scoring_Form_pilot_v2_EN.docx / _v3_EN.docx (2026-12-10)
// The Word files are the source: when they change, update this file, never the other way round.
// Left out here: the rationales, the fields annotators fill in ("Record"), and the validity check.
// Each level is a list of alternatives; an item may carry a case label (tz / te).
// `notes` holds the definitions and rules that change a score.

const L = (zh, en, tz = "", te = "") => ({ zh, en, tz, te });

// Written as "schema" in every audit record; scripts/build_dataset.py uses the same id.
export const RUBRIC_SCHEMA = "form-2026-12-10";
export const RUBRIC_DATE = "2026-12-10";

export const RUBRIC_GROUPS = [
  {
    code: "usable",
    zh: "可用",
    en: "Usability",
    qZh: "拿得到、跑得起来、能合法长期使用吗？",
    qEn: "Can I get it, run it, and use it legally over time?",
    ids: ["C1", "C2", "C3", "C4", "C5"],
  },
  {
    code: "trustworthy",
    zh: "可信",
    en: "Trustworthiness",
    qZh: "答案、评分和测试设计可信吗？",
    qEn: "Can the answers, the scoring and the test design be trusted?",
    ids: ["C6", "C7", "C8", "C9", "C10", "C11"],
  },
  {
    code: "interpretable",
    zh: "可解释",
    en: "Interpretability",
    qZh: "已发表的结果能读懂、能比较吗？",
    qEn: "Can the published results be understood and compared?",
    ids: ["C12", "C13", "C14", "C15", "C16"],
  },
];

const PATIENT = ["含患者或受试者数据", "Patient or participant data"];
const OTHER_DATA = ["不含患者或受试者数据", "Other data"];
const HUMAN = ["人工标注或编写", "Human annotation or authoring"];
const AUTO = ["自动生成", "Automatic generation"];
const CLINICAL = ["临床确证、测量或量表", "Clinical confirmation, measurement or scales"];
const EXAM = ["考试答案、指南或文献", "Exam answers, guidelines or literature"];
const COMPUTED = ["由数据按确定规则计算", "Computed by deterministic rules"];
const SYNTHETIC = ["模拟或合成数据", "Simulated or synthetic data"];
const CLOSED = ["封闭输出", "Closed outputs"];
const OPEN = ["开放输出", "Open outputs"];
const TRAINING = ["有训练过程", "With training"];
const EVAL_ONLY = ["只用于评测", "Evaluation only"];

export const RUBRIC_CRITERIA = [
  // ---------------- Usability ----------------
  {
    id: "C1",
    zh: "数据可获取性",
    en: "Data accessibility",
    descZh: "论文是否给出了获取测试数据或评测通道的具体途径。",
    descEn: "Does the paper give a concrete route to the test data or to an evaluation channel?",
    s2: [
      L("下载链接", "A download link"),
      L("代码库，并且论文写明该代码库提供数据或获取数据的方式", "A code repository that the paper says contains the data or explains how to get them"),
      L("注册、资质认证或签署数据使用协议的申请途径", "An application route via registration, credentialing or a data use agreement"),
      L("测试数据不发布，但给出了提交测试的评测平台", "Test data not released, but an evaluation platform accepts predictions"),
    ],
    s1: [
      L("只能向作者或机构申请", "Only on request to the authors or an institution"),
      L("只发布了一部分", "Only part of the data released"),
      L("声明可得，但没有给出具体途径（如只写“将会公开”）", "Availability claimed without a concrete route (e.g., “will be made public”)"),
    ],
    s0: [L("明确不提供；或未报告获取方式", "Explicitly not provided; or not reported")],
    notes: [
      L("只写“代码见某代码库”、没有说明库中有数据的，不算具体途径。", "“Code is available at …” without saying the repository holds the data is not a route."),
      L("不看门槛高低：需要资质认证、但写明了申请途径的，也算满分。链接是否仍有效不影响分数。", "The height of the barrier does not matter: a stated credentialing route earns full marks. Whether links still work does not affect the score."),
    ],
  },
  {
    id: "C2",
    zh: "可评测性",
    en: "Evaluability",
    descZh: "使用者能否定位到同一个测试集，并得到可与论文结果比较的分数。",
    descEn: "Can users locate the same test set and get scores comparable with the paper’s?",
    s2: [L("测试答案公开，或答案隐藏但给出了评测平台；并且测试集固定且可定位", "Test answers public, or hidden behind an evaluation platform; and the test set is fixed and locatable")],
    s1: [
      L("只公开了部分答案", "Only some answers public"),
      L("答案可得，但测试集不固定或无法定位：每次随机重新划分、只描述了划分规则而没有发布划分、动态测试集没有版本快照，或没有说明划分", "Answers available, but the test set is not fixed or locatable: random re-splitting each time, split rule described but split not released, dynamic test set without snapshots, or split not described"),
    ],
    s0: [L("答案明确不发布，且没有评测通道；或未报告", "Answers explicitly not released and no evaluation channel; or not reported")],
    notes: [
      L("C1 = 0 时，C2 记 0。", "If C1 = 0, C2 = 0."),
      L("“测试集固定且可定位”指以下之一：发布了固定的测试集或划分文件；整个数据集都用于评测；动态更新的测试集有版本快照。", "Fixed and locatable test set: a fixed test set or split file is released; the whole dataset is used for evaluation; or a dynamic test set has versioned snapshots."),
    ],
  },
  {
    id: "C3",
    zh: "评测规则与工具",
    en: "Evaluation rules and tools",
    descZh: "使用者能否按论文的方式算出同样的指标。",
    descEn: "Can users compute the metrics the same way the paper did?",
    s2: [
      L("公开了评测代码或评测工具", "Evaluation code or tool released"),
      L("通过评测平台评分，并且写明了计算细节", "An evaluation platform with stated calculation details"),
    ],
    s1: [
      L("没有评测代码，但写明了足以重新实现的计算细节", "No evaluation code, but calculation details sufficient to reimplement"),
      L("评测代码只覆盖部分指标", "Evaluation code for only some metrics"),
      L("通过评测平台评分，但没有写明计算细节", "An evaluation platform without stated calculation details"),
    ],
    s0: [L("只给出指标名称，没有计算细节；或未报告", "Metric names only, without calculation details; or not reported")],
    notes: [
      L("“计算细节”指指标定义，以及适用的聚合单位、阈值、匹配规则、宏平均或微平均等。指标本身没有歧义时（如选择题准确率），写明指标即可。", "Calculation details: the metric definition plus, where relevant, aggregation unit, thresholds, matching rules, macro or micro averaging. For an unambiguous metric (e.g., multiple-choice accuracy), naming it is enough."),
      L("只公开模型代码的，不计入本条。算出的分数是否可信，由 C9 判断。", "Model code alone does not count. Whether the resulting scores can be trusted is C9."),
    ],
  },
  {
    id: "C4",
    zh: "合规与使用条件",
    en: "Compliance and terms of use",
    descZh: "论文是否写明了数据的使用条件；数据来自患者或受试者时，是否写明了伦理和隐私保护。",
    descEn: "Does the paper state the data’s terms of use and, for patient or participant data, ethics and privacy protections?",
    s2: [
      L("三个要素都写明了", "All three elements", ...PATIENT),
      L("写明了数据的许可或使用条件", "A data license or terms of use", ...OTHER_DATA),
    ],
    s1: [
      L("写明了一到两个要素", "One or two elements", ...PATIENT),
      L("只写明了代码的许可，或许可的适用范围不明", "Only a code license, or the license scope is unclear", ...OTHER_DATA),
    ],
    s0: [
      L("三个要素都没写", "None of the three elements", ...PATIENT),
      L("都没写", "Nothing stated", ...OTHER_DATA),
    ],
    notes: [
      L("三个要素：许可或使用条件（如 CC BY、数据使用协议、“仅限非商业研究”；写明不能再分发、只能按协议申请的也算）；伦理审批或豁免（批准号，或豁免及理由）；去标识化。", "Three elements: license or terms of use (e.g., CC BY, a data use agreement, “non-commercial research only”; “no redistribution, available only under an agreement” also counts); ethics approval or waiver (an approval number, or a waiver and its reason); a statement that the data were de-identified or anonymized."),
      L("患者或受试者数据：来自真实患者或受试者（包括健康志愿者）的病历、影像、生理信号，以及由此派生的数据。考试题、文献、指南和完全合成的数据不属于此类。", "Patient or participant data: medical records, images, physiological signals and data derived from them, from real patients or study participants (including healthy volunteers). Exam questions, literature, guidelines and fully synthetic data are not included."),
      L("沿用已公开的去标识数据集（如 MIMIC、CheXpert），并写明遵守原数据集的许可或协议的，视为三个要素都满足。", "Reusing a public de-identified dataset (e.g., MIMIC, CheXpert) and stating compliance with its license or agreement meets all three."),
    ],
  },
  {
    id: "C5",
    zh: "长期可用与维护",
    en: "Long-term availability and maintenance",
    descZh: "论文是否为数据的长期可用做了安排。",
    descEn: "Has the paper arranged for the data to remain available long-term?",
    s2: [L("持久存放和维护安排都有", "Both persistent storage and a maintenance arrangement")],
    s1: [L("有持久存放或维护安排之一", "One of the two")],
    s0: [L("都没有", "Neither")],
    notes: [
      L("持久存放：有 DOI 或有机构长期保存承诺的存储库（如 Zenodo、Figshare、Dryad、PhysioNet、TCIA、机构数据库），或正式数据平台（如 Hugging Face、Kaggle、Grand Challenge、Synapse）。只放在 GitHub、个人网盘、个人或实验室主页，或只能向作者索取的，不算。", "Persistent storage: a repository with a DOI or an institutional preservation commitment (e.g., Zenodo, Figshare, Dryad, PhysioNet, TCIA, institutional repositories), or an established data platform (e.g., Hugging Face, Kaggle, Grand Challenge, Synapse). GitHub alone, a personal cloud drive, a personal or lab web page, or “on request from the authors” does not count."),
      L("维护安排：写明了版本或更新计划、维护者或维护团队、问题反馈渠道（issue 页、论坛、专用邮箱）之一。只有通讯作者邮箱的不算；只给了代码库链接、没有提到 issue 页的也不算。", "Maintenance arrangement: any of a versioning or update plan, a maintainer or maintenance team, or a channel for reporting problems (issue page, forum, dedicated email address). A corresponding author’s email does not count, nor does a repository link without mention of its issue page."),
      L("C1 = 0 时，“持久存放”不成立。", "If C1 = 0, persistent storage does not hold."),
    ],
  },

  // ---------------- Trustworthiness ----------------
  {
    id: "C6",
    zh: "参考标准来源",
    en: "Reference standard source",
    descZh: "测试集的答案从哪里来，这个来源本身有多可靠。不要求一定有医生标注。",
    descEn: "Where do the test-set answers come from, and how reliable is that source in itself? Physician annotation is not required.",
    s2: [
      L("病理或检验；随访得到的临床结局；死亡、再入院、检验数值等客观事件（含从病历中提取的）", "Pathology or laboratory tests; clinical outcomes from follow-up; objective events such as death, readmission or laboratory values (including those extracted from medical records)"),
      L("器械或参考设备测量；标准化量表（如 PHQ-9、HAMD、MMSE）；被保留的真实观测值；由数据按确定规则计算", "Instrument or reference-device measurements; standardized scales (e.g., PHQ-9, HAMD, MMSE); held-out real observations; values computed from the data by deterministic rules"),
      L("医学专业人员编写或标注；执业或专科资格等权威考试的标准答案；临床指南或权威文献中可核对的结论", "Written or annotated by medical professionals; official answers to authoritative exams (e.g., licensing or specialty board exams); verifiable conclusions from clinical guidelines or authoritative literature"),
    ],
    s1: [
      L("病历或报告中的诊断编码、文字记录及从中抽取的发现", "Diagnostic codes, free-text records, or findings extracted from them, in medical records or reports"),
      L("沿用已有数据集的标签，且没有写明原来源", "Reused labels whose original source is not stated"),
      L("非医学专业人员或身份未说明的人工标注；经过人工核验的自动生成标签（报告 NLP、LLM、规则、算法伪标签）", "Annotation by non-medical professionals or annotators of unstated background; automatically generated labels with human verification (report NLP, LLM, rules, algorithmic pseudo-labels)"),
      L("来源不明的题库答案；模拟或合成数据中按生成规则得到的答案；没有标准工具的自我报告", "Question banks of unknown origin; answers set by the generation rules of simulated or synthetic data; self-report without a standard instrument"),
    ],
    s0: [L("未经人工核验的自动生成标签；来源未说明", "Automatically generated labels without human verification; source not stated")],
    notes: [
      L("只看测试集答案的来源，不看训练标签。", "Consider only the test-set answers, not training labels."),
      L("沿用已有数据集的标签时，写明了原标签来源的（如“沿用 BraTS 的专家分割”），按原来源判定；没有写明的记 1。", "Labels reused from an existing dataset: judge by the original label source if stated (e.g., “expert segmentations reused from BraTS”); if not stated, score 1."),
      L("有多种来源时，按覆盖测试集最多的来源判定；各来源覆盖相当时，取较低的分数。", "Several sources: judge by the source covering most of the test set; if coverage is comparable, take the lower score."),
      L("论文明确声称的目标比来源本身更强时，降一级，例如用筛查量表的切分点作标签，却声称做“抑郁症诊断”。说法含糊的，不降级。", "If the paper explicitly claims a stronger target than the source supports, lower the score by one level (e.g., a screening-scale cut-off claimed as “depression diagnosis”). If the claim is vague, do not lower it."),
    ],
  },
  {
    id: "C7",
    zh: "参考标准的质量控制",
    en: "Reference standard quality control",
    descZh: "参考标准的误差是否被控制或评估过。按测试集答案的来源类型，用对应的一组规则打分。",
    descEn: "Were errors in the reference standard controlled or assessed? Use the rule set matching the source type of the test-set answers.",
    s2: [
      L("至少两人独立标注，并报告一致性统计量（如 kappa、ICC、Dice）", "At least two independent annotators with an agreement statistic (e.g., kappa, ICC, Dice)", ...HUMAN),
      L("写明所用的模型或工具，并且临床人员核验了全部测试答案，或抽样核验并报告了错误率", "The model or tool is named, and clinicians verified all test answers, or verified a sample and reported the error rate", ...AUTO),
      L("写明判定标准或测量协议，并说明了如何处理不确定或缺失的样本", "Both the diagnostic criteria or measurement protocol, and how uncertain or missing cases were handled", ...CLINICAL),
      L("经医学专业人员复核，或剔除了有争议、过时或错误的题目", "Reviewed by medical professionals, or disputed, outdated or incorrect questions removed", ...EXAM),
      L("计算规则公开，并经领域专家审查", "Rules disclosed and reviewed by domain experts", ...COMPUTED),
      L("写明生成规则，并验证了生成数据与真实数据的一致性", "Rules stated and agreement between generated and real data validated", ...SYNTHETIC),
    ],
    s1: [
      L("多人标注、复核或仲裁，但没有一致性统计量，或只报告百分比", "Multiple annotators, review or adjudication, but no agreement statistic or only percentage agreement", ...HUMAN),
      L("抽样核验但未报告错误率，或由非临床人员核验，或核验达到 2 分要求但没有写明所用的模型或工具", "A sample verified without an error rate, verification by non-clinicians, or verification meeting the 2-point bar without naming the model or tool", ...AUTO),
      L("判定标准或测量协议、处理不确定或缺失样本的方式，只写明了两者之一", "Only one of the two: the diagnostic criteria or measurement protocol, or how uncertain or missing cases were handled", ...CLINICAL),
      L("只做了去重、清洗等处理", "Only deduplication, cleaning or similar", ...EXAM),
      L("计算规则公开", "Rules disclosed", ...COMPUTED),
      L("只写明了生成规则", "Rules stated", ...SYNTHETIC),
    ],
    s0: [
      L("单人标注或未说明", "A single annotator or not stated", ...HUMAN),
      L("未核验或未说明", "Not verified or not stated", ...AUTO),
      L("只说明了来源，没有判定标准或协议", "Only the source is described", ...CLINICAL),
      L("直接使用，未做任何处理", "Used as is", ...EXAM),
      L("规则未公开", "Rules not disclosed", ...COMPUTED),
      L("未写明生成规则", "Generation rules not stated", ...SYNTHETIC),
    ],
    notes: [
      L("C6 为“来源未说明”时，C7 记 0。", "If C6 is “source not stated”, C7 = 0."),
      L("沿用已有数据集的标签：按原来源所属的类型判定；原来源未写明时，本文对沿用的标签做了核验或清洗的记 1，没做的记 0。", "Labels reused from an existing dataset: judge by the original source type; if it is not stated, score 1 if this paper verified or cleaned the labels, otherwise 0."),
      L("人工标注含身份未说明的和非专家的；临床确证、测量或量表含病理、检验、随访、客观事件、病历记录、设备、实测值和自我报告。", "Human annotation includes non-experts and annotators of unstated background. Clinical confirmation, measurement or scales covers pathology, laboratory tests, follow-up, objective events, medical records, devices, measured values and self-report."),
    ],
  },
  {
    id: "C8",
    zh: "医学专业人员参与",
    en: "Medical professional involvement",
    descZh: "benchmark 的构建是否有具备医学资质的人员参与，参与到什么程度。",
    descEn: "Did people with medical qualifications help build the benchmark, and to what extent?",
    s2: [L("医学专业人员编写、标注或核验了全部或明确的大部分测试内容或参考标准", "They wrote, annotated or verified all, or a clearly stated majority, of the test content or reference standard")],
    s1: [
      L("只覆盖少部分测试内容", "They covered only a small part of the test content"),
      L("只提供建议、参与任务设计", "They only advised or helped design tasks"),
      L("只按临床规范完成数据采集（如护士按协议测量）", "They only collected data following clinical routine (e.g., nurses measuring by protocol)"),
      L("参与了但范围不明", "They took part to an unclear extent"),
    ],
    s0: [L("未报告任何医学专业人员参与", "No involvement reported")],
    notes: [
      L("只看 benchmark 构建者请来的医学专业人员。参考标准来自常规临床工作（如病理报告、临床诊断）时，产生这些记录的医生不计入。", "Count only medical professionals brought in by the benchmark builders. Physicians who produced routine clinical records used as the reference standard (e.g., pathology reports, clinical diagnoses) do not count."),
      L("只写“专家”、没有写明医学资质的，不算医学专业人员。", "“Experts” without stated medical qualifications do not count."),
    ],
  },
  {
    id: "C9",
    zh: "评分方法",
    en: "Output scoring method",
    descZh: "给模型输出打分的方法是否适合任务，能否可靠地判断输出的对错和质量。",
    descEn: "Does the method for scoring model outputs suit the task and reliably judge whether outputs are correct and how good they are?",
    s2: [
      L("按确定规则与参考答案比较，并且不属于 1 分的两种情况", "Compared with the reference answer by deterministic rules, and neither 1-point case applies", ...CLOSED),
      L("医学专业人员按明确的评分标准独立打分，并报告了评分者之间的一致性", "Medical professionals rated independently with an explicit rubric, and agreement is reported", ...OPEN),
      L("自动评分器（含 LLM 评分器、临床专用指标）在本文中与专家打分对照验证，并报告了一致性", "An automatic judge (LLM judge or clinical-specific metric) was validated against expert ratings in this paper, with agreement reported", ...OPEN),
      L("引用了针对同一类任务的此类验证并给出一致性数值，LLM 评分器还须是同一模型版本", "Such a validation for the same task type is cited with an agreement value (for an LLM judge, the same model version)", ...OPEN),
    ],
    s1: [
      L("论文自己强调某类错误的代价（如漏诊），但只报告总体指标，没有报告对应的指标（如敏感度）", "The paper stresses the cost of an error type (e.g., missed diagnoses) but reports only overall metrics, not the matching one (e.g., sensitivity)", ...CLOSED),
      L("类别明显不平衡，但主要结果只报告准确率", "Classes are markedly imbalanced but the main results report only accuracy", ...CLOSED),
      L("人工打分，但没有评分标准、没有报告一致性，或打分者不是医学专业人员", "Human rating without a rubric, without reported agreement, or by non-medical raters", ...OPEN),
      L("使用临床专用自动指标（如 RadGraph F1），但没有说明与专家判断的一致性", "A clinical-specific automatic metric (e.g., RadGraph F1) without stated agreement with experts", ...OPEN),
      L("所引用的验证针对另一类任务，或 LLM 评分器的模型版本不同", "The cited validation is for a different task type, or the LLM judge is a different model version", ...OPEN),
    ],
    s0: [
      L("没有说明评分方法；或主指标明显不对应任务的输出，如检测任务只按分类对错计分、不看位置", "Scoring method not described; or the primary metric clearly does not fit the task output (e.g., detection scored on class only, ignoring location)", ...CLOSED),
      L("只用通用相似度指标，或未经验证的 LLM 评分器判断医学正确性；或没有说明如何评分", "Only generic similarity metrics, or an unvalidated LLM judge of medical correctness; or scoring not described", ...OPEN),
    ],
    notes: [
      L("输出类型按所评测试集的主指标判断。封闭输出可以按确定规则与参考答案比较（分类、检测、选择题、判断题、分割、配准、测量、预测、精确匹配的抽取）；开放输出没有唯一正确答案，需要评分器判断（自由文本的报告、摘要、开放问答、对话、生成的图像）。两部分同等重要时，取较低的分数。", "Output type is judged by the primary metric of the test set assessed. Closed: comparable with the reference answer by deterministic rules (classification, detection, multiple choice, true/false, segmentation, registration, measurement, prediction, exact-match extraction). Open: no single correct answer, needs a judge (free-text reports, summaries, open-ended QA, dialogue, generated images). If both parts are equally important, take the lower score."),
      L("类别明显不平衡（只用于按类别计分的任务）：论文自己说明测试集类别不平衡，或最大类是最小类的 4 倍以上；二分类时，即阳性比例低于 20% 或高于 80%。", "Marked class imbalance (tasks scored by class only): the paper says the test set is imbalanced, or the largest class is more than 4 times the smallest; for binary tasks, a positive rate below 20% or above 80%."),
      L("通用相似度指标：只衡量字面或表示层面相似程度的指标，如 BLEU、ROUGE、BERTScore、FID。", "Generic similarity metrics: surface- or representation-level similarity only, e.g., BLEU, ROUGE, BERTScore, FID."),
      L("同一次专家评估只计一处：专家打分是主评分方法，或用于验证自动评分器时，计入 C9；此外另做的临床评估（如读片研究）计入 C11。", "Count expert evaluation once. As the primary scoring method or to validate an automatic judge, it counts here; any additional clinical evaluation (e.g., a reader study) counts under C11."),
    ],
  },
  {
    id: "C10",
    zh: "测试独立性",
    en: "Test independence",
    descZh: "测试数据是否与训练、调参所用的数据，以及被测模型见过的数据隔离；预测未来事件的任务，输入是否只用了预测时点之前的信息。",
    descEn: "Are the test data isolated from training and tuning data and from data the evaluated models have seen? For tasks predicting future events, do inputs use only information available before the prediction time?",
    s2: [
      L("按患者、中心或时间划分；或使用外部测试集；或报告了写清楚的重叠检查", "Split by patient, center or time; an external test set; or a clearly described overlap check", ...TRAINING),
      L("报告了与公开数据或被测模型训练数据之间写清楚的重叠检查（含 LLM 的数据污染检查）", "A clearly described overlap check against public data or the evaluated models’ training data (including LLM data-contamination checks)", ...EVAL_ONLY),
    ],
    s1: [
      L("按图像、片段、题目等其他单位划分，或没有说明划分单位；或报告了重叠检查，但没有写清三点", "Split by image, clip, question or another unit, or split unit not stated; or an overlap check missing any of the three points", ...TRAINING),
      L("重叠检查没有写清三点；或测试集为新采集、此前未公开的数据；或按发布时间更新，以避开被测模型的训练截止日期", "An overlap check missing any of the three points; newly collected, previously unpublished test data; or a test set updated by release date to stay after the evaluated models’ training cut-offs", ...EVAL_ONLY),
    ],
    s0: [
      L("没有说明如何划分；或只声明防止泄漏，没有说明具体做法", "Split not described; or leakage prevention claimed without the procedure", ...TRAINING),
      L("未提及；或只声明防止泄漏，没有说明具体做法", "Not mentioned; or leakage prevention claimed without the procedure", ...EVAL_ONLY),
      L("论文自己报告了重叠，但既没有去除，也没有分开报告", "Overlap reported but neither removed nor reported separately", "两类都适用", "Both designs"),
      L("用最终测试集调参或挑选模型，并在同一测试集上报告主要成绩", "The final test set used for tuning or model selection, with main results reported on that same set", "两类都适用", "Both designs"),
      L("预测未来事件时，输入明确使用了预测时点之后才知道的信息（如用出院诊断预测住院死亡）", "For tasks predicting future events, inputs explicitly using information known only after the prediction time (e.g., discharge diagnoses to predict in-hospital death)", "两类都适用", "Both designs"),
    ],
    notes: [
      L("有训练过程：固定测试集、外部测试集、交叉验证或每次随机划分。只用于评测：整个数据集都用于评测、不涉及训练，含动态更新的测试集。", "With training: fixed test set, external test set, cross-validation, or random re-splitting each time. Evaluation only: the whole dataset is used for evaluation with no training, including dynamically updated test sets."),
      L("写清楚的重叠检查须写明三点：检查了哪些数据之间的重叠、发现了多少重叠、如何处理（去除、分开报告或说明影响）。", "A clearly described overlap check states three points: which data were checked against each other, how much overlap was found, and how it was handled (removed, reported separately, or impact explained)."),
      L("预测未来事件的任务，须写明预测时点和输入数据的截止时间，否则最高记 1。", "Tasks predicting future events must state the prediction time and the input cut-off, otherwise at most 1."),
      L("论文写明每位患者只贡献一个样本，或样本数等于患者数时，按样本划分视同按患者划分；没有写明的，不自行推断。", "Splitting by sample counts as splitting by patient only if the paper states one sample per patient, or that the sample and patient counts are equal; do not infer it."),
    ],
  },
  {
    id: "C11",
    zh: "临床效度",
    en: "Clinical validity",
    descZh: "是否有证据表明 benchmark 的分数能反映作者声称的临床用途。",
    descEn: "Is there evidence that the benchmark’s scores reflect the clinical use the authors claim?",
    s2: [
      L("模型输出与独立的临床结局或临床决策相对照（不是与标签本身对照）", "Model outputs compared with independent clinical outcomes or decisions (not with the labels)"),
      L("临床人员在 C9 所计的评分之外，评估了模型输出在临床上是否可接受、安全或有用（不只是判断对错），含比较有无模型辅助的读片研究", "Clinicians, beyond the rating counted under C9, judged whether outputs are clinically acceptable, safe or useful (not merely right or wrong), including reader studies with and without model assistance"),
      L("benchmark 成绩与真实临床场景中的评测结果相对照", "Benchmark results compared with evaluation results in real clinical settings"),
    ],
    s1: [
      L("临床人员评阅了任务或题目的临床相关性", "Clinicians reviewed the clinical relevance of the tasks or questions"),
      L("用临床公认的可接受误差或决策阈值解读分数，如血压测量的 AAMI 标准", "Scores are interpreted against clinically accepted error margins or decision thresholds (e.g., the AAMI standard for blood pressure measurement)"),
    ],
    s0: [L("以上各项都没有", "None of these")],
  },

  // ---------------- Interpretability ----------------
  {
    id: "C12",
    zh: "结果不确定性",
    en: "Uncertainty of results",
    descZh: "论文报告的主要结果是否附有不确定性。",
    descEn: "Do the main results come with uncertainty?",
    s2: [L("主要结果（主指标上的主要比较）附置信区间或统计检验", "Main results (the main comparisons on the primary metric) with confidence intervals or statistical tests")],
    s1: [
      L("主要结果附标准差、范围或多次运行的波动", "Main results with standard deviations, ranges or variation across runs"),
      L("置信区间、统计检验只给了次要结果或部分模型", "Confidence intervals or statistical tests only for secondary results or some models"),
    ],
    s0: [L("只有点估计；或没有任何模型结果", "Point estimates only; or no model results")],
  },
  {
    id: "C13",
    zh: "结果复现信息",
    en: "Reproducibility information",
    descZh: "论文是否写清了重现主要结果（基线、参赛方法或被测模型）所需的设置。",
    descEn: "Does the paper state the settings needed to reproduce its main results (baselines, challenge entries or evaluated models)?",
    s2: [L("关键设置齐全，并报告了随机性控制", "Complete key settings and randomness control")],
    s1: [
      L("只有部分关键设置", "Only some key settings"),
      L("设置齐全，但没有随机性控制", "Complete settings without randomness control"),
      L("挑战赛只有方法描述，没有代码或容器", "A challenge with method descriptions only"),
    ],
    s0: [L("没有关键设置，不论有无随机性控制；或没有任何模型结果", "No key settings, with or without randomness control; or no model results")],
    notes: [
      L("关键设置只看主要结果。训练或微调的模型：超参数（优化器、学习率、训练轮数或批大小）和预处理；LLM 或 VLM：完整提示词、精确模型版本和解码参数；挑战赛：参赛方法的代码或容器。", "Key settings, main results only. Trained or fine-tuned models: hyperparameters (optimizer, learning rate, number of epochs or batch size) and preprocessing. LLMs or VLMs: full prompts, exact model versions and decoding parameters. Challenges: the entries’ code or containers."),
      L("随机性控制：报告了随机种子、重复运行次数或 LLM 的多次运行；或说明评测是确定性的（贪心解码、温度为 0、不涉及训练的固定模型推理）。", "Randomness control: random seeds, the number of repeated runs, or multiple LLM runs reported; or the evaluation is stated to be deterministic (greedy decoding, temperature 0, or inference with a fixed model and no training)."),
      L("发布模型权重不作为满分条件。", "Releasing model weights is not required."),
    ],
  },
  {
    id: "C14",
    zh: "测试数据构成与选样",
    en: "Test set composition and sampling",
    descZh: "论文是否报告了测试集的规模、样本来源和选样方式，并定量描述了与任务相关的构成。",
    descEn: "Does the paper report the test set’s size, where its samples come from and how they were selected, and its task-relevant composition in numbers?",
    s2: [L("三个要素都有", "All three elements")],
    s1: [L("有一到两个要素", "One or two elements")],
    s0: [L("三个要素都没有", "None of the three")],
    notes: [
      L("测试集规模：数量和单位，如 500 名患者、1,200 张图像、3,000 道题。整个数据集都用于评测时，全库规模即为测试集规模；只报告了全库规模、又无法确定哪部分是测试集的，不算。", "Test set size: number and unit (e.g., 500 patients, 1,200 images, 3,000 questions). If the whole dataset is used for evaluation, its size counts; the whole-dataset size alone does not count when the test part cannot be identified."),
      L("样本来源与选样：写明数据从哪里来，并写明纳入或排除条件、时间范围、抽样或筛选方式之一。只写“数据来自某医院”或只写数据集名称的，不算。沿用已有数据集时，写明原数据集，以及本文如何从中选出测试样本的，即算。", "Sample source and selection: where the data come from, plus any of inclusion or exclusion criteria, time range, or sampling or filtering method. “Data from a certain hospital” or a dataset name alone does not count. For a reused dataset, naming it and how the test samples were selected counts."),
      L("与任务相关的定量分布：任务所预测或考查对象的分布，以表格、图或具体数字给出，如类别或阳性比例、病种、严重度、专科、题型、难度、地区。人口学特征不计入。", "Task-relevant quantitative distribution: the distribution of what the task predicts or tests, as a table, figure or numbers, e.g., class or positive rates, diseases, severity, specialties, question types, difficulty, regions. Demographics do not count."),
    ],
  },
  {
    id: "C15",
    zh: "细分结果与稳健性",
    en: "Disaggregated results and robustness",
    descZh: "论文是否告诉读者，模型在哪些情况下会表现变差或出错。",
    descEn: "Does the paper show in which situations models perform worse or fail?",
    s2: [L("做了至少两类分析", "Two or more types of analysis")],
    s1: [L("做了一类分析", "One type of analysis")],
    s0: [L("只有总体结果；或没有任何模型结果", "Overall results only; or no model results")],
    notes: [
      L("分层结果：按亚组、中心、设备、类别、病种、难度或题型，分别报告模型的成绩。", "Stratified results: performance reported separately by subgroup, center, device, class, disease, difficulty or question type."),
      L("稳健性或分布外检验：输入扰动、加噪声、提示词或选项顺序变化；或比较模型在内部测试集与外部、分布外测试集上的成绩差别。", "Robustness or out-of-distribution testing: input perturbations, added noise, changed prompts or option order; or performance on internal test sets compared with external or out-of-distribution ones."),
      L("错误或失败模式分析：对模型的错误做系统的归类或计数，含按严重程度分析。只列举几个失败例子的，不算。", "Error or failure-mode analysis: systematic categorization or counting of model errors, including by severity. A few failure examples do not count."),
      L("只有外部测试集、没有与内部测试集或其他条件对照成绩的，不计入本条，已在 C10 计分。", "An external test set alone, without comparison with an internal test set or other conditions, does not count here; it is scored under C10."),
    ],
  },
  {
    id: "C16",
    zh: "对照与参照",
    en: "Comparators and reference points",
    descZh: "论文是否提供了帮助理解分数的对照结果。",
    descEn: "Does the paper give comparison results that help interpret the scores?",
    s2: [L("评测了至少三种方法，并且至少有一项参照", "Three or more methods and at least one reference point")],
    s1: [
      L("评测了至少三种方法，但没有参照", "Three or more methods but no reference point"),
      L("只评测了一到两种方法，但有参照", "One or two methods with a reference point"),
    ],
    s0: [L("只评测了一到两种方法，并且没有任何参照；或没有任何模型结果", "One or two methods and no reference point; or no model results")],
    notes: [
      L("方法数：同一测试集、同一主指标下评测的方法数。论文写明了这一点的，重跑和引用的结果都算，没有写明的不算。", "Number of methods: methods evaluated under the same protocol (same test set and primary metric). Rerun and cited results count only if the paper states the protocol is the same."),
      L("不同模型各算一种，不同参数规模也分开算；同一模型只换提示词或设置的不重复计；本文方法算一种，其变体和消融不另计；挑战赛按参赛方法计。", "Each model counts once, and different parameter sizes count separately; prompt or setting variants of one model do not; the proposed method counts once, not its variants or ablations; for challenges, count participating methods."),
      L("参照：平凡基线（含“不做处理”的初始值）；人类、临床人员（含读片研究）、商用临床系统或临床指南规则在同一测试集上的表现；标注者之间的一致性。", "Reference points: a trivial baseline (including a “no processing” starting value); performance of humans, clinicians (including reader studies), commercial clinical systems or clinical guideline rules on the same test set; inter-annotator agreement."),
    ],
  },
];

// One-line summary of the full-mark condition, used by the self-checklist.
export const RUBRIC_BRIEF = {
  C1: ["给出下载链接、写明含数据的代码库、申请途径或评测平台", "Download link, repository stated to hold the data, application route or evaluation platform"],
  C2: ["答案公开或有评测平台，并且测试集固定且可定位", "Answers public or behind an evaluation platform; test set fixed and locatable"],
  C3: ["公开评测代码或工具，或评测平台写明了计算细节", "Evaluation code or tool released, or a platform with stated calculation details"],
  C4: ["写明数据许可；含患者数据时另写伦理审批与去标识化", "Data license stated; for patient data, also ethics approval and de-identification"],
  C5: ["有持久存放，并有维护安排", "Persistent storage and a maintenance arrangement"],
  C6: ["答案来自可靠来源（病理、测量、医学专业人员、权威考试等）", "Answers from a reliable source (pathology, measurement, medical professionals, authoritative exams, …)"],
  C7: ["参考标准的误差经过控制或评估（如双人标注并报告一致性）", "Reference standard errors controlled or assessed (e.g., two annotators with reported agreement)"],
  C8: ["医学专业人员编写、标注或核验了大部分测试内容", "Medical professionals wrote, annotated or verified most of the test content"],
  C9: ["评分方法适合任务；开放输出的评分经专家验证", "Scoring suits the task; scoring of open outputs validated against experts"],
  C10: ["测试数据与训练数据隔离，或做了写清楚的重叠检查", "Test data isolated from training data, or a clearly described overlap check"],
  C11: ["有分数反映临床用途的直接证据", "Direct evidence that scores reflect the claimed clinical use"],
  C12: ["主要结果附置信区间或统计检验", "Main results with confidence intervals or statistical tests"],
  C13: ["关键设置齐全，并报告了随机性控制", "Complete key settings and randomness control"],
  C14: ["写明测试集规模、来源与选样、与任务相关的分布", "Test set size, sample source and selection, and task-relevant distribution reported"],
  C15: ["做了至少两类：分层结果、稳健性检验、错误分析", "At least two of: stratified results, robustness testing, error analysis"],
  C16: ["至少三种方法，并有参照", "Three or more methods and a reference point"],
};

// Flags are worked out by program, outside the scoring form, and do not enter the total.
export const AUDIT_FLAGS = {
  not_obtainable: ["不可获取", "Not obtainable"],
  not_evaluable: ["无法评测", "Not evaluable"],
  snapshot_unavailable: ["快照日不可用", "Unavailable at snapshot"],
  saturated: ["发表时已接近满分", "Near ceiling at publication"],
};

// Flags that keep a benchmark out of every recommendation shortlist.
export const SHORTLIST_BLOCKING_FLAGS = ["not_obtainable", "not_evaluable", "snapshot_unavailable"];

// Evidence status answers one question for scores below 2: did the paper report what the next level needs?
// C11, C12, C15 and C16 carry none (there, "not reported" simply means "not done").
export const EVIDENCE_STATUS = {
  reported: ["写了", "Reported"],
  not_reported: ["没写", "Not reported"],
};
export const EVIDENCE_STATUS_FULL = ["明确报告", "Fully reported"]; // score 2
export const NO_STATUS_CRITERIA = ["C11", "C12", "C15", "C16"];
