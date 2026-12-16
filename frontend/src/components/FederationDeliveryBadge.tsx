import { AlertTriangle, CheckCheck, Clock } from "lucide-react";
import {
  displayInstanceDomain,
  FEDERATION_DELIVERY_LABELS,
  federationDeliveryLook,
  type FederationDeliveryLook,
  type IFederationDeliveryUpdate,
  type IQueuedMessage,
} from "@refract-chat/sdk";

import { useFederationDeliveryMark } from "../hooks/useFederationDelivery";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { cn } from "./ui/utils";

// what each stands for, and which shows of several instances, is the SDK's (federationDelivery), shared with the mobile app
const LOOKS: Record<FederationDeliveryLook, { Icon: typeof Clock; tone: string }> = {
  failed: { Icon: AlertTriangle, tone: "text-rose-400" },
  sending: { Icon: Clock, tone: "text-foreground/45" },
  delivered: { Icon: CheckCheck, tone: "text-emerald-400/70" },
};

const clockTime = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * Where something this person sent to other instances stands: on its way, a
 * tick once every instance took it, a warning if one didn't. `loaded` is what
 * the item carried when loaded; live updates come from the store, the latest
 * per instance winning. `queued` is a message our own instance still holds for
 * another that can't be reached: it waits, or was given up on, rather than
 * being on its way.
 *
 * A failure always shows, and so does anything still on its way or waiting
 * here: none of them has gone where it was meant to, and its sender should see
 * that without looking for it. Only the tick, which says nothing is wrong,
 * waits for the row (`group`) to be hovered, like a message's time.
 */
export function FederationDeliveryBadge({
  kind,
  id,
  loaded,
  queued,
  size = 12,
  className,
}: {
  kind: IFederationDeliveryUpdate["kind"];
  id: number;
  loaded?: IFederationDeliveryUpdate[];
  queued?: IQueuedMessage;
  size?: number;
  className?: string;
}) {
  const mark = useFederationDeliveryMark(kind, id, loaded, queued);
  if (!mark) return null;
  const { look, label } = mark;
  const { Icon, tone } = LOOKS[look];
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "pointer-events-auto inline-flex shrink-0 items-center",
            tone,
            look === "delivered" && "opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100",
            className,
          )}
          role="img"
          tabIndex={0}
          aria-label={label}
          data-federation-delivery={look}>
          <Icon size={size} aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={5} className="max-w-72 space-y-1">
        {queued ? (
          <p>
            {queued.state === "failed" ? (
              <>
                Not sent to <span className="font-semibold">{displayInstanceDomain(queued.domain)}</span>
                {queued.message ? `: ${queued.message}` : "."}
              </>
            ) : (
              <>
                Waiting for <span className="font-semibold">{displayInstanceDomain(queued.domain)}</span>, which
                can&apos;t be reached. It is sent as soon as it answers, and kept until {clockTime(queued.expiresAt)}.
              </>
            )}
          </p>
        ) : (
          mark.instances.map((update) => (
            <p key={update.domain}>
              {FEDERATION_DELIVERY_LABELS[federationDeliveryLook(update.state)]} to{" "}
              <span className="font-semibold">{displayInstanceDomain(update.domain)}</span>
            </p>
          ))
        )}
      </TooltipContent>
    </Tooltip>
  );
}
