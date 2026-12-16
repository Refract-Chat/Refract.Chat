import type { ReactNode } from "react";
import { CheckCheck } from "lucide-react";
import { toast } from "sonner";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from "../ui/context-menu";

/** Read actions for aggregate navigation items and individual DM alerts. */
export function ReadContextMenu({
  children,
  scope,
  label,
  disabled,
  onMarkRead,
}: {
  children: ReactNode;
  scope: string;
  label: string;
  disabled: boolean;
  onMarkRead: () => Promise<void>;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(event) => event.stopPropagation()}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-64">
        <ContextMenuLabel className="text-xs font-normal text-muted-foreground">{scope}</ContextMenuLabel>
        <ContextMenuItem
          disabled={disabled}
          onSelect={() =>
            void onMarkRead().catch(() => toast.error("Could not mark all messages as read. Try again."))
          }>
          <CheckCheck size={16} /> {label}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
