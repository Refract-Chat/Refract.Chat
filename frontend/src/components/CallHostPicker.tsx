import { ChevronDown } from "lucide-react";
import { displayInstanceDomain, type IUserFull } from "@refract-chat/sdk";

import { useLiveChannel } from "../hooks/useLiveChannels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** The instance a new call here would be hosted on: null for this one. */
export type CallHost = string | null;

const THIS_INSTANCE = "";

/**
 * Beside a conversation's call button, when people in it are from other
 * instances: which instance's voice server a new call runs on. This one by
 * default; a call already running keeps its host, so the choice is hidden then.
 */
export function CallHostPicker({
  channelId,
  members,
  value,
  onChange,
}: {
  channelId: number;
  members: readonly IUserFull[];
  value: CallHost;
  onChange: (host: CallHost) => void;
}) {
  const live = useLiveChannel(channelId);
  const instances = [
    ...new Set(members.map((member) => member.instance).filter((domain): domain is string => !!domain)),
  ];
  if (!instances.length || live?.users?.length) return null;
  const label = value ? `Call hosted on ${displayInstanceDomain(value)}` : "Call hosted on this instance";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="shell-icon-button -ml-1 w-5" aria-label={label} title={label}>
          <ChevronDown size={14} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>Host the call on</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value ?? THIS_INSTANCE}
          onValueChange={(next) => onChange(next === THIS_INSTANCE ? null : next)}>
          <DropdownMenuRadioItem value={THIS_INSTANCE}>This instance</DropdownMenuRadioItem>
          {instances.map((domain) => (
            <DropdownMenuRadioItem key={domain} value={domain}>
              {displayInstanceDomain(domain)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
