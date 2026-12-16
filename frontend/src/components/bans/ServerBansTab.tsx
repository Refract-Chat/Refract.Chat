import { useCallback, useEffect, useMemo, useState } from "react";
import { Gavel, Pencil, Search, StickyNote } from "lucide-react";
import { toast } from "sonner";

import { api, IServerBan, isApiErrorResponse, isGuidOfType } from "@refract-chat/sdk";

import { BAN_LENGTHS, ChoiceGrid, HIDE_MESSAGE_OPTIONS, MAX_BAN_NOTE_LENGTH } from "../ModerationDialogs";
import { UserAvatar } from "../UserAvatar";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { useCurrentServer } from "../../hooks/useSelection";
import { InfoHint } from "../ui/info-hint";

const describe = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";

/**
 * Everyone banned from the server: who banned them and when, the message they
 * were sent, and a note the moderators keep between themselves. Lifting a ban
 * lets them be invited again; it does not add them back.
 */
export function ServerBansTab() {
  const currentServer = useCurrentServer();
  const serverId = currentServer?.id;

  const [bans, setBans] = useState<IServerBan[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [unbanning, setUnbanning] = useState<IServerBan | null>(null);

  const load = useCallback(async () => {
    if (!serverId) return;
    try {
      const res = await api.moderation.listBans(serverId);
      setBans(res.bans);
      setLoadError(null);
    } catch (error) {
      setLoadError(describe(error, "Couldn't load the bans."));
    }
  }, [serverId]);

  useEffect(() => {
    setBans(null);
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!bans || !query) return bans ?? [];
    return bans.filter(
      (ban) =>
        ban.user?.username.toLowerCase().includes(query) ||
        String(ban.userId) === query ||
        ban.note?.toLowerCase().includes(query) ||
        ban.reason?.toLowerCase().includes(query),
    );
  }, [bans, filter]);

  const startEditing = (ban: IServerBan) => {
    setEditingUserId(ban.userId);
    setNoteDraft(ban.note ?? "");
  };

  const saveNote = async (ban: IServerBan) => {
    if (!serverId || !ban.user) return;
    setIsSavingNote(true);
    try {
      const res = await api.moderation.updateBanNote(serverId, ban.user.guid, noteDraft.trim() || null);
      setBans((current) => current?.map((entry) => (entry.userId === ban.userId ? res.ban : entry)) ?? null);
      setEditingUserId(null);
    } catch (error) {
      toast.error(describe(error, "Couldn't save the note."));
    } finally {
      setIsSavingNote(false);
    }
  };

  const unban = async (ban: IServerBan, unhideMessages: boolean) => {
    if (!serverId || !ban.user) return;
    const name = ban.user?.username ?? `user ${ban.userId}`;
    try {
      await api.moderation.unbanMember(serverId, ban.user.guid, { unhideMessages });
      setBans((current) => current?.filter((entry) => entry.userId !== ban.userId) ?? null);
      toast.success(`${name} is no longer banned`);
    } catch (error) {
      toast.error(describe(error, `Couldn't lift ${name}'s ban.`));
      void load();
    }
  };

  // ban someone by their user ID (GUID), member or not
  const [isBanning, setIsBanning] = useState(false);
  const [banUserId, setBanUserId] = useState("");
  const [banLength, setBanLength] = useState<number | null>(null);
  const [banHide, setBanHide] = useState<number | "all" | null>(null);
  const [banNote, setBanNote] = useState("");
  const [isSubmittingBan, setIsSubmittingBan] = useState(false);

  const banById = async (event: React.FormEvent) => {
    event.preventDefault();
    const userGuid = banUserId.trim();
    if (!serverId || !isGuidOfType(userGuid, "user")) return;
    setIsSubmittingBan(true);
    try {
      await api.moderation.banMember(serverId, userGuid, {
        note: banNote.trim() || null,
        durationSeconds: banLength,
        hideMessagesSeconds: banHide,
      });
      toast.success("They are banned");
      setIsBanning(false);
      setBanUserId("");
      setBanLength(null);
      setBanHide(null);
      setBanNote("");
      await load();
    } catch (error) {
      toast.error(describe(error, "Couldn't ban that user."));
    } finally {
      setIsSubmittingBan(false);
    }
  };

  if (!currentServer) return null;

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center">
          <h3 className="text-sm font-medium text-foreground">Bans</h3>
          <InfoHint>
            People banned from {currentServer.name}. Notes are only seen by people who can ban. Lifting a ban lets them
            be invited again.
          </InfoHint>
        </div>
        <Button size="sm" variant="outline" onClick={() => setIsBanning((open) => !open)} className="shrink-0 text-xs">
          <Gavel size={13} /> Ban by user ID
        </Button>
      </div>

      {isBanning ? (
        <form
          onSubmit={(event) => void banById(event)}
          className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
          <div className="space-y-1">
            <label htmlFor="ban-user-id" className="text-sm text-foreground/70">
              User ID
            </label>
            <Input
              id="ban-user-id"
              value={banUserId}
              onChange={(event) => setBanUserId(event.target.value)}
              placeholder="Right-click someone and copy their user ID"
              autoFocus
            />
            <p className="text-xs text-foreground/45">
              They don't need to be in the server. Someone who never joined is not told.
            </p>
          </div>
          <ChoiceGrid label="How long" options={BAN_LENGTHS} value={banLength} onChange={setBanLength} />
          <ChoiceGrid
            label="Hide their messages from"
            options={HIDE_MESSAGE_OPTIONS}
            value={banHide}
            onChange={setBanHide}
          />
          <Textarea
            aria-label="Note for moderators"
            value={banNote}
            maxLength={MAX_BAN_NOTE_LENGTH}
            onChange={(event) => setBanNote(event.target.value)}
            placeholder="Note for moderators (optional)"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setIsBanning(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="destructive" disabled={!banUserId || isSubmittingBan}>
              {isSubmittingBan ? "Banning..." : "Ban"}
            </Button>
          </div>
        </form>
      ) : null}

      {bans && bans.length > 0 ? (
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground/40" />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Search by name, ID, reason or note"
            aria-label="Search bans"
            className="pl-8"
          />
        </div>
      ) : null}

      {loadError ? (
        <p className="text-sm text-red-400">
          {loadError}{" "}
          <button className="underline" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : bans === null ? (
        <p className="text-sm text-foreground/50">Loading bans…</p>
      ) : bans.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-foreground/15 py-10 text-foreground/45">
          <Gavel size={22} />
          <p className="text-sm">Nobody is banned from this server.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {shown.length === 0 ? <p className="text-sm text-foreground/50">No bans match that search.</p> : null}
          {shown.map((ban) => {
            const name = ban.user?.username ?? `Deleted user ${ban.userId}`;
            const isEditing = editingUserId === ban.userId;
            return (
              <div key={ban.userId} className="rounded-lg border border-foreground/10 bg-foreground/5 p-3 space-y-2">
                <div className="flex items-center gap-3">
                  <UserAvatar
                    user={ban.user}
                    name={name}
                    size="md"
                    avatarClassName="w-9 h-9 border border-foreground/10"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">{name}</div>
                    <div className="truncate text-xs text-foreground/45">
                      Banned {formatDate(ban.createdAt)}
                      {ban.bannedBy ? ` by ${ban.bannedBy.username}` : ""} ·{" "}
                      {ban.expiresAt ? `until ${formatDate(ban.expiresAt)}` : "permanent"} · ID {ban.userId}
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setUnbanning(ban)} className="shrink-0 text-xs">
                    Unban
                  </Button>
                </div>

                {ban.reason ? (
                  <p className="text-xs text-foreground/60">
                    <span className="font-semibold text-foreground/70">Told them: </span>
                    {ban.reason}
                  </p>
                ) : null}

                {isEditing ? (
                  <div className="space-y-2">
                    <Textarea
                      value={noteDraft}
                      maxLength={MAX_BAN_NOTE_LENGTH}
                      onChange={(event) => setNoteDraft(event.target.value)}
                      placeholder="A note for the other moderators"
                      aria-label={`Note about ${name}`}
                      autoFocus
                    />
                    <div className="flex items-center justify-end gap-2">
                      <span className="mr-auto text-[11px] text-foreground/40">
                        {noteDraft.length}/{MAX_BAN_NOTE_LENGTH}
                      </span>
                      <Button size="sm" variant="ghost" disabled={isSavingNote} onClick={() => setEditingUserId(null)}>
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        disabled={isSavingNote}
                        onClick={() => void saveNote(ban)}
                        className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
                        {isSavingNote ? "Saving..." : "Save Note"}
                      </Button>
                    </div>
                  </div>
                ) : ban.note ? (
                  <div className="group flex items-start gap-2 rounded-md bg-amber-500/10 px-2.5 py-2 text-xs text-foreground/80">
                    <StickyNote size={13} className="mt-0.5 shrink-0 text-amber-400" />
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-pre-wrap break-words">{ban.note}</p>
                      {ban.noteUpdatedBy ? (
                        <p className="mt-1 text-[11px] text-foreground/40">
                          {ban.noteUpdatedBy.username}, {formatDate(ban.noteUpdatedAt)}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => startEditing(ban)}
                      aria-label={`Edit the note about ${name}`}
                      className="shrink-0 rounded p-1 text-foreground/50 hover:bg-foreground/10 hover:text-foreground">
                      <Pencil size={12} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => startEditing(ban)}
                    className="flex items-center gap-1.5 text-xs text-foreground/50 hover:text-foreground">
                    <StickyNote size={12} /> Add a note
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <UnbanDialog
        ban={unbanning}
        onCancel={() => setUnbanning(null)}
        onConfirm={(unhideMessages) => {
          if (unbanning) void unban(unbanning, unhideMessages);
          setUnbanning(null);
        }}
      />
    </div>
  );
}

/** confirm lifting a ban, and whether what was hidden with it shows again */
function UnbanDialog({
  ban,
  onCancel,
  onConfirm,
}: {
  ban: IServerBan | null;
  onCancel: () => void;
  onConfirm: (unhideMessages: boolean) => void;
}) {
  const [unhide, setUnhide] = useState(false);
  useEffect(() => setUnhide(false), [ban?.userId]);

  return (
    <GlassModal open={ban !== null} onOpenChange={(open) => !open && onCancel()}>
      <GlassModalContent className="sm:max-w-[425px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">Unban {ban?.user?.username ?? "them"}?</GlassModalTitle>
          <GlassModalDescription>
            They can be invited back to the server again. They are not added back by this.
          </GlassModalDescription>
        </GlassModalHeader>
        <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground/70">
          <Checkbox className="mt-0.5" checked={unhide} onCheckedChange={(next) => setUnhide(next === true)} />
          <span>
            Show their hidden messages again
            <span className="block text-xs text-foreground/45">Otherwise they stay collapsed in the log.</span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => onConfirm(unhide)}>
            Unban
          </Button>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
