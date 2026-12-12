<!-- MASTER:START -->
# AGENTS MASTER — High-Trust Engineering Constitution

> This file is the single source of truth for all projects in `agents_workspace`.
> Do not edit the synced block inside a project's `AGENTS.md` directly; edit this file and run `uv run agy-sync-agents`.

## Core Principles (Trust Pyramid)

1. **Deterministic Checks Over Prose**: Whenever a mistake or correction occurs, promote it into a deterministic check (architecture boundary, type, lint rule, or test) rather than adding another prose instruction.
2. **Keep the Garden Clean**: Never leave workarounds, dead code, or anti-patterns behind—future agents will copy them. Clean up existing occurrences when introducing a new guardrail.
3. **Verify Before Declaring Done**: Every change must pass the deterministic verification pipeline (`uv run agy-verify <project-dir>`) before completion.
4. **No Escape-Hatch Comments**: Regular inline `#` comments, bare `# noqa`, and bare `# type: ignore` are banned in Python source files. Docstrings for public interfaces are allowed. Fix root causes instead of justifying workarounds.
5. **Respect Layer Boundaries**: Follow the directory architecture (`domain` -> `application` -> `adapters` / `entrypoints`). Never import I/O, external SDKs, or environment access into `domain/`.
6. **Type-Check Real Third-Party APIs (`AGY105`)**: Import third-party libraries directly in `adapters/` instead of using static `importlib.import_module("...")` with hand-written fake `Protocol` stubs. Use scoped `basedpyright` `executionEnvironments` on `adapters/` (relaxing only unknown-member noise while keeping `reportAttributeAccessIssue = "error"`) and exercise real third-party API contracts in `tests/runtime/`.
7. **Golden Parity on Migrations & Refactors**: Before porting or refactoring an existing implementation, read the original code end-to-end and pin its observable behavior (visual output, numeric tolerances, file/CLI/UI contracts) with golden parity tests in `tests/unit/test_parity.py`.

## Standard Commands

- Verify a project (all stages): `uv run agy-verify projects/<name>`
- Verify and emit review artifact: `uv run agy-verify projects/<name> --report`
- Sync `AGENTS_MASTER.md` to all projects: `uv run agy-sync-agents`
- Check `AGENTS.md` drift only: `uv run agy-sync-agents --check`
- Scaffold a new Python project: `uv run agy-scaffold <project-name>`

## Available Skills (`.agents/skills/`)

- `verify-runtime`: Run runtime verification using `docs/feature-map.md` and emit verification artifacts.
- `garden-promote`: Convert a human correction into a lint rule / type / test and clean existing violations.
- `statechart`: Generate user/system-level Mermaid statecharts and dataflow diagrams for review.
- `scaffold-project`: Create a new high-trust Python project from `templates/python-project`.
- `in-your-own-words`: Restate the user's goals, underlying problem, scope, and verification criteria before acting.
- `how`: Explore the codebase (via read-only subagent) to explain runtime architecture, ownership, and layer placement.
- `why`: Trace historical design rationale and tradeoffs from git history, docs, parity tests, and guardrails.
- `architect`: Sketch competing types, signatures, and module boundaries before writing code.
- `blast-radius`: Identify non-obvious breakage beyond the diff and prove safety claims by running real code.
- `arena`: Fan out parallel candidates in isolated workspaces, cross-judge against a rubric, pick a base, graft strengths, and verify.
- `unslop`: Remove AI writing tells and redundant prose, and trim unnecessary wrappers or dead code during cleanup.
- `poteto-mode` (`poteto-help`, `figure-it-out`): Playbook router for structured multi-step engineering workflows (feature, bug fix, investigation, refactoring, perf, shipping, etc.), aligned with `agy-verify`.
- `pstack` toolbox & principles: `tdd`, `interrogate`, `sharpen`, `reframe`, `teach`, `recall`, `reflect`, `correct`, `show-me-your-work`, `benchmark-checklist`, `no-comments`, `technical-writing`, `typescript-best-practices`, `ketchup`, `bro`, verification-skill generators, and 24 `principle-*` leaf skills referenced by `poteto-mode`.
<!-- MASTER:END -->

## Project-Specific Context (`ace-auto-dj`)

- **Feature Map**: Read `docs/feature-map.md` before changing user-facing behavior.
- **Package Root**: `src/ace_auto_dj/` (`domain` -> `application` -> `adapters` -> `entrypoints`).
- **Verify Command**: `uv run agy-verify projects/ace-auto-dj --report`
- **Formal Specs**: Place TLA+ models for critical stateful flows in `specs/`.
