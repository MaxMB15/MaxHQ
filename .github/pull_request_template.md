<!--
Thanks for the pull request. For a large change, open an issue first so we can agree on the approach.
-->

## What changes

<!-- What this does and why. Link the issue it closes, if any. -->

## How you checked it

<!-- The tests you added or ran, and what you tried by hand: which app, which system, which agent. -->

- [ ] The pre-commit hook ran (no `--no-verify`)
- [ ] New UI strings go through `t()` and have all five languages
- [ ] A protocol change bumps `PROTOCOL_VERSION` (and `OLDEST_PROTOCOL_VERSION` if it breaks older readers), and `pnpm bindings` ran
- [ ] The guide (`guide/`) says what changed for users, if anything did
