# Code style

How Refract.Chat's code is written. The rules behind its structure are in [Design decisions](design-decisions.md).

## Formatting

Prettier formats every package: double quotes, semicolons, trailing commas, 120-character lines (`printWidth: 120`) and 2-space indents. Each package checks it with `yarn format:check` and applies it with `yarn format:write`.

Every package's `yarn ready` starts with `format:write`, so it rewrites files rather than only checking them. In a dirty tree, use `format:check`, or format only the files you changed.

## Comments

Comment density is moderate, and a comment explains _why_, not what the code already says. Match the density of the code around it.

## TypeScript

- The SDK is ESM, so its relative imports end in `.js`.
- Shared shapes come from the SDK, never a copy of them (see [Design decisions](design-decisions.md#the-sdk-is-the-shared-contract)).

## Web app

- `@/` points at `src/`. UI primitives are shadcn/Radix components in `src/components/ui/`; combine class names with the `cn` helper from `ui/utils.ts`. Icons come from `lucide-react`.
- Rendering lives in `components/`, reusable React behaviour in `hooks/`, and helpers without React in `lib/`.
- Style with Tailwind and the theme's tokens (`bg-card`, `text-foreground`, `border-border`, …), never hard-coded hex colours, so people's colour themes and their own colour CSS apply.

## Tests

- Run tests through each package's commands, never Mocha directly for integration tests, so isolation and clean-up run. See [Checks & tests](../checks.md).
- Use controlled clocks or explicit completion signals instead of asserting how fast the machine runs. See [Waiting in tests](../checks.md#waiting-in-tests).
