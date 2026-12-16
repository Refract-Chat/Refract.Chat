# Contributing

## Branches

```text
feature branch ──PR──▶ merge queue ──▶ develop ──PR──▶ main ──tag vX.Y.Z──▶ release
```

- Work on a **feature branch**, and open a pull request into `develop`. Every push runs the quick checks for what changed; the PR lands through the merge queue, which runs every check on the merged result first.
- `develop` collects finished work. Its builds are published as prereleases on the `develop` channel.
- When `develop` is ready, it's merged into `main`, and a `vX.Y.Z` tag on `main` makes a release.

## A good pull request

- **Keep it to one change**, with tests that cover it.
- **Change contracts in the SDK first.** A new API shape or socket event goes in `sdk/src/types/`, then the backend, then the apps. See [Project structure](project-structure.md#the-sdk-is-the-contract).
- **Add a migration for any schema change.**
- **Give every new endpoint its checks:** sign-in, rate limits, membership and permissions.
- **Update the docs it changes:** the pages that describe what you changed, and the reference rows for any route, event, setting or variable. Keep it short. See [Writing docs](guidelines/documentation.md).
- **Run the checks** for the packages you touched (see [Checks & tests](checks.md)). CI runs them too.
- **Format only what you changed.** `yarn ready` and `yarn format:write` rewrite every file in a package.

## Style

Follow the [guidelines](guidelines/index.md): the [design decisions](guidelines/design-decisions.md) the code keeps to, and its [code style](guidelines/code-style.md). Prettier settles formatting.

## Licence

Refract.Chat is licensed under the [GNU Affero General Public License v3.0 or later](https://choosealicense.com/licenses/agpl-3.0/), and the SDK (`sdk/`) under the MIT licence so that bots and integrations built on it can use any licence. The mobile app (`mobile/`) is MIT too: Apple's App Store terms add restrictions the AGPL forbids, so an AGPL app can't be published there. The server stays AGPL, so every instance's source stays open. If you run a modified version for others, the AGPL requires you to offer them its source: set `SOURCE_CODE_URL` in the [environment](../configure/environment.md) to where your version's source is, and the apps link to it.

Contributions are made under the [contributor terms](https://github.com/Refract-Chat/Refract.Chat/blob/main/CONTRIBUTING.md), which you agree to by ending your pull request's description with a `Signed-off-by: Name <email>` line. The name, logo and Beam are covered by the [trademark policy](https://github.com/Refract-Chat/Refract.Chat/blob/main/TRADEMARK.md).
