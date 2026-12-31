# Design docs

Short plans for non-trivial changes, kept next to the code they describe. A plan is
documentation, not history: **update it when the implementation diverges**, and note at the
top when the work has shipped.

## Template

```
# <Title>
Goal — one paragraph: what outcome, for whom.
Problem today — what a user or developer experiences now.
Mechanism — the design, naming real files/symbols (prefer symbols over line numbers).
Tests — unit / smoke / e2e plan, and how the ≥ 95% patch coverage bar is met.
Risks and deferred — what is intentionally left out and why.
```

## Index

Plans predating this convention carry no shipped/status note: verify them against the code.

| Doc | Topic |
| --- | --- |
| [clear-cypher-errors-ideas.md](clear-cypher-errors-ideas.md) | Backlog for clearer Cypher error messages |
| [idea-1-did-you-mean-plan.md](idea-1-did-you-mean-plan.md) | "Did you mean…?" suggestions |
| [idea-2-editor-diagnostics-plan.md](idea-2-editor-diagnostics-plan.md) | Inline editor diagnostics and quick fixes |
| [idea-3-ai-fix-plan.md](idea-3-ai-fix-plan.md) | "Fix with AI" and the shared AI completion transport (also used by Optimize) |
| [idea-5-coverage-drift-plan.md](idea-5-coverage-drift-plan.md) | More error hints + drift guard against a real FalkorDB |
| [idea-6-connection-epoch-pinning-plan.md](idea-6-connection-epoch-pinning-plan.md) | Ownership tokens against stale connection/graph/query results |
| [idea-2383-node-expansion-limit.md](idea-2383-node-expansion-limit.md) | Independent configurable limit for node expansion |
| [idea-7-falkordb-server-matrix-plan.md](idea-7-falkordb-server-matrix-plan.md) | 4.x/6.x smoke and e2e server matrix |
| [nix-support-plan.md](nix-support-plan.md) | Nix flake: dev shell, hash-free package build, `nix run`, Playwright on NixOS, CI smoke (implemented) |
| [password-reauthentication-handoff-plan.md](password-reauthentication-handoff-plan.md) | Secure reauthentication after changing the current user's password |

Add a row here when you add a doc.
