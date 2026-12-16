import { useEffect } from "react";
import { Toaster as Sonner, ToasterProps } from "sonner";

import { useTheme } from "../../contexts/ThemeContext";
import { toasterMounted } from "../../lib/credentialChange";
import "./sonner.css";

/**
 * App toaster.
 *
 * Reads the mode from this app's ThemeContext rather than `next-themes`, which
 * the shadcn original assumes: this is not a Next app, so that hook always
 * reported "system" and the toasts ignored the colours actually in use.
 *
 * Colours come from the same CSS custom properties the rest of the chrome uses,
 * so a person's own colour CSS carries into toasts without any extra wiring.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const { mode } = useTheme();
  // runs after Sonner (a child) has subscribed, so the flushed toasts are shown
  useEffect(toasterMounted, []);

  return (
    <Sonner
      theme={mode}
      className="toaster group"
      position="bottom-right"
      closeButton
      swipeDirections={["left", "right", "top", "bottom"]}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--width": "min(480px, calc(100vw - 48px))",
        } as React.CSSProperties
      }
      toastOptions={{
        closeButtonAriaLabel: "Dismiss notification",
        classNames: {
          toast: "group toast bg-popover/95 text-popover-foreground border-foreground/10 glass-menu shadow-lg",
          description: "text-foreground/70",
          actionButton: "bg-[var(--button-bg)] text-[var(--button-text)]",
          cancelButton: "bg-foreground/10 text-foreground/80",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
