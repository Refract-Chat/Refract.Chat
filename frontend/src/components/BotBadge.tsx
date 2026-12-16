/** Automation identities always remain distinguishable from people. */
export function BotBadge({ isBot }: { isBot?: boolean }) {
  if (!isBot) return null;
  return (
    <span
      title="Server bot"
      className="inline-flex shrink-0 rounded bg-indigo-500/20 px-1 py-0.5 text-[9px] font-semibold leading-none tracking-wide text-indigo-300">
      BOT
    </span>
  );
}
