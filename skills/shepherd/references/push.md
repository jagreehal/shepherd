# Pushing to a PR branch

The one way any shepherd skill publishes a commit: triage, ci-repair, simplify's
commit and shepherd itself all push here, and nowhere else. A sub-step pushes
only when its step hands it a commit to push (triage's `push_sha`); otherwise
it commits and reports, and the caller pushes.

Inputs: the PR's `url`, `https://<host>/<owner>/<repo>/pull/<number>`, as the
caller's Step 1 read it; `<sha>`, the commit to publish; `<expected>`, the PR
head the commits were made on (`head_sha_in` for a sub-step, the head Step 1
read when standalone).

Every GitHub call here names that host and repository: `gh pr view <number> -R <host>/<owner>/<repo>`
and `gh api --hostname <host>`. Left to its defaults, `gh` picks the host and
repository from the local remotes or `GH_HOST`, and can read a same-named
repository on another server.

Every git command here, the push included, starts with
`GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null`, written on each command so
no shell has to remember it. Replace refs and the legacy `info/grafts` file
both rewrite the history git reads, so without them switched off an ancestry
check could pass on a commit that discards the PR's work;
`--no-replace-objects` alone still honours grafts. Git may print a hint that
graft files are deprecated; it changes nothing, so read past it.

Never use a head read later as `<expected>`: a later
read can name an author's new commit, and the lease would then let the push
replace it.

## 1. Check, then push

Run every check. When one fails, push nothing and report which one.

1. **The destination is the PR's own branch.**
   `gh pr view <number> -R <host>/<owner>/<repo> --json url,isCrossRepository,baseRefOid,headRefName,headRepositoryOwner,headRepository`
   must say `isCrossRepository: false`, and its `url` must be the input `url`. Every line of
   `git remote get-url --push --all origin` must name the host of the PR's
   `url` and `<headRepositoryOwner.login>/<headRepository.name>` on it, as
   `https://<host>/<owner>/<repo>` or `git@<host>:<owner>/<repo>`, `.git`
   optional. Read the push URLs, not the fetch URL: `remote.origin.pushurl` can
   send a push elsewhere, and the same owner and name on another host is
   another repository. `<branch>` is `headRefName`. A fork's branch gets no
   push: a same-named branch at the same commit in the base repository would
   pass the lease.
2. **The commit extends the head it was made on.**
   `GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null git merge-base --is-ancestor <expected> <sha>` must
   succeed.
3. **No submodule change of its own, in any commit.** A push publishes every
   commit between `<expected>` and `<sha>`, not just the last, so check each
   one: a change in one commit and its undoing in the next leave the ends equal
   and still publish both.

   A commit's submodule state is every submodule pointer it holds together with
   the `.gitmodules` that says where each is fetched from: the lines of

   ```bash
   GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null git ls-tree -r --full-tree <commit>
   ```

   whose mode is `160000` or whose path is exactly `.gitmodules`. `ls-tree`
   prints whole hashes and no diff setting hides an entry from it. Compare a
   state as one unit, never entry by entry: a pointer is only fetchable from the
   URL beside it in the same commit.

   1. **Base commits.** For every merge in
      `GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null git rev-list --first-parent <expected>..<sha>`, take each parent but the
      first, and keep it only when GitHub confirms it is on the base branch:
      `gh api --hostname <host> "repos/<owner>/<repo>/compare/<parent>...<base tip>" --jq .status`
      answers `identical` or `ahead`, where `<base tip>` is `baseRefOid`. The
      request names commits by hash only, so no branch or path needs encoding.
   2. **Every commit the push adds**, the base's own history left out:
      `GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null git rev-list <expected>..<sha> --not <base commits>`. Judge each by how
      it got its state, from its own parents
      (`GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null git rev-list --parents -n 1 <commit>`):
      - an ordinary commit keeps its first parent's state exactly;
      - a merge keeps its first parent's state, or takes the state of one of
        its parents kept in 1, whole: that is a base merge adopting the base's
        submodules.

      A state shared with some other commit is not enough: an ordinary commit
      that puts back the state from before a base merge undoes the base's
      submodule update, and is refused.

   Anything else, or no answer, refuses the push: changing a submodule is the
   author's call, and a pointer paired with a URL that cannot fetch it breaks
   every fresh checkout.
4. **Push exactly that commit:**

   ```bash
   GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null git push --no-recurse-submodules --no-follow-tags --force-with-lease=refs/heads/<branch>:<expected> origin <sha>:refs/heads/<branch>
   ```

   Each flag overrides configuration that would change what the push does:

   - `--force-with-lease=…:<expected>`: git refuses unless the remote branch
     is exactly `<expected>`, so a branch someone moved, forwards or
     backwards, refuses the push. A plain push would fast-forward a branch the
     author moved backwards and republish the commits they removed.
   - `<sha>:refs/heads/<branch>`: the commit, never `HEAD` or a branch name, so
     no later local commit goes with it.
   - `--no-follow-tags`: `push.followTags` would publish local tags, even when
     the branch update is refused.
   - `--no-recurse-submodules`: `push.recurseSubmodules` would try to push
     submodules first, and fails on a commit given by hash.

   Never `--force`, a lease without a value, `--no-verify`, `--tags`,
   `--mirror`, another remote, or a second push in another form.

## 2. Read the outcome

- **Accepted:** read `gh pr view <number> -R <host>/<owner>/<repo> --json headRefOid -q .headRefOid`
  until it equals `<sha>` (up to a minute). Only then is the push **confirmed**.
  It never does: the push is **unconfirmed**. Report both SHAs, and treat the
  commits as not landed: record no new head and resolve no thread they fix.
- **Refused** (`stale info`, `fetch first`, `non-fast-forward`,
  `cannot lock ref`, `[rejected]`): first read the PR's head from GitHub,
  `gh pr view <number> -R <host>/<owner>/<repo> --json headRefOid -q .headRefOid`, never with
  `git ls-remote`, which reads the fetch URL and can show a branch the push
  never reached. When it is `<sha>`, an earlier attempt landed and only its
  reply was lost: treat it as accepted. Otherwise someone else pushed. Stop and
  report it; never fetch and push again.
- **A hook refused it:** the repository's own check failed. Fix what it names
  and commit again; the new commit goes through every check above.
- **Network** (`RPC failed`, `early EOF`, a reset connection, `HTTP 5xx` or
  `HTTP 429`): run the same command again, at most twice, a few seconds apart.
  The lease makes a retry safe.
- **Permission** (401, 403, 404, a fork that disallows maintainer edits): stop
  and report it.

Done when the push is confirmed (the PR's head on GitHub is `<sha>`), or the
report names the check, refusal or unconfirmed read that stopped it. Only a
confirmed push lets a caller resolve a thread or record a new head.
