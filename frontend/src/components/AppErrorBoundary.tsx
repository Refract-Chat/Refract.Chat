import React from "react";

import { LoadFailureView } from "./LoadFailureView";

interface IAppErrorBoundaryProps {
  children: React.ReactNode;
}

interface IAppErrorBoundaryState {
  hasError: boolean;
}

export class AppErrorBoundary extends React.Component<IAppErrorBoundaryProps, IAppErrorBoundaryState> {
  public constructor(props: IAppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  public static getDerivedStateFromError(): IAppErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error): void {
    console.error("App render error:", error);
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <LoadFailureView
          title="Something broke while rendering the app"
          description="A component crashed while rendering. Retry this view or reload the app to recover cleanly."
          onRetry={this.handleRetry}
          retryLabel="Retry view"
          secondaryAction={{
            label: "Reload app",
            onClick: this.handleReload,
            variant: "outline",
          }}
          className="bg-background"
        />
      );
    }

    return this.props.children;
  }
}
