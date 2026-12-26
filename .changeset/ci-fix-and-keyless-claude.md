---
"@jagreehal/shepherd": minor
---

- The review reads CI's results on the pull request, with the log around the last error of a failed job.
- `/fix` repairs failed CI jobs beside Shepherd's findings. On an issue, `/fix <what you want>` makes the change on a new branch and links you to open the pull request. It follows the house rules nearest each file.
- Claude runs without a stored key, through Anthropic (`shepherd workflows --upgrade --anthropic-oidc`) or Google Vertex AI (a `vertex/` model and `--vertex-oidc`).
- The reviewer reads descriptions and comments as GitHub shows them, and `ignore_comments_from` names logins to leave out.
- Shepherd redacts more kinds of credential from what it posts: AWS, Slack, Google and Stripe keys, private keys and JSON web tokens.
- `shepherd pin` follows paths that go through links.
