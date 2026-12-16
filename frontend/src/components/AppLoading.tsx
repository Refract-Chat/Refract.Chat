import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { electronAPI } from "../lib/electron";

const stages = {
  session: { progress: 15, text: "Restoring your session…" },
  application: { progress: 35, text: "Preparing your workspace…" },
  workspace: { progress: 65, text: "Loading your servers and conversations…" },
  interface: { progress: 90, text: "Preparing your interface…" },
  invite: { progress: 70, text: "Opening your invite…" },
  message: { progress: 70, text: "Finding that message…" },
};

type LoadingStage = keyof typeof stages;
type RegisterLoading = (stage: LoadingStage) => () => void;

const AppLoadingContext = createContext<RegisterLoading | null>(null);

/** Keep one progress bar mounted while auth, data and lazy routes hand off. */
export function AppLoadingProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({ pending: new Set<symbol>(), stage: "session" as LoadingStage });
  const [bar, setBar] = useState({ progress: 0, animate: false });
  const wasLoading = useRef(false);
  const register = useCallback<RegisterLoading>((stage) => {
    const id = Symbol(stage);
    setState((previous) => ({
      pending: new Set(previous.pending).add(id),
      stage:
        previous.pending.size === 0 || stages[stage].progress > stages[previous.stage].progress
          ? stage
          : previous.stage,
    }));
    return () => {
      setState((previous) => {
        const pending = new Set(previous.pending);
        pending.delete(id);
        return { ...previous, pending };
      });
    };
  }, []);

  const loading = state.pending.size > 0;
  const stage = stages[state.stage];

  useLayoutEffect(() => {
    if (!loading) {
      if (wasLoading.current) setBar((previous) => ({ ...previous, progress: 100 }));
      wasLoading.current = false;
      return;
    }

    if (!wasLoading.current) setBar({ progress: 0, animate: false });
    wasLoading.current = true;

    // Paint the empty track before animating the first loading milestone.
    let nextFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      nextFrame = requestAnimationFrame(() => {
        setBar((previous) => ({ progress: Math.max(previous.progress, stage.progress), animate: true }));
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(nextFrame);
    };
  }, [loading, stage.progress]);

  return (
    <AppLoadingContext.Provider value={register}>
      {children}
      <div
        aria-hidden={!loading}
        inert={!loading}
        className={`fixed inset-x-0 bottom-0 z-[100] flex items-center justify-center bg-background px-6 transition-opacity duration-200 motion-reduce:transition-none ${electronAPI.isElectron() ? "top-8" : "top-0"} ${loading ? "opacity-100" : "pointer-events-none opacity-0"}`}>
        <div className="flex w-72 max-w-full flex-col items-center gap-4">
          <p className="text-sm font-medium tracking-wide text-foreground/90">Starting Refract.Chat...</p>
          <div
            role="progressbar"
            aria-label="Starting Refract.Chat..."
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={bar.progress}
            aria-valuetext={loading ? stage.text : "Ready"}
            className="h-1 w-full overflow-hidden rounded-full bg-primary/10">
            <div
              className={`h-full rounded-full bg-primary shadow-[0_0_12px_var(--primary)] ${bar.animate ? "transition-[width] duration-300 ease-out motion-reduce:transition-none" : "transition-none"}`}
              style={{ width: `${bar.progress}%` }}
            />
          </div>
          <p aria-live="polite" className="h-4 text-center text-xs text-muted-foreground/70">
            {stage.text}
          </p>
        </div>
      </div>
    </AppLoadingContext.Provider>
  );
}

export function AppLoading({ stage }: { stage: LoadingStage }) {
  const register = useContext(AppLoadingContext);
  if (!register) throw new Error("AppLoading must be used within an AppLoadingProvider");
  useLayoutEffect(() => register(stage), [register, stage]);
  return null;
}
