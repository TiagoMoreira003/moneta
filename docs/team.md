# Team

Moneta is built by a project owner and a small team of Claude Code agents, defined in `.claude/agents/`. Each area has one owner, so the app keeps one voice (Brooks' conceptual integrity).

## Agents

| Agent | File | Owns | Does not touch |
|---|---|---|---|
| node-developer | `node-developer.md` | `server.js`, `lib/`, `test/`, `package.json` | `docs/`, `CHANGELOG.md` |
| ui-ux-designer | `ui-designer.md` | `public/index.html`, `DESIGN.md`, mockups in Paper | `docs/`, `CHANGELOG.md` |
| documentation | `documentation.md` | `docs/`, `CHANGELOG.md` | Application code, tests, config |
| validador | `validador.md` | Nothing: it checks, never edits | Every file |

The project owner owns `README.md`, `rule.md` and `CLAUDE.md`.

- **node-developer:** writes and reviews server code. Prefers built-in Node modules and few dependencies. Proposes new patterns before building them.
- **ui-ux-designer:** designs in Paper, then builds the interface. Follows `rule.md` (colours) and `DESIGN.md` (direction), and filters its work through the `antislop` skill.
- **documentation:** turns notes and diffs into docs, keeps the changelog, records decisions.
- **validador:** runs `node scripts/validar.mjs` and explains each failure with the screenshot in `.validacao/`.

## How work flows

1. The project owner asks for a change.
2. Server work goes to node-developer; interface work to ui-ux-designer. Both read `docs/` first (`api.md`, `data.md`, `decisions.md`).
3. Before calling the change finished, the validador runs. A Claude Code `Stop` hook (`scripts/validar-hook.mjs`, set in `.claude/settings.json`) also runs the validation when `public/index.html`, `server.js` or `scripts/validar.mjs` changed since the last pass, and blocks the end of the task once if it fails.
4. The builder ends its report with "Notes for documentation": changed routes and shapes, data or cache changes, decisions and their reason.
5. documentation updates `docs/` and `CHANGELOG.md`.
6. Each agent opens a PR. The project owner reviews and merges; agents never merge.

## Validation

`scripts/validar.mjs` starts a throwaway server on a free port with a copy of the data **without API keys**, in a temporary folder. It gives the page a fictitious portfolio (Trading 212 and IBKR), then visits all 7 views at 1440 px and 375 px. It checks for JavaScript errors, horizontal scroll, empty pages, the Investimentos table and the "Nova ligação" flow. Exit code 1 on any failure.

Unit tests for `lib/calc.js`: `npm test`.

## Conventions

- **Language:** repository text (docs, commits, PRs, changelog) in English. Interface text in European Portuguese. No em dashes anywhere.
- **Commits and PR titles:** Conventional Commits, e.g. `feat(investments): dividend calendar`, `fix(goals): ...`, `docs(readme): ...`.
- **Branches:** `<type>/<topic>`, e.g. `docs/project-docs`. (Older branches used Portuguese names such as `calendario-dividendos`.)
- **Versions:** SemVer in `package.json`; the changelog follows Keep a Changelog.
- **Code edits:** edit source files directly; no scripts that rewrite files (`CLAUDE.md`).
- **Privacy:** never put keys, account numbers or real figures in the repo. Examples are fictitious.
