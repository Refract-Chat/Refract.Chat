import type { ReactNode } from "react";
import { Loader2, Check, AlertCircle } from "lucide-react";

const appIcon = `${import.meta.env.BASE_URL}brand/standard/icon-256.png`;

/**
 * The card an emailed link lands on: the same look as the email verification page, so
 * confirming an address feels like the same kind of step wherever it came from.
 */
export function EmailLinkStatus({
  tone,
  title,
  children,
  action,
}: {
  tone: "loading" | "success" | "error";
  title: string;
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <img src={appIcon} alt="Refract" className="w-16 h-16 mx-auto mb-4 rounded-lg" />
          <h1 className="text-3xl font-bold text-white mb-2">Refract</h1>
        </div>
        <div className="bg-slate-800/40 rounded-lg p-8 border border-white/10 space-y-6 text-center">
          {tone === "loading" ? (
            <div className="mx-auto w-12 h-12 bg-blue-500/20 rounded-full flex items-center justify-center">
              <Loader2 className="w-6 h-6 text-blue-400 animate-spin" />
            </div>
          ) : null}
          {tone === "success" ? (
            <div className="mx-auto w-12 h-12 bg-emerald-500/20 rounded-full flex items-center justify-center">
              <Check className="w-6 h-6 text-emerald-400" />
            </div>
          ) : null}
          {tone === "error" ? (
            <div className="mx-auto w-12 h-12 bg-red-500/20 rounded-full flex items-center justify-center">
              <AlertCircle className="w-6 h-6 text-red-400" />
            </div>
          ) : null}
          <div>
            <h2 className="text-2xl font-bold text-white mb-2">{title}</h2>
            <div className="text-white/70">{children}</div>
          </div>
          {action ? (
            <button
              onClick={action.onClick}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-medium py-2 px-4 rounded-lg transition">
              {action.label}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
