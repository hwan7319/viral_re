# Category Engine — Phase 0 Baseline

## Decision

The category engine must be source-agnostic. A scraper only normalizes a source into the common campaign contract; it must not contain product-category decisions. The engine receives `title`, `description`, `mission`, `sourceCategory`, `platform`, `location`, and recruitment type, then produces a primary category, parent category, tags, evidence, score, and confidence.

## Taxonomy contract

`category` remains the single primary **leaf or safe parent** used by exact filters. Parent keys are `food`, `beauty`, `travel`, `life`, and `etc`; leaf keys remain the existing UI keys. A broad source value must resolve to its parent (`맛집 → food`), never to a guessed leaf (`한식`). `food-restaurant` is a neutral restaurant leaf and its UI label must be changed from `한식/맛집` to `음식점` during Phase 2.

Tags are multi-value search aids, not filters that overwrite `category`. For example, an `food-cafe` campaign may carry `반려동물동반`, while its primary category remains cafe.

## Common scraper input contract

Every current and future source must emit the following normalized fields before classification:

| Field | Required | Notes |
| --- | --- | --- |
| `title` | yes | Source-authored campaign title |
| `description` | yes | Published benefit; empty when unavailable |
| `mission` | no | Published guideline only |
| `sourceCategory` | no | Preserve verbatim source taxonomy |
| `platform`, `location`, `recruitmentType` | no | Normalized independently from category |

## Baseline (2026-11-30 KST)

Active-data audit identified the largest unclassified pools: 강남맛집 2,200/6,478, 리뷰노트 780/3,110, 리뷰플레이스 394/1,008, 링블 203/421, 디너의여왕 122/479, 파블로 81/210, 체험인 48/171. This is a comparison baseline, not an acceptance target: `기타` remains valid when evidence is absent.

## Safe migration plan

1. Add parallel fields: `categoryParent`, `categoryTags`, `categoryScore`, `categoryReasons`, and `categoryEngineVersion`.
2. Run the new engine in shadow mode. Do not change the user-visible `category`.
3. Compare old/new distribution by source, category, confidence, and a stratified manual QA sample.
4. Promote only high-confidence changes and safe-parent fallbacks. Preserve the old category for one release cycle.
5. Roll back by reading the existing `category` field; no destructive rewrite is permitted during rollout.

## Quality gates

- No source-specific branch inside the category engine.
- A specific source category always wins over a broad text match.
- A score tie or low confidence falls back to a parent category, then `etc`.
- New rules require regression fixtures for a positive match, a conflicting match, and an exclusion case.
- Rollout is blocked if the QA sample shows a category regression or if a source's `etc` reduction is achieved mainly through low-confidence leaf guesses.
