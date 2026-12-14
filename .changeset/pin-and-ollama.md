---
"@jagreehal/shepherd": minor
---

- `shepherd pin` checks that a fix's test fails without the fix, for the reason its assertion names, and passes with it. Triage, ci-repair and the shepherd loop run it before a fix's thread resolves or its commit pushes.
- `shepherd local review` can use a model Ollama serves: set `SHEPHERD_MODEL=ollama/<model>`, with no key.
- `shepherd eval score` prints a 95% interval beside recall and precision, lists false positives on clean cases apart, and names a configuration only once the held-out cases hold at least 10 bugs and one clean case.
- Shepherd's git reads ignore replace refs and grafts, and refuse a repository with a graft file.
- The skills name the PR's host and repository in every `gh` command, and push through one documented procedure.
