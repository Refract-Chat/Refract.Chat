import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { CODE_LANGUAGES, findCodeLanguage } from "@refract-chat/sdk";

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "./ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "./ui/popover";

interface CodeLanguagePickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the language the block names now, by any of its names; null for plain text */
  current: string | null;
  /** an id from CODE_LANGUAGES, or null for plain text */
  onPick: (language: string | null) => void;
  /** where focus goes once it closes, instead of back to whatever opened it */
  onCloseAutoFocus: (event: Event) => void;
  /** what the list opens above */
  anchor: ReactNode;
}

/** A searchable list of the languages a code block can be coloured as, found by any of their names. */
export function CodeLanguagePicker({
  open,
  onOpenChange,
  current,
  onPick,
  onCloseAutoFocus,
  anchor,
}: CodeLanguagePickerProps) {
  const selected = findCodeLanguage(current)?.id ?? null;
  const item = (id: string | null, label: string, keywords: readonly string[]) => (
    <CommandItem
      key={id ?? "plain"}
      value={label}
      keywords={[...keywords]}
      onSelect={() => {
        onPick(id);
        onOpenChange(false);
      }}
      className="cursor-pointer">
      <span className="flex-1 truncate">{label}</span>
      {selected === id && <Check size={14} className="text-primary" />}
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{anchor}</PopoverAnchor>
      <PopoverContent side="top" align="start" className="w-60 p-0" onCloseAutoFocus={onCloseAutoFocus}>
        <Command loop>
          <CommandInput placeholder="Find a language" aria-label="Code block language" />
          <CommandList className="custom-scrollbar">
            <CommandEmpty>No language by that name.</CommandEmpty>
            <CommandGroup heading="Code block language">
              {item(null, "Plain text", ["text", "none", "plaintext"])}
              {CODE_LANGUAGES.map((language) => item(language.id, language.label, [language.id, ...language.aliases]))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
