import { X } from "lucide-react";
import type { ReactNode } from "react";

import { ServerGlyph } from "./ServerGlyph";

import type { IMedia } from "@refract-chat/sdk";

/** The second pane of a split view: its server, and how to close the pane. */
export interface ChannelHeaderAlongside {
  server?: { name: string; icon: IMedia | null };
  onClose: () => void;
}

interface ChannelHeaderProps {
  /** this channel type's own icon (Hash, Volume2, User, Users) */
  icon?: ReactNode;
  name?: string;
  description?: string | null;
  alongside?: ChannelHeaderAlongside;
  /** the actions this type of channel has, each a `shell-icon-button` */
  children?: ReactNode;
}

/** The bar above every conversation. A split pane's close button leads it; without a `name` there is no title. */
export function ChannelHeader({ icon, name, description, alongside, children }: ChannelHeaderProps) {
  const server = alongside?.server;
  // topics run long and may hold newlines: the line collapses them, the title keeps all of it
  return (
    <div data-channel-header>
      {alongside && (
        <button
          type="button"
          className="shell-icon-button"
          data-channel-close
          onClick={alongside.onClose}
          aria-label="Close split view"
          title="Close split view">
          <X size={18} aria-hidden />
        </button>
      )}
      {name && (
        <div data-channel-title>
          {icon}
          <div>
            <span data-channel-name>{name}</span>
            {(server || description) && (
              <span data-channel-description title={description ?? undefined}>
                {server && (
                  <>
                    <ServerGlyph
                      name={server.name}
                      icon={server.icon}
                      className="mr-1.5 inline-flex size-4 rounded align-middle text-[7px]"
                    />
                    {server.name}
                    {description && " · "}
                  </>
                )}
                {description}
              </span>
            )}
          </div>
        </div>
      )}
      <div data-channel-actions>{children}</div>
    </div>
  );
}
