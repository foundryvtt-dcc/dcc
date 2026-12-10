# CLAUDE.md

Quick reference for Claude Code working with the DCC system for FoundryVTT.

## Quick Commands

| Command | Description |
|---------|-------------|
| `pnpm test` | Run all tests (unit + integration) |
| `pnpm run test:unit` | Run unit tests only (mocked Foundry) |
| `pnpm run test:integration` | Run integration tests only (real Foundry) |
| `pnpm run setup:foundry` | Setup Foundry for integration tests |
| `pnpm run e2e:env <up\|status\|reset\|down\|destroy\|test>` | Isolated per-worktree Foundry server for E2E (#893) |
| `pnpm run work:<start\|list\|sync\|finish>` | Parallel-issue workflow: issue → worktree + env + Claude session (#893) |
| `pnpm run format` | Format code (ESLint with neostandard + StyleLint) |
| `pnpm run todb` | Compile JSON → LevelDB packs (Foundry must be shut down) |
| `pnpm run tojson` | Extract LevelDB → JSON packs |
| `npm run todb` / `npm run tojson` in a content module | Same, for that module's packs: they call this checkout's `scripts/content-module/packs.mjs` ([Content Modules](docs/dev/CONTENT_MODULES.md)) |
| `pnpm run compare-lang` | Check translation coverage |

## Critical Rules

- **Rules automation tiers**: Before automating a game rule (especially one
  that links several rolls or depends on combat context), follow
  [docs/dev/RULES_AUTOMATION.md](docs/dev/RULES_AUTOMATION.md): note by
  default, offer a button when inferred, decide automatically only when the
  context is certain
- **Plain CSS, no build step**: `styles/*.css` is native nested CSS loaded
  directly. A new stylesheet must be added to `system.json`'s `styles` array
  (layer `system`) — order matters, later files win specificity ties
- **i18n required**: All user text must use `game.i18n.localize()`
- **Translate new keys**: When adding to language files, translate them
- **Tests must pass**: All PRs require passing tests
- **Update tests *with* the code**:
  Any behavior change must update the affected **unit tests** *and* the
  **`browser-tests/e2e/` Playwright specs** in the *same* change. Never leave a
  spec asserting the old behavior. Concretely, before you consider a change
  done: `grep` `browser-tests/e2e/` (and `module/**/__tests__/`) for assertions
  on the output you changed — old DOM classes/text, button selectors, chat-card
  shape, flags, roll formulas — and rewrite them to the new contract. Changing
  a chat card, roll, sheet, data model, or any user-visible output without
  checking the specs is almost always a sign you missed one. The full E2E
  suite is slow, so it's fine to run only the affected spec(s) while
  iterating, but run the **full `browser-tests/e2e` suite before pushing**
  anything that touches the attack / card / roll / sheet paths.
- **Keep new tests proportionate**: A fix gets one regression test at the
  cheapest layer that can see the bug (unit → integration → E2E). Add E2E
  only for bugs that need live Foundry to show up, and extend an existing
  spec before building new scene/actor setup. No variant loops over the same
  code path, no fixed sleeps. See
  [Keep tests proportionate](docs/dev/TESTING.md#keep-tests-proportionate).
- **FoundryVTT v14**: Target version (v14-only, ApplicationV2 API)
- **Check dependent modules**: Before PRs, verify no breakage in `../../modules/dcc-qol`, `../../modules/xcc`, `../../modules/mcc-classes`, `../../modules/dcc-crawl-classes`

## Working with dcc-core-lib

We own **`@moonloch/dcc-core-lib`** (scoped npm name — the unscoped
`dcc-core-lib` is **not** published; never `pnpm add dcc-core-lib`).
The upstream library is at `/Users/timlwhite/WebstormProjects/dcc-core-lib`,
GitHub repo `moonloch/dcc-core-lib`, vendored into this repo at
`module/vendor/dcc-core-lib/`. When a doc or path uses the bare
`dcc-core-lib` token (vendor directory, repo identifier), it's referring
to one of those local identifiers — the npm package is always the scoped
form.

The lib repo is **public** and contains no DCC RPG book text. Keep it
that way in any lib PR: no rules prose, table text or official values in
code, comments, tests or fixtures. Cite a rule by table and page instead.
The lib's `CONTRIBUTING.md`, including its LLM contribution policy,
applies to lib PRs.

**API reference:** `module/vendor/dcc-core-lib/dcc-core-lib.d.ts` is the
lib's whole public surface, with doc comments, in one file. Read it
before grepping the vendored JS. Per-module docs live in the lib repo
under `docs/api/`.

When investigating roll/check/save/combat behavior and the bug appears
to be in the lib (not just an adapter translation issue):

- **Fix it in dcc-core-lib.** Open a PR against `moonloch/dcc-core-lib`
  with the fix + a regression test. Do not paper over lib bugs with
  adapter-side compensation as a permanent solution. (Short-lived
  workarounds in the adapter are OK while the lib PR is in flight,
  but the workaround must be removed once the fix lands.)
- After the lib fix merges, follow the `sync-core-lib` skill for the
  vendor sync procedure and post-sync adapter cleanup.

## Standing authorizations

These override the default "never commit/push without being asked"
rule. They apply only to the scoped context described.

- **Commit and push on any non-`main` branch without asking.** On any
  branch other than `main`, when a unit of work is complete and the fast
  Vitest suite (`pnpm test`) is green, **commit** locally and
  `git push origin <branch>` without asking. This covers feature / fix
  branches, merges of `main` into them, and similar work. Use
  conventional-commit messages matching the branch's existing history.
  For changes touching the core attack / sheet / chat paths, prefer
  running the full Playwright E2E suite before pushing, and say so if you
  pushed without it. Still pause and ask if: `pnpm test` is failing,
  `git status` shows unexpected untracked files, the pre-commit hook
  rewrites code in ways that should be reviewed, or the work is
  incomplete.
- **Never commit or push directly to `main` without being asked.** The
  default rule still applies to `main`: branch first, and only push to
  `main` (or open a PR into it) when explicitly told to.

- **Never publish or promote a GitHub release.** The `Create GitHub
  Release` workflow (triggered by a `version.txt` bump landing on `main`)
  **always** produces a *draft*, and the maintainer publishes it manually
  — publishing is what fires the `release: published` workflows that push
  the version to Foundry's registry. Do **not** run
  `gh release edit --draft=false`, mark a release latest, or otherwise
  promote/publish a release unless the maintainer **explicitly** tells you
  to in that session. Default: stop at the draft and hand off. See
  `docs/dev/RELEASE_PROCESS.md` and the `/release` skill.

- **The `version.txt` bump is always its own commit on `main`, never part
  of a feature PR.** PRs are squash-merged, so an in-PR bump gets folded
  into the feature commit — and `foundry-release-action` excludes the
  bump-carrying commit when generating release notes, so the feature
  vanishes from its own release notes (bit #849 in v0.70.35 and #852 in
  v0.70.37). Do not touch `version.txt` on a feature branch; bump it in a
  standalone `Update version.txt` commit on `main` at release time (the
  `/release` flow).

## Project Claude skills

All project skills live in `.claude/skills/<name>/SKILL.md` (there is no
`.claude/commands/` directory — `/pr` moved to a skill in #925).

| Skill | Use |
|-------|-----|
| `/pr` | Open or update a PR: branch verify, i18n sync, checks, E2E gate, dependent-module check, commit, push, review, auto-fix. No version bump. |
| `/release` | Merge, bump `version.txt` on `main` as its own commit, and hand off the draft release. |
| `/sync-core-lib` | Sync `module/vendor/dcc-core-lib/` after an upstream lib PR merges, then remove temporary adapter workarounds. |
| `/needanything` | Read-only sweep of what's waiting on a human: PRs, issues awaiting a reply, release state, red jobs on main, lib sync, sibling modules, local branches/worktrees. Reports and offers; never merges, publishes or pushes. |

## Documentation

### Developer Guides
- [Architecture](docs/dev/ARCHITECTURE.md) - System structure, classes, data model
- [Extension API](docs/dev/EXTENSION_API.md) - Stable / internal / dead extension surface
- [Development](docs/dev/DEVELOPMENT.md) - Workflow, commands, code standards
- [Testing](docs/dev/TESTING.md) - Test suite, mocks, coverage
- [Pack Management](docs/dev/PACKS.md) - Compendium JSON/LevelDB workflow
- [Content Modules](docs/dev/CONTENT_MODULES.md) - Script-free adventure / source-book modules: welcome + import manifest flag, shared pack scripts
- [Rules Automation Policy](docs/dev/RULES_AUTOMATION.md) - Note / Offer / Decide tiers for automating rules
- [Internationalization](docs/dev/I18N.md) - Translation system
- [DCC-QOL Integration](docs/dev/DCC_QOL_INTEGRATION.md) - Analysis: folding dcc-qol features into core behind settings
- [Tutorial Video Pipeline](docs/dev/VIDEO_PIPELINE.md) - Design brief: regenerable tutorial shorts from Playwright-driven Foundry + Remotion

### Reference Docs
- [V14](docs/dev/V14.md) - V14 reference: data models, Active Effects V2, API changes
- [V13](docs/dev/V13.md) - ApplicationV2 patterns reference
- [Test Coverage](docs/dev/TEST_COVERAGE.md) - Detailed testing strategy
- [Release Process](docs/dev/RELEASE_PROCESS.md) - How to release
- [Pre-Release Process](docs/dev/PRERELEASE_PROCESS.md) - Foundry-installable test builds off a feature branch (manual, off-`main`)

### User Guides
- [Active Effects](docs/user-guide/Active-Effects.md) - Using effects, attribute keys
- See `docs/user-guide/` for full end-user documentation
