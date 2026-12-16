import React from "react";
import { AlertCircle, RefreshCw } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";
import { cn } from "./ui/utils";

interface ILoadFailureViewAction {
  label: string;
  onClick: () => void;
  variant?: "default" | "outline" | "secondary" | "ghost";
}

interface ILoadFailureViewProps {
  title: string;
  description: string;
  onRetry?: () => void | Promise<void>;
  retryLabel?: string;
  retryDisabled?: boolean;
  secondaryAction?: ILoadFailureViewAction;
  className?: string;
}

export function LoadFailureView({
  title,
  description,
  onRetry,
  retryLabel = "Try again",
  retryDisabled = false,
  secondaryAction,
  className,
}: ILoadFailureViewProps): React.JSX.Element {
  return (
    <div className={cn("flex h-full min-h-0 items-center justify-center p-6", className)}>
      <div className="w-full max-w-xl rounded-2xl border border-white/15 bg-black/20 p-6 glass-surface shadow-2xl">
        <Alert variant="destructive" className="border border-destructive/30 bg-destructive/10">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{description}</AlertDescription>
        </Alert>

        {(onRetry || secondaryAction) && (
          <div className="mt-4 flex flex-wrap gap-3">
            {onRetry ? (
              <Button onClick={onRetry} disabled={retryDisabled}>
                <RefreshCw className="h-4 w-4" />
                {retryLabel}
              </Button>
            ) : null}

            {secondaryAction ? (
              <Button variant={secondaryAction.variant ?? "outline"} onClick={secondaryAction.onClick}>
                {secondaryAction.label}
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
