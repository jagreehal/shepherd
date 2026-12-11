---
"@jagreehal/shepherd": minor
---

- `shepherd gate replay` shows what your review policy does with pull requests you already merged: which go to the review, which need a person, and which you reverted later. It calls no model.
- `shepherd garden` scores reviews in GitHub Actions: how each finding ended, rounds per pull request, and the cost per fixed finding.
- Each review counts the pull request's finding threads: open, fixed and closed by hand.
- A finding that returns after a fix links to its earlier thread and holds the approval.
- A finding your `REVIEW.md` lets through quotes the rule, checked against the file.
- An approval and `/fix` both need every house rule read first.
- `shepherd init` stores the model key where only the default branch can use it. To store it on the repository instead, pass `--allow-repository-secrets`.
