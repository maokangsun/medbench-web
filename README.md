# MedBench Atlas

**[Open the site](https://maokangsun.github.io/medbench-web/)** · [中文说明](README.zh-CN.md)

MedBench Atlas helps you choose a medical AI benchmark. It lists 2,319 papers that first became public between December 2022 and October 2026, from top conferences, journals and highly cited preprints, and lets you search, compare and rate them.

> **Beta.** The LLM audit has not been run yet, so audit scores are empty. Until it is, the ranking rests on citations and on the human ratings submitted so far.

## What you can do

- **Find a benchmark.** Search by name, title, venue or task. Filter by research direction, venue type and imaging domain, and sort by score, citations or date.
- **Set your own ranking.** The total score combines the LLM audit, human ratings and citations. Move the sliders to change their weights.
- **Compare.** Put 2–3 benchmarks side by side.
- **Take it with you.** Export the current list as CSV or BibTeX.
- **Rate a benchmark.** Sign in with GitHub and score it on 16 criteria.
- **Add a missing paper.** Paste a DOI or arXiv ID. The site fills in the details and checks for duplicates.

The site is in English and Chinese. Use the button at the top right to switch.

## Research directions

| Direction | Papers |
|---|---:|
| Medical Imaging | 812 |
| Text & Language | 787 |
| Vision-Language | 337 |
| Signals & Audio | 154 |
| Medical Video | 132 |
| Structured Clinical Data | 73 |
| Other | 24 |

## How the scores work

Each benchmark is scored 0, 1 or 2 on 16 criteria in three groups:

| Group | Question | Criteria |
|---|---|---|
| Usability | Can I get it, run it, and use it legally over time? | C1–C5 |
| Trustworthiness | Can the answers, the scoring and the test design be trusted? | C6–C11 |
| Interpretability | Can the published results be understood and compared? | C12–C16 |

A group score is a percentage, and the overall score is the mean of the three groups. The human score is the mean of all public ratings. The full rules are on the site under **Audit Rubric**.

Citation counts come from OpenAlex and Semantic Scholar; the larger of the two is shown. They are updated every Monday.

## Rating a benchmark

1. Sign in with GitHub and open a benchmark.
2. Choose **Start rating**, then enter your name and role.
3. Score the 16 criteria. Follow-up questions appear only when they are needed.
4. Submit. You can change or delete your rating later under **My Contributions**.

Unfinished ratings are saved in your browser only. To continue one, use the same browser on the same device.

**What others can see:** the name and role you enter, your scores, whether you recommend the benchmark, and your main concern if you wrote one. Your GitHub username is visible only to you and the site administrators.

## Data files

| File | Content |
|---|---|
| [`data/catalog.json`](data/catalog.json) | The paper list, with citation counts as of 2026-11-28 |
| [`data/citations_live.json`](data/citations_live.json) | Citation counts from the latest weekly update |
| [`data/citation_ids.json`](data/citation_ids.json) | OpenAlex and Semantic Scholar record IDs |
| [`data/audits.json`](data/audits.json) | LLM audit records (empty for now) |

Papers added through the site and human ratings are kept in a database, not in this repository.

## Citing

Copy the BibTeX entry from **Cite MedBench Atlas** at the bottom of the site's front page. Please also cite the original papers of the benchmarks you use.

## Found a mistake?

[Open an issue](https://github.com/maokangsun/medbench-web/issues) with the benchmark's name and what should be corrected.
