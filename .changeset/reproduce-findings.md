---
"@jagreehal/shepherd": minor
---

- Swarm backs each HIGH or CRITICAL behaviour finding on your own pull requests and local changes with a failing test, run in a throwaway copy.
- `shepherd pin --snapshot --commit <sha>` copies a commit's files to a temp directory, and `shepherd pin --seal <snapshot>` keeps the copy to its own files.
- Swarm installs dependencies offline, from what your machine has cached.
