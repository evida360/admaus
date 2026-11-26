# Contributing

Thanks for helping. A few ground rules keep admaus small and trustworthy.

1. **No runtime dependencies.** admaus runs on the OpenMausBot image's own Node.js with only the standard library.
   Discuss in an issue first if you think something needs one.
2. **Never touch OpenMausBot's `enterprise/` directory or its license checks.** admaus talks to the server's
   open-source (Apache-2.0) interfaces only.
3. **Tests with every change.** `cd admin && npm test` must pass. Changes to roles, sign-in or the protocol need a unit
   test and, where it makes sense, a check in `scripts/e2e.mjs`.
4. **Protocol changes** must cite the OpenMausBot file and version they follow, in the code and in `docs/protocol.md`.
5. **Security-sensitive reports** go through [SECURITY.md](SECURITY.md), not public issues.

Style: ES modules, plain JavaScript, small functions, comments that say *why*. Error messages are written for the person
who sees them.

By contributing you agree that your contribution is licensed under the Apache License 2.0 (see LICENSE, section 5).
