import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import type { IThirdPartyNotices } from "@refract-chat/sdk";

import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { electronAPI } from "../../lib/electron";
import { Input } from "../ui/input";
import { InfoHint } from "../ui/info-hint";

const AGPL_URL = "https://www.gnu.org/licenses/agpl-3.0.html";

const buildRef = [import.meta.env.BUILD_GIT_BRANCH, import.meta.env.BUILD_GIT_COMMIT].filter(Boolean).join(" · ");

/** one package with its licence text resolved, so lists from several files can be merged */
type Notice = {
  name: string;
  version: string;
  license: string;
  url: string | null;
  author: string | null;
  body: string | null;
};

/**
 * What this app is, where its source is, and the licences of the third-party
 * code it ships. The source link is the instance's: a modified instance must
 * offer its own source (AGPL), and points `config.sourceCodeUrl` at it.
 */
export function AboutSettings() {
  const { sourceCodeUrl } = useInstanceConfig();
  const [showLicences, setShowLicences] = useState(false);

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="space-y-4">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Refract.Chat</h3>
        <div className="bg-foreground/5 p-4 rounded-lg border border-foreground/5 space-y-3">
          <div>
            <h4 className="text-foreground font-medium">Version {import.meta.env.BUILD_VERSION ?? "1.0.0"}</h4>
            {buildRef && <p className="text-foreground/50 text-sm font-mono select-text">{buildRef}</p>}
          </div>
          <p className="text-foreground/70 text-sm">
            Refract.Chat is free software: you can use, study, share and change it under the terms of the{" "}
            <a href={AGPL_URL} target="_blank" rel="noreferrer" className="underline hover:text-foreground">
              GNU Affero General Public License v3.0 or later
            </a>
            . Its SDK is MIT-licensed.
          </p>
          <a
            href={sourceCodeUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground underline hover:text-foreground/80">
            Source code for this instance
            <ExternalLink size={14} aria-hidden />
          </a>
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-center mb-4">
          <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider">Third-party licences</h3>
          <InfoHint>
            Refract.Chat is built on open source software from many other projects. Each keeps its own licence.
          </InfoHint>
        </div>
        {showLicences ? (
          <ThirdPartyLicences />
        ) : (
          <button
            type="button"
            onClick={() => setShowLicences(true)}
            className="bg-foreground/10 hover:bg-foreground/15 text-foreground px-3 py-2 rounded-md text-sm font-medium transition-colors">
            Show licences
          </button>
        )}
      </div>
    </div>
  );
}

/** the files the build wrote: the web app's, and in the desktop app its own on top */
async function loadNotices(): Promise<Notice[]> {
  const files = ["licenses/third-party.json", ...(electronAPI.isElectron() ? ["licenses/desktop.json"] : [])];
  const lists = await Promise.all(
    files.map(async (file) => {
      const response = await fetch(`${import.meta.env.BASE_URL}${file}`);
      // a dev server has no build output; show what there is rather than nothing
      if (!response.ok) return [];
      const notices = (await response.json()) as IThirdPartyNotices;
      return notices.packages.map(({ text, ...entry }) => ({
        ...entry,
        body: text === null ? null : (notices.texts[text] ?? null),
      }));
    }),
  );
  return lists.flat().sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function ThirdPartyLicences() {
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadNotices()
      .then((loaded) => !cancelled && setNotices(loaded))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!notices || !needle) return notices;
    return notices.filter(
      (notice) => notice.name.toLowerCase().includes(needle) || notice.license.toLowerCase().includes(needle),
    );
  }, [notices, query]);

  if (failed) return <p className="text-foreground/50 text-sm">The licence list couldn't be loaded.</p>;
  if (!shown) return <p className="text-foreground/50 text-sm">Loading…</p>;
  if (!notices?.length)
    return <p className="text-foreground/50 text-sm">This build has no licence list. Release builds include one.</p>;

  return (
    <div className="space-y-3">
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={`Search ${notices.length} packages`}
        aria-label="Search third-party licences"
      />
      <ul className="max-h-[50vh] overflow-y-auto custom-scrollbar rounded-lg border border-foreground/10 divide-y divide-foreground/10">
        {shown.map((notice) => {
          const key = `${notice.name}@${notice.version}`;
          const open = expanded === key;
          return (
            <li key={key}>
              <button
                type="button"
                onClick={() => setExpanded(open ? null : key)}
                aria-expanded={open}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-foreground/5 transition-colors">
                {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                <span className="flex-1 min-w-0 truncate text-foreground">
                  {notice.name}
                  {notice.version && <span className="text-foreground/40"> {notice.version}</span>}
                </span>
                <span className="shrink-0 text-foreground/50 text-xs">{notice.license}</span>
              </button>
              {open && <NoticeBody notice={notice} />}
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-3 py-2 text-sm text-foreground/50">No packages match.</li>}
      </ul>
    </div>
  );
}

function NoticeBody({ notice }: { notice: Notice }) {
  return (
    <div className="px-3 pb-3 space-y-2">
      {notice.url && (
        <a
          href={notice.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-foreground/60 underline hover:text-foreground break-all">
          {notice.url}
          <ExternalLink size={12} aria-hidden />
        </a>
      )}
      {notice.body ? (
        <pre className="whitespace-pre-wrap break-words text-xs text-foreground/70 bg-foreground/5 rounded-md p-3 font-mono select-text">
          {notice.body}
        </pre>
      ) : (
        <p className="text-xs text-foreground/60">
          This package is published under {notice.license}
          {notice.author && <> by {notice.author}</>} without a licence file of its own; the licence's standard text
          applies.
        </p>
      )}
    </div>
  );
}
