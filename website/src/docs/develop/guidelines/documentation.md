# Writing docs

All of Refract.Chat's documentation lives in `website/src/docs/` and is published on this site. Package READMEs stay short and point here.

## Where things go

| Section      | What belongs there                                                                       |
| ------------ | ---------------------------------------------------------------------------------------- |
| `install/`   | Running an instance: Docker, the reverse proxy, storage, administration                  |
| `configure/` | The environment, instance settings, LiveKit and the services an instance uses            |
| `extend/`    | Building on Refract: the API and SDK, bots, activities, federation, the local protocol   |
| `develop/`   | Working on the code: setup, structure, checks, releasing, contributing, these guidelines |
| `internals/` | How it works: architecture, subsystems and features, for people changing them            |

One topic has one page. Another page that needs it links to it instead of repeating it.

A **package README** says what the package is, what it needs, which files to copy, how to set it up, its commands, and anything that only matters inside that package. It ends with a link to the docs. Feature explanations and release steps belong in the docs, not in a README.

## How to write

Write for a person reading, and keep it short.

- Say what something does, the rules to follow, and where its code is. Don't narrate the code, restate what it plainly says, or list every edge case: the code is the detail.
- Describe how things are now. What changed, and when, belongs in the commit history.
- Prefer editing or removing text to adding it. A page that grows with every change stops being read.
- Use a list or a table where it reads better than a paragraph.

## Keeping docs current

- A change to code updates the pages that describe it, in the same merge request.
- The references are complete: [REST endpoints](../../extend/rest-api.md) lists every route, [socket events](../../extend/socket-events.md) every event, [instance settings](../../configure/app-config.md) every setting and the [environment reference](../../configure/environment.md) every variable. Add a row when you add one; remove it when you remove one.

## Links

- Between pages, use relative links to the `.md` file: `[Ports](../install/reverse-proxy.md#ports)`. They work on this site and in the repository's file browser.
- Name source files as backticked paths (`backend/src/lib/config.ts`), not links.
- When a page has to link to a README or another file outside the docs, use its GitHub address: `https://github.com/Refract-Chat/Refract.Chat/blob/main/<path>`.
- The push relay is linked at [Refract-Relay](https://github.com/Refract-Chat/Refract-Relay). Don't name other repositories that aren't public.
- A code comment or README in the repository names a page by its path, such as `website/src/docs/internals/frontend/data-stores.md`.
- Text read outside the repository links the published page instead, such as `https://refract.chat/docs/configure/services#message-search`. That covers a server error message, a file the server hands out, the SDK source published to npm, and a deployment template.
- `yarn --cwd website build` fails on a link to a page that doesn't exist, so run it after moving or renaming a page. A path or address in code isn't checked: search for the old one with `git grep` after moving a page.

## Pages

- Add every new page to the sidebar in `website/src/.vitepress/config.ts`.
- Use a Mermaid code block for a diagram, and only where a picture explains more than a paragraph would. Mermaid renders on this site and on GitHub.
- The SDK reference under `api/reference/` is generated from the SDK's source by TypeDoc. Change the SDK's doc comments, not the output.
- `extend/local-control.md` is kept word for word with the Stream Deck plugin's copy of the protocol. Change both copies together.
