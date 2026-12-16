import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";

/** `onAccept` is the gate's (hooks/useNsfwGate): the open channel's, or a split pane's */
export function NsfwChannelWarning({
  onAccept,
  onBack,
}: {
  onAccept: (alwaysShow: boolean) => void;
  onBack: () => void;
}) {
  const [alwaysShow, setAlwaysShow] = useState(false);
  return (
    <div className="flex-1 min-w-0 flex items-center justify-center p-6">
      <div className="max-w-sm text-center space-y-5" role="region" aria-label="18+ channel warning">
        <ShieldAlert size={48} className="mx-auto text-foreground/70" aria-hidden="true" />
        <h2 className="text-2xl font-semibold">This channel is 18+</h2>
        <p className="text-muted-foreground">
          This channel may contain NSFW content. You must be 18 or older to view it.
        </p>
        <Button onClick={() => onAccept(alwaysShow)}>I'm 18 or older — view channel</Button>
        <label className="flex items-center justify-center gap-2 text-sm">
          <Checkbox checked={alwaysShow} onCheckedChange={(value) => setAlwaysShow(value === true)} />
          Always show 18+ channels
        </label>
        <Button variant="ghost" onClick={onBack}>
          Go back
        </Button>
      </div>
    </div>
  );
}
