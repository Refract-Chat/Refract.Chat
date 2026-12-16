"use client";

import * as React from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";

import { cn } from "./utils";

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  // the thumbs carry role="slider", so they are what gets named
  "aria-label": ariaLabel,
  formatValue,
  showValueTooltip = true,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & {
  formatValue?: (value: number) => string;
  showValueTooltip?: boolean;
}) {
  const getPercentLabel = React.useCallback(
    (rawValue: number) => {
      if (formatValue) return formatValue(rawValue);
      const range = max - min;
      if (range <= 0) return "0%";

      const normalized = ((rawValue - min) / range) * 100;
      const bounded = Math.max(0, Math.min(100, normalized));
      return `${Math.round(bounded)}%`;
    },
    [max, min, formatValue],
  );

  const _values = React.useMemo(
    () => (Array.isArray(value) ? value : Array.isArray(defaultValue) ? defaultValue : [min, max]),
    [value, defaultValue, min, max],
  );

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={cn(
        "relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col",
        className,
      )}
      {...props}>
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          "bg-black/30 relative grow overflow-hidden rounded-full data-[orientation=horizontal]:h-2 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-2",
        )}>
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn(
            "bg-[var(--button-bg)] absolute data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full",
          )}
        />
      </SliderPrimitive.Track>
      {Array.from({ length: _values.length }, (_, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          data-value={showValueTooltip ? getPercentLabel(_values[index]) : undefined}
          aria-label={ariaLabel}
          aria-valuetext={formatValue?.(_values[index])}
          key={index}
          className={cn(
            "group relative block h-4 w-4 rounded-full border-2 border-[var(--button-bg)] bg-white ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 hover:scale-110 cursor-grab active:cursor-grabbing shadow-lg",
            showValueTooltip &&
              "after:pointer-events-none after:absolute after:left-1/2 after:-translate-x-1/2 after:-translate-y-1 after:bottom-full after:rounded-md after:border after:border-[color:var(--border)] after:bg-[var(--popover)] after:text-[var(--popover-foreground)] after:px-1.5 after:py-0.5 after:text-[10px] after:font-semibold after:leading-none after:whitespace-nowrap after:opacity-0 after:transition-opacity after:content-[attr(data-value)] before:pointer-events-none before:absolute before:left-1/2 before:-translate-x-1/2 before:bottom-[calc(100%_-_2px)] before:h-0 before:w-0 before:border-x-4 before:border-x-transparent before:border-t-4 before:border-t-[var(--popover)] before:opacity-0 before:transition-opacity hover:after:opacity-100 hover:before:opacity-100 focus-visible:after:opacity-100 focus-visible:before:opacity-100 active:after:opacity-100 active:before:opacity-100",
          )}
        />
      ))}
    </SliderPrimitive.Root>
  );
}

export { Slider };
