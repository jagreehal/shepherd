---
"@jagreehal/shepherd": minor
---

- Reviews run from the default branch, and `shepherd init` keeps the model key in a GitHub environment for that branch. To upgrade, run `shepherd workflows --upgrade`, then `shepherd init`, and set model and telemetry endpoints in `.shepherd/config.yml`.
- `REVIEW.md` decides what blocks a merge, what is minor and when a person decides. The review shows each finding your rules let through.
- Comment `/fix` and Shepherd fixes its open findings in one commit for a person to approve. Install it with `shepherd workflows --ci-fix`, or print the patch with `shepherd gate fix <pr>`.
- Shepherd resolves a thread once new code fixes its finding.
- `fixes.mode` defaults to `suggest`. Choose `local` or `push` to let Shepherd change code.
- Set `review.author_can_accept: true` to accept an escalation on your own pull request with an `/approve` review.
- `shepherd workflows --status-app` signs the `shepherd` status with your GitHub App.
- A person approves a pull request that deletes a test file, or one whose rule packs need attention.
- `review.house_rules_chars` sets how many characters of house rules a review reads: 48,000 by default.
