import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle, GlassModalFooter } from "./ui/glass-modal";
import { Hash, Volume2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { cn } from "./ui/utils";
import { Input } from "./ui/input";
import { ChannelAccessFields } from "./ChannelAccessFields";
import type { IChannelAccess } from "../lib/channelActions";
import { describeRoleError } from "../lib/roles";

interface AddChannelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categoryName?: string;
  onCreateChannel: (name: string, type: "text" | "voice", access: IChannelAccess) => void | Promise<void>;
}

export function AddChannelDialog({ open, onOpenChange, categoryName, onCreateChannel }: AddChannelDialogProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState<"text" | "voice">("text");
  const [isPrivate, setIsPrivate] = useState(false);
  const [accessRoleIds, setAccessRoleIds] = useState<number[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const reset = () => {
    setName("");
    setType("text");
    setIsPrivate(false);
    setAccessRoleIds([]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setIsSaving(true);
    try {
      await onCreateChannel(name.trim(), type, isPrivate ? { isPrivate, accessRoleIds } : {});
      onOpenChange(false);
      reset();
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't create the channel."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent
        className={cn(
          "bg-card/90 border-foreground/10 max-h-[90vh] overflow-y-auto",
          isPrivate ? "sm:max-w-[640px]" : "sm:max-w-[425px]",
        )}>
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">Create Channel</GlassModalTitle>
          {categoryName && (
            <p className="text-foreground/50 text-xs uppercase tracking-wider font-semibold mt-1">in {categoryName}</p>
          )}
        </GlassModalHeader>

        <form onSubmit={handleSubmit} className="space-y-6 mt-4">
          <div className="space-y-3">
            <label className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Channel Type</label>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setType("text")}
                className={cn(
                  "w-full flex items-center justify-between p-3 rounded-lg border transition-all",
                  type === "text"
                    ? "bg-foreground/10 border-indigo-500/50"
                    : "bg-foreground/5 border-foreground/5 hover:bg-foreground/5",
                )}>
                <div className="flex items-center gap-3">
                  <Hash size={20} className="text-foreground/70" />
                  <div className="text-left">
                    <div className="text-foreground font-medium">Text</div>
                    <div className="text-foreground/50 text-xs">Send messages, images, and stickers</div>
                  </div>
                </div>
                <div
                  className={cn(
                    "w-5 h-5 rounded-full border-2 flex items-center justify-center",
                    type === "text" ? "border-indigo-500 bg-indigo-500" : "border-foreground/20",
                  )}>
                  {type === "text" && <div className="w-2 h-2 rounded-full bg-white" />}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setType("voice")}
                className={cn(
                  "w-full flex items-center justify-between p-3 rounded-lg border transition-all",
                  type === "voice"
                    ? "bg-foreground/10 border-indigo-500/50"
                    : "bg-foreground/5 border-foreground/5 hover:bg-foreground/5",
                )}>
                <div className="flex items-center gap-3">
                  <Volume2 size={20} className="text-foreground/70" />
                  <div className="text-left">
                    <div className="text-foreground font-medium">Voice</div>
                    <div className="text-foreground/50 text-xs">
                      Hang out together with voice, video, and screen share
                    </div>
                  </div>
                </div>
                <div
                  className={cn(
                    "w-5 h-5 rounded-full border-2 flex items-center justify-center",
                    type === "voice" ? "border-indigo-500 bg-indigo-500" : "border-foreground/20",
                  )}>
                  {type === "voice" && <div className="w-2 h-2 rounded-full bg-white" />}
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="create-channel-name"
              className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              Channel Name
            </label>
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-foreground/40 z-10">
                {type === "text" ? <Hash size={16} /> : <Volume2 size={16} />}
              </span>
              <Input
                id="create-channel-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="New Channel"
                className="pl-9 bg-foreground/5 border-foreground/10 text-foreground placeholder:text-foreground/30"
                autoFocus
              />
            </div>
          </div>

          <ChannelAccessFields
            isPrivate={isPrivate}
            onPrivateChange={setIsPrivate}
            roleIds={accessRoleIds}
            onRoleIdsChange={setAccessRoleIds}
          />

          <GlassModalFooter>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="px-4 py-2 text-sm font-medium text-foreground hover:underline mr-2">
              Cancel
            </button>
            <button
              type="submit"
              disabled={!name.trim() || isSaving}
              className="bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 disabled:cursor-not-allowed text-foreground px-6 py-2 rounded-md text-sm font-medium transition-colors">
              {isSaving ? "Creating..." : "Create Channel"}
            </button>
          </GlassModalFooter>
        </form>
      </GlassModalContent>
    </GlassModal>
  );
}
