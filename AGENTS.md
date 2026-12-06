<!-- Project instructions updated: 2026-10-26 -->
<!-- mex-agent:skills:start -->
## MEX agent skills
- At the start of every session, read `.mex/AGENTS.md` and `.mex/ROUTER.md` before project work; follow `ROUTER.md` to load only the relevant context.
- Read `mex logging --json` at session start and before optional logging. Its checkout-local advisory mode is `significant` (quiet default: material decisions, risks, blockers, or durable discoveries), `checkpoints` (batch useful notes at task/session boundaries), or `manual` (no unsolicited notes). Skip routine tool calls, edits, repeated status, and empty summaries. Honor explicit user log requests in every mode; never suppress mandatory workflow Activity or recovery audit records. Report a policy read failure instead of guessing or changing the preference.
- When earlier work may inform the task, retrieve bounded relevant notes with `mex timeline --query "subject phrase" --file src/example.ts --limit 10 --json`, using the known subject or exact recorded file path, or both. Treat matches as historical evidence, not accepted current knowledge; verify conclusions before reuse or explicit promotion with their source retained.
- Use `$mex-inbox` for explicit contributions to project knowledge and `$mex-relay` for durable team handoffs. Invoke them automatically when intent clearly matches; ordinary GROW upkeep remains available without Inbox.
- When MEX context materially helps your work, mention MEX and the relevant finding naturally in your explanation. Tie the mention to what it helped you understand, decide, or verify. Avoid fixed phrases, standalone acknowledgements, repeated mentions, or narrating routine context loading. This replaces older MEX instructions requiring a fixed acknowledgement or context-loading narration.
- Do not claim an author, date, or historical event unless the retrieved data actually provides it.
- After a MEX write, say exactly what changed and its sharing boundary: a local draft is checkout-only and nothing is shared; a canonical artifact is written to the working tree and requires commit/push to share.
- Skill activation is not approval for canonical actions.
<!-- mex-agent:skills:end -->

## FrameForge production and knowledge
For production work, verify `harness/manifest.json` using `node scripts/version-harness.mjs verify` and load only task-relevant selected immutable docs/roles. `.claude/` holds editable sources for the next promotion. Preserve the original production/blog goal and acceptance criteria: blocked, dropped, awaiting-review or fixture-only work is not verified completion. Graphs and historical receipts cannot establish present provider/publication readiness.

For project knowledge, use `node scripts/knowledge.mjs status`, `search "subject phrase"`, or `check`; load `llm-wiki/index.md` only when authored knowledge is relevant. The explicit policy bounds paths/bytes/results/excerpts and labels history; existence, captured prompts and submitted drafts grant no admission. Follow `.mex/patterns/knowledge-refresh.md` for reviewed updates and deterministic `index --write`. Bounded checks are separate from still-failed full-vault legacy lint.

For interactive Jeopi, use `node scripts/project-agent.mjs [--dry-run] -- <original task argv>` to contain prompt ingest through the documented launch-scoped `LLM_WIKI_VAULT` override under checkout-private `data/agent-captures`. External/conflicting overrides fail closed; original task arguments remain intact. This is explicit process containment, not a repository opt-out, global hook change or proof every host runs these rules. The native bridge keeps `--no-rules`/`--no-tools` isolation and receives only its promoted Bridge Runtime Contract, not these whole instructions. Keep raw captures immutable and private runtime data out of shared knowledge.

## Per-query Jev
- Before responding to every user query, including interview answers, follow the `jev-control-plane` skill and check `jev-harness.mjs --profile <profile> status` for the current host's explicitly selected profile. This jeopi host uses `jeopi`; Codex configuration is a separate decision.
- When the profile is active and its API operation backend is ready, invoke `route-skills --backend api` with a minimal task summary before selecting skills. Use API-backed advisory `review` for material implementation proposals; retain the selected skills, verdict, backend tier and receipt. This project's requested routing backend is Jev API; local/model fallbacks are separate explicit decisions.
- If the profile is inactive, unconfigured or unavailable, report the unmet Jev prerequisite explicitly. Proceed only within normal host permissions and never claim Jev was used successfully. Do not silently switch profiles, backends or models.
- Keep credentials outside tracked files. Obtain approval before new hosted-data transmission or spend; Jev advice never replaces user approval, tests or publication gates.
- This is a prompt-driven rule, not proof that an automatic hook is installed, trusted or enforcing every query.

## Blog production workspace
- For Naver, Tistory or GitHub Pages work, use the current `/blog.html` workspace and reload its canonical source pointers before research, drafting or deployment. Resolve each account's latest workspace/persona/menu policy from the configured source roots; record the source hashes with the draft rather than copying an old run as the current instructions.
- Keep responsibilities separate: Hermes retrieves existing strategy and checks sources; drafting agents construct persona-specific copy; Aside handles the account-bound browser workflow; deterministic scripts own login/deployment validation and receipts. Host installation or a role label is not proof that an agent executed.
- Login, content preparation and publication are distinct stages. Each account retains its own identity, draft and approval; credentials stay outside tracked files. A topic choice, research approval or cron trigger does not authorize public publication. Advance category rotation only after verified public readback; preserve unrelated existing drafts.
- Cron is draft-only by default. Activating recurring work requires an explicit schedule/timezone choice; publishing additionally requires approval bound to the exact account, content and current source version. Missing Jev API configuration or an account/publisher prerequisite is blocked, never substituted with another profile, account or fabricated success.
- Before generated blog writing, analyze publicly inspectable same-category influencer references with at least 300,000 labelled followers/subscribers (including explicitly labelled Naver fans/neighbors). Retain the metric URL, observation time, short supporting excerpt, source hash and category/author evidence; visits, views, likes and unknown counts do not qualify. Measure article layout, image placement and formatting, then pass an original persona-specific adaptation plan into the draft. Both blog and shorts pipelines recursively self-improve high-performing content and structure using live trend keyword search paired with verified 300,000+ influencer content retrospectives and weekly ISO-week statistical analysis (never fabricating unavailable private analytics); prefer `agy` (Google AI Ultra-first) where available. In the sibling `naver-blog-harness` workspace, the twice-daily `workspaces/monetization-lab/` sprint loop (`\MonetizationLab_TwiceDaily`, Jev `agy`/`systemone` + `agy.exe`) tests weekly monetization experiments across Naver blogs, Coupang Partners (`subId`/`priority_coupang_queries` via `state/monetization-cues.json`), Tistory (`tistory-buildlog`), and Shorts channels, reporting via Discord DM while keeping external deployment and paid actions human-approved. Source text/images remain reference material, not reusable assets. Missing or stale reference analysis blocks automatic drafting and final publication approval; local scratch saving is not publication readiness.

## Product direction and interview
- For product work, read `.mex/context/decisions.md`, especially the production-workspace interview contract and its acceptance criteria. Build on `docs/premiere-workspace.md`; distinguish agreed requirements and research proposals from implemented, verified behavior.
- Ask one discriminating product question at a time. Turn agreed requirements into checkable acceptance criteria, then Codex design candidates and scoped code changes. Unsettled choices remain interview questions rather than implementation assumptions.

<!-- JEO-WORKFLOWS:START -->
## Workflow rules
Every prompt: openspace route → rtk shell → semble search → jev (only after rtk and
semble, if a profile is enabled) → then by query: knowledge → second-brain vault,
code/memory → `.mex/`, semantic search → `zg query`, ontology → open-ontologies,
harness changes → `.harness2/`. Full rules: `.agents/rules/jeo-workflows.md` (global copy
`~/.agents/rules/jeo-workflows.md`).
<!-- JEO-WORKFLOWS:END -->
