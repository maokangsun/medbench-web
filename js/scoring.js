// Transparent scoring & recommendation engine for MedBench Atlas

export function computeHumanStats(reviews, includeDemo = true) {
  const list = (reviews || []).filter(r => includeDemo || !r.is_demo);
  if (!list.length) {
    return {
      score: null,
      count: 0,
      clinicianCount: 0,
      hasOnlyDemo: false,
      aspects: null,
      list: [],
    };
  }
  let sumOverall = 0;
  let sumC = 0, sumT = 0, sumU = 0, sumD = 0;
  let clinCount = 0;
  let allDemo = true;
  for (const r of list) {
    const sc = r.scores || {};
    const c = Number(sc.clinical ?? 3);
    const t = Number(sc.trust ?? 3);
    const u = Number(sc.usability ?? 3);
    const d = Number(sc.discrimination ?? 3);
    const ov = typeof r.overall === "number" ? r.overall : 20 * (c + t + u + d) / 4;
    sumOverall += ov;
    sumC += c; sumT += t; sumU += u; sumD += d;
    if ((r.role || "").toLowerCase().includes("clinician") || (r.role || "").includes("医生")) {
      clinCount += 1;
    }
    if (!r.is_demo) allDemo = false;
  }
  const n = list.length;
  return {
    score: Math.round((sumOverall / n) * 10) / 10,
    count: n,
    clinicianCount: clinCount,
    hasOnlyDemo: allDemo,
    aspects: {
      clinical: Math.round((sumC / n) * 10) / 10,
      trust: Math.round((sumT / n) * 10) / 10,
      usability: Math.round((sumU / n) * 10) / 10,
      discrimination: Math.round((sumD / n) * 10) / 10,
    },
    list,
  };
}

export function normalizeWeights(raw) {
  const sum = raw.llm + raw.human + raw.cit;
  if (sum <= 0) return { llm: 0.45, human: 0.35, cit: 0.20, pct: { llm: 45, human: 35, cit: 20 } };
  const llm = raw.llm / sum;
  const human = raw.human / sum;
  const cit = raw.cit / sum;
  const pL = Math.round(llm * 100);
  const pH = Math.round(human * 100);
  const pC = Math.max(0, 100 - pL - pH);
  return { llm, human, cit, pct: { llm: pL, human: pH, cit: pC } };
}

/**
 * Compute transparent Total Score (0-100) + coverage status:
 * - "full": has LLM Audit Score + Human Score + Citation Score
 * - "audited": has LLM Audit Score + Citation Score (no Human reviews yet)
 * - "community_only": pending LLM audit, has Human Score + Citation Score
 * - "catalog_only": pending LLM audit & unrated (preliminary citation-only index)
 */
export function computeTotalScore(item, humanStats, weights) {
  const L = typeof item.llm_score === "number" ? item.llm_score : null;
  const H = typeof humanStats.score === "number" ? humanStats.score : null;
  const C = typeof item.citation_score === "number" ? item.citation_score : 0;

  const wL = weights.llm;
  const wH = weights.human;
  const wC = weights.cit;

  if (L !== null && H !== null) {
    const total = wL * L + wH * H + wC * C;
    return { total: Math.round(total * 10) / 10, coverage: "full" };
  }
  if (L !== null && H === null) {
    const denom = wL + wC || 1;
    const blend = (wL * L + wC * C) / denom;
    // Slight completeness adjustment (0.94) so unrated items don't beat equivalently audited + well-rated peers
    return { total: Math.round(blend * 0.94 * 10) / 10, coverage: "audited" };
  }
  if (L === null && H !== null) {
    const denom = wH + wC || 1;
    const blend = (wH * H + wC * C) / denom;
    // Pending audit cap factor (0.86) so unaudited items stay transparent vs audited ones
    return { total: Math.round(blend * 0.86 * 10) / 10, coverage: "community_only" };
  }
  // Catalog-only (no LLM audit yet, no human rating yet) -> citation index scaled conservatively
  return { total: Math.round(C * 0.62 * 10) / 10, coverage: "catalog_only" };
}

export function buildRecommendationReasons(item, humanStats, lang = "zh") {
  const reasons = [];
  const hl = item.highlights || [];
  const map = {
    clinician_full:    { zh: "全量临床核验 RS1=2", en: "Full Clinician Check" },
    multi_annotator:   { zh: "多人独立标注 RS3=2", en: "Multi-Rater" },
    agreement_stat:    { zh: "一致性统计 RS5=2", en: "Agreement Reported" },
    clinical_baseline: { zh: "临床基线 CV2=2", en: "Clinician Baseline" },
    leakage_guard:     { zh: "防泄漏划分 EV1=2", en: "Leakage-Safe Split" },
    external_val:      { zh: "独立外部验证 EV2=2", en: "External Validation" },
    open_data:         { zh: "数据公开 TR1=2", en: "Open Data" },
    eval_code:         { zh: "评测代码 TR2=2", en: "Eval Code" },
  };
  for (const k of hl) {
    if (map[k] && reasons.length < 3) {
      reasons.push({ text: map[k][lang], positive: true });
    }
  }
  if (item.citations >= 300 && reasons.length < 4) {
    reasons.push({ text: lang === "zh" ? `高引里程碑 (${item.citations})` : `High-Cited (${item.citations})`, positive: false });
  } else if (item.cpm >= 8 && reasons.length < 4) {
    reasons.push({ text: lang === "zh" ? `引用飙升 (${item.cpm}/月)` : `Fast Rising (${item.cpm}/mo)`, positive: false });
  }
  if (humanStats.score !== null && humanStats.score >= 80 && reasons.length < 4) {
    reasons.push({
      text: lang === "zh" ? `社区高口碑 (${humanStats.score})` : `Top Rated (${humanStats.score})`,
      positive: true,
    });
  }
  if (item.items_released && !hl.includes("open_data") && reasons.length < 4) {
    reasons.push({ text: lang === "zh" ? "数据已发布" : "Data Released", positive: false });
  }
  return reasons.slice(0, 4);
}

export function pickTopRecommendations(enrichedItems, auditedFirst = true) {
  if (!enrichedItems.length) return [];
  const audited = enrichedItems.filter(x => x.llm_score !== null);
  const pool = auditedFirst && audited.length >= 3 ? audited : enrichedItems;
  const sorted = [...pool].sort((a, b) => {
    if (auditedFirst) {
      const aAud = a.llm_score !== null ? 1 : 0;
      const bAud = b.llm_score !== null ? 1 : 0;
      if (aAud !== bAud) return bAud - aAud;
    }
    return (b._total - a._total) || (b.citations - a.citations);
  });
  return sorted.slice(0, 3);
}
