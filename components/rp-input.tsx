"use client";

import { forwardRef, useState, type ComponentPropsWithoutRef } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatRupiahInput, parseRupiahInput } from "@/lib/rupiah-input";

type RupiahInputProps = Omit<
  ComponentPropsWithoutRef<"input">,
  "type" | "value" | "defaultValue" | "onChange"
> & {
  /** Nilai mentah: digit polos, desimal memakai titik (mis. "10000" / "10000.5"). */
  value?: string | number | null;
  defaultValue?: string | number | null;
  /** Dipanggil dengan nilai mentah setiap kali isi berubah. */
  onValueChange?: (raw: string) => void;
  /** Tampilkan prefix "Rp." di depan input. Default true. */
  withPrefix?: boolean;
  /** Izinkan desimal: tampilan memakai koma, nilai mentah tetap memakai titik. */
  allowDecimal?: boolean;
  wrapperClassName?: string;
};

/**
 * Input Rupiah untuk dashboard (bukan POS): prefix "Rp." dan format
 * ribuan otomatis (10000 -> 10.000). Jika `name` diisi, nilai yang
 * terkirim ke form (FormData) adalah hidden input berisi digit mentah.
 */
export const RupiahInput = forwardRef<HTMLInputElement, RupiahInputProps>(
  function RupiahInput(
    {
      value,
      defaultValue,
      onValueChange,
      withPrefix = true,
      allowDecimal = false,
      wrapperClassName,
      className,
      name,
      inputMode,
      ...props
    },
    ref,
  ) {
    const isControlled = value !== undefined;
    const [internalRaw, setInternalRaw] = useState(() =>
      defaultValue === null || defaultValue === undefined ? "" : String(defaultValue),
    );
    const raw = isControlled
      ? value === null || value === undefined
        ? ""
        : String(value)
      : internalRaw;

    return (
      <div className={cn("relative", wrapperClassName)}>
        {withPrefix && (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 select-none font-medium text-muted-foreground">
            Rp.
          </span>
        )}
        <Input
          {...props}
          ref={ref}
          type="text"
          inputMode={inputMode ?? (allowDecimal ? "decimal" : "numeric")}
          autoComplete="off"
          value={formatRupiahInput(raw)}
          onChange={(e) => {
            const nextRaw = parseRupiahInput(e.target.value, allowDecimal);
            if (!isControlled) setInternalRaw(nextRaw);
            onValueChange?.(nextRaw);
          }}
          className={cn(withPrefix && "pl-11", className)}
        />
        {name && <input type="hidden" name={name} value={raw} />}
      </div>
    );
  },
);
