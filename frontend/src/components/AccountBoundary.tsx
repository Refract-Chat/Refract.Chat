import { Fragment, type ReactNode } from "react";

/** Replace account-owned state on sign-out or a switch, preserving profile refreshes. */
export function AccountBoundary({ accountId, children }: { accountId: number | null; children: ReactNode }) {
  return <Fragment key={accountId ?? "signed-out"}>{children}</Fragment>;
}
