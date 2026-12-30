# Reproduce a finding

A trace says what the code should do on an input; a red test shows it. Swarm's
own session writes and runs these tests, before the verifier starts. No agent it
starts runs code, the verifier included: say so in the verifier's brief. Stop a
test through its own time limit or the process ID you started, never by name:
`pkill` and `killall` match the user's own apps.

## Which findings

Reproduce a finding when all of these hold:

- The PR is by the logged-in user, or this is `--local`. On anyone else's PR,
  trace, even when the user let Step 2's checks run.
- Step 5's grading left it HIGH or CRITICAL.
- It names an input and a wrong result.
- It is about behaviour, not security. A reproducing test for a security
  finding is a working exploit: trace it.
- The repository has a test runner that starts, and the test needs no network,
  no outside service and no credential.

Every other finding is **traced**: the verifier settles it by reading.

## Steps

1. **Take the expected result from a promise**: the code's name, doc comment,
   types, the PR description, the linked issue or an existing test. Write down
   which. With no promise to quote, trace the finding: a red test would show
   only that the code disagrees with you.
2. **Make one throwaway copy** for the round, never the author's tree. Its
   checkout runs no hook or filter, which could reach the network:

   - On a PR: `snapshot="$(shepherd pin --snapshot --commit <head_sha>)"`
   - With `--local`: `snapshot="$(shepherd pin --snapshot)"`, the working tree
     with its uncommitted edits.

   Then `copy="$snapshot/files"`.

   Never build it with `git worktree add`, which runs both, or from
   `patch_path`, which leaves out the contents of binary files. When the copy
   cannot be made, trace every finding.

   The copy lacks some files, and a test that reads one can go red for that
   alone. Trace a finding whose code or test reads, directly or through
   another module:

   - a path under a submodule or another nested repository, each named by a
     `nested repository left out: "<path>"` line the command prints
   - a file git ignores, such as generated code or `.env`, other than the
     dependencies installed below
   - on a PR, a file a filter fills in (Git LFS), which holds only its pointer

   Install the copy's own dependencies from the lockfile in the copy, on a PR
   and with `--local` alike. Never link or clone the checkout's: they can be
   older than the lockfile under review, and a test on an old dependency can
   pass over a real regression. **Install offline**, from what this machine has
   cached: a frozen lockfile fixes versions and still downloads them, and no
   agent makes a network request. When there is no lockfile, or the install
   fails, trace every finding that needs a dependency; never retry online.

   - **`node_modules`:** the frozen-lockfile command plus `--offline
     --ignore-scripts` (Bun, npm and pnpm take both), since a package's install
     script can reach the network.
   - **A Python virtual environment:** recreate it inside the copy from the
     lockfile, never copy it: `uv sync --locked --offline`, or `pip install
     --no-index` from local wheels. A copied launcher runs the original
     interpreter, and an editable install imports the author's source. Run the
     test as `"$copy/.venv/bin/python" -m pytest`, once that interpreter prints a
     `sys.prefix` and a `__file__` for the module under test that are both
     inside the copy.
   - **Anything else**, or a package manager with no offline mode: trace, unless
     you can show the test loads its code and dependencies from the copy.

   After `node_modules`, and before a virtual environment, whose interpreter
   links to the system's by design, run `shepherd pin --seal "$snapshot"`. It
   deletes every link that leads outside the copy, such as one `npm link` made,
   and prints a `link removed: "<path>"` line for each. When it exits non-zero,
   run no test in this copy and trace every finding.

   Trace a finding whose code or test imports or reads a removed path, directly
   or through another module, whatever its test prints. Leave the link out, and
   install no published version in its place.
3. **Write the smallest test** as a new file in the sealed copy, in the
   repository's own runner. It calls the real code with the finding's input and
   asserts the expected result, with a message of its own
   (`expect(total, "sum adds across pages").toBe(3)`).
4. **Run only that test**, with a time limit, and read why it ended:
   - **Red** on that assertion's message: the finding is **reproduced**.
   - Green: the trace is wrong for that input. Give the verifier the output; the
     finding stands only on another input it can show, and is otherwise a
     suspicion.
   - Anything else (a syntax error, a missing module, a hook, a timeout): it
     proves nothing. Try once more in another new file, then trace the finding.
5. **Record it.** A reproduced finding's `checked` gets the test command and the
   failing line, its `test` the input and expected result. In the local record,
   which has no `checked`, end `body` with `Reproduced: <the failing line>`.
6. **Remove the copy**, however the round went: `shepherd pin --drop "$snapshot"`.

Done when every finding that qualifies is reproduced, or has the reason it is
traced, and the copy is gone.
