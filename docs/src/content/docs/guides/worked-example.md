---
title: "Follow a pull request from review to merge"
description: "A real run in GitHub Actions: Shepherd finds one mistake in two files, fixes both from a /fix comment, reviews the fix, and hands it to a person to approve."
---

Follow one pull request through Shepherd in GitHub Actions, from the first review to a person's approval. This is a real run in a small TypeScript repository, with the quotes shortened.

The repository has [the review](/shepherd/integrations/github-actions/) and [the fix workflow](/shepherd/integrations/github-actions/#fix-findings-from-a-comment) installed.

```mermaid
flowchart TD
    O[Open the pull request] --> R1[Review refuses it]
    R1 --> F[Someone comments /fix]
    F --> C[Shepherd pushes one commit]
    C --> R2[Review accepts the fix, escalates to a person]
    R2 --> P[A person reads the commit and approves]
    P --> S[The shepherd status turns success]
```

## The pull request

It adds two helpers that each return one page of a list. This one is in `src/customers.ts`, and `src/orders.ts` holds the same code for orders:

```ts
/** Returns one page of customers. Pages are counted from 1. */
export function customersPage(customers: Customer[], page: number): Customer[] {
  const start = page * PAGE_SIZE;

  return customers.slice(start, start + PAGE_SIZE);
}
```

Each helper has a test that asks for page 1 and counts ten rows. Type checks, lint and tests all pass.

Look at where page 1 starts: `1 * PAGE_SIZE` is row 11. Open the list at page 1 and you miss the first ten rows. The tests count the rows without checking which ones came back.

## 1. The review refuses it

Shepherd starts the review when you open the pull request. About a minute later, the `shepherd` status is `failure`, `changes needed: …`, and the review has two findings. The first is on the line in `src/customers.ts`:

> ❌ **Blocks approval** · **page offset is off by one for pages counted from 1**
>
> Input: a 35-row list and page 1. The function returns rows with ids 11–20 […] so page 1 must be ids 1–10. Subtract one from the page before multiplying: start = (page - 1) * PAGE_SIZE.
>
> **Also at:** src/orders.ts:9<br>
> **Done when:** page 1 of a 35-row list returns the rows with ids 1 through 10, and page 2 returns ids 11 through 20<br>
> **Test:** ordersPage(orders, 1)[0].id === 1 and ordersPage(orders, 2)[0].id === 11 for a 35-row list; same for customersPage

The second is on the test in `src/customers.test.ts`:

> ❌ **Blocks approval** · **the only test over new logic cannot fail for the behaviour it names**
>
> For a 35-row list, page 1 returns ten rows whether the offset is 0 or 10, so the assertion passes with the off-by-one in place. […]
>
> **Also at:** src/orders.test.ts:7<br>
> **Done when:** a test fails if the page offset is wrong, because it checks which rows the page contains and not only how many

**Also at** names the second file, so one fix covers both. [Inline comments](/shepherd/guides/pull-requests/#inline-comments) explains each line.

## 2. Someone comments `/fix`

You can fix the code yourself and push. In this run, the author comments:

```text
/fix
```

About a minute and a half later, Shepherd pushes one commit that changes the same line in both files:

```diff
-  const start = page * PAGE_SIZE;
+  const start = (page - 1) * PAGE_SIZE;
```

The commit keeps the original tests and adds one per file that checks the rows on pages 1, 2 and 4. Shepherd posts a comment listing each fix.

## 3. The review reads the fix

As with any push, GitHub runs your CI and Shepherd reviews the new head. CI passes, and Shepherd resolves both threads:

> **Finding threads:** 0 open · 2 fixed

A person approves any code Shepherd wrote, so the heading is `🙋 shepherd: ESCALATE`:

> Shepherd wrote part of this PR: 3472872, from a `/fix` comment. The review passes, but a person reads code shepherd wrote before it merges.

The status stays `failure`, `a person decides: …`, until someone does. This run took a little over four minutes to get here. Your model and the size of the change set the pace for yours.

## 4. A person decides

On a team, someone else who can push reads the commit and approves the pull request on GitHub. Shepherd then sets the status to `success`, `approved by <person>`.

The author of this pull request works alone, with [`review.author_can_accept`](/shepherd/guides/pull-requests/#when-you-work-alone) turned on. After reading the commit, they submit a review that says only `/approve`. About 20 seconds later the status is `success`, `approved by <person>, the author`.

## Try it

To see the same steps in your repository:

1. [Set up the review](/shepherd/integrations/github-actions/), and [the fix workflow](/shepherd/integrations/github-actions/#fix-findings-from-a-comment).
2. Open a pull request with a mistake you planted. Try a few different ones to see what your model catches. The [local demo](/shepherd/guides/local-review/#try-it-on-planted-bugs) has examples to borrow.
3. Wait for the review, then comment `/fix`.
4. Read the commit, then approve it or push your own change.

## Related resources

- [Read and respond to a review](/shepherd/guides/pull-requests/): each section of a review, and the comment commands
- [Understand results and commit status](/shepherd/guides/results/): what each status means
- [Rules for reviews and fixes](/shepherd/concepts/fix-boundaries/): what Shepherd will and won't change
