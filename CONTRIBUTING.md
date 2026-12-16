# Contributing to Refract.Chat

Thanks for helping. How to work on the code (branches, checks, style) is in the
[contributing guide](website/src/docs/develop/contributing.md). This file covers
the terms your contribution is made under.

## Workflow in short

- Branch from `develop`, and open a pull request back into `develop`.
- Keep each pull request to one change, with tests that cover it.
- Change shared contracts in the SDK first, then the backend, then the apps.
- Run the checks for the packages you touched; CI runs them too.
- End your pull request's description with a `Signed-off-by: Name <email>` line (the template has it).

## Contributor terms

Refract.Chat is published by the Refract.Chat contributors. The platform is
licensed under the [GNU Affero General Public License v3.0 or later](LICENSE), and the
SDK in `sdk/` and the mobile app in `mobile/` under the MIT licence ([sdk](sdk/LICENSE),
[mobile](mobile/LICENSE)).

By submitting a contribution (a patch or a pull request) with a
`Signed-off-by:` line in its description or commit message, you agree to the following.

1. **You can submit it.** You certify the contribution under the
   [Developer Certificate of Origin 1.1](https://developercertificate.org/): you
   wrote it, or have the right to submit it, and you understand it will be public.
2. **It is licensed like the code around it.** Your contribution is licensed under
   the licence of the part of the project it is in: AGPL-3.0-or-later, or MIT for `sdk/`
   and `mobile/`.
3. **The project may also license it under other terms.** You grant the Refract.Chat
   project, acting through its maintainers, and any organisation that succeeds it, a
   perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable licence
   to use, reproduce, modify, prepare derivative works of, publicly display, publicly
   perform, sublicense and distribute your contribution and such derivative works,
   under any terms. This includes other open source licences, commercial licences, and
   distribution through app stores whose terms are not compatible with the AGPL.
4. **Patents.** You grant the same parties, and everyone who receives the project
   from them, a perpetual, worldwide, non-exclusive, no-charge, royalty-free,
   irrevocable patent licence to make, use, sell, offer for sale, import and otherwise
   transfer your contribution, for patent claims you can license that your
   contribution infringes, alone or combined with the project. This licence ends
   for anyone who starts patent litigation claiming the project infringes a patent.
5. **You keep your copyright.** These terms grant a licence; they do not transfer
   ownership. You may use your own contribution however you like.
6. **No warranty.** Unless you say otherwise, you provide your contribution "as is",
   without warranties or conditions of any kind.

If you are contributing on behalf of an employer, make sure you are allowed to
agree to these terms for them.

## Trademarks

The licences cover the code, not the name or brand. See [TRADEMARK.md](TRADEMARK.md).
