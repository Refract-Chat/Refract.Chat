import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "../ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { beamCountries } from "./beamCountries";

export function BeamCountrySelect({ value, onValueChange }: { value: string; onValueChange: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const country = beamCountries.find(({ code }) => code === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id="beam-country"
          type="button"
          variant="outline"
          aria-label="Beam weather country"
          className="w-full min-w-0 justify-between font-normal">
          <span className="truncate">{country?.name ?? "Choose country"}</span>
          <ChevronsUpDown className="size-4 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Choose country or territory"
        className="w-[var(--radix-popover-trigger-width)] overflow-hidden p-0">
        <Command>
          <CommandInput aria-label="Search countries" placeholder="Search countries..." autoComplete="off" />
          <CommandList className="h-60 max-h-[calc(var(--radix-popover-content-available-height)-3rem)] overscroll-contain">
            <CommandEmpty>No countries found.</CommandEmpty>
            <CommandGroup>
              {beamCountries.map(({ code, name }) => (
                <CommandItem
                  key={code}
                  value={name}
                  keywords={[code]}
                  onSelect={() => {
                    if (code !== value) onValueChange(code);
                    setOpen(false);
                  }}
                  className="cursor-pointer py-2">
                  <Check className={`size-4 ${code === value ? "opacity-100" : "opacity-0"}`} aria-hidden="true" />
                  <span>{name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
