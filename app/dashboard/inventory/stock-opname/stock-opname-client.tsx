"use client";

import { useState, useRef, useEffect, useMemo, useCallback, memo, useDeferredValue } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useForm,
  FormProvider,
} from "react-hook-form";
import {
  Plus,
  Trash2,
  Check,
  AlertCircle,
  PackagePlus,
  Loader2,
  Upload,
  RefreshCw,
  ArrowRight,
  ArrowLeft,
  FileText,
  Send,
  X,
  AlertTriangle,
  Download,
  Search,
} from "lucide-react";
import { Highlight } from "@/components/highlight";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  createSesiOpname,
  saveOpnameDraft,
  applyOpname,
  batalkanOpname,
  hapusBarisOpname,
  hapusSemuaBarisOpname,
} from "./actions";
import { z } from "zod";
import ImportCSVModal from "@/components/import-csv-modal";
import { exportToCSV, generateOpnameTemplate, yieldToPaint, type OpnameGroupBy } from "@/lib/export-utils";

/* ------------------------------------------------------------------ */
/*  Zod schemas                                                        */
/* ------------------------------------------------------------------ */

const startSchema = z.object({
  tgl_sesi: z.string().min(1, "Tanggal harus diisi"),
  keterangan: z.string().optional(),
});

type StartFormValues = z.infer<typeof startSchema>;

/* ------------------------------------------------------------------ */
/*  Inline zodResolver                                                 */
/* ------------------------------------------------------------------ */

function makeResolver(schema: z.ZodType) {
  return (values: unknown) => {
    const result = schema.safeParse(values);
    if (result.success) {
      return { values: result.data, errors: {} };
    }
    const fieldErrors: Record<string, { type: string; message: string }> = {};
    for (const issue of result.error.issues) {
      const path = issue.path.join(".");
      if (!fieldErrors[path]) {
        fieldErrors[path] = { type: "validation", message: issue.message };
      }
    }
    return { values: {} as Record<string, never>, errors: fieldErrors };
  };
}

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface Product {
  id: number;
  nama_produk: string;
  stok: number | null;
  stok_gudang: number | null;
  barcode: string | null;
  sku?: string | null;
  harga_pokok_avco?: number | null;
  lokasi_area: { nama: string } | null;
  merk: { nama: string } | null;
  kategori: { nama: string } | null;
}

interface SesiInfo {
  id: string;
  no_sesi: string;
  tgl_sesi: string;
  keterangan: string | null;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const inputBase =
  "w-full h-9 rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/20 focus-visible:border-primary disabled:opacity-50 disabled:cursor-not-allowed";

const KLASIFIKASI_OPTIONS = [
  { value: "", label: "-" },
  { value: "KELEBIHAN", label: "Kelebihan" },
  { value: "SALAH_CATAT", label: "Salah Catat" },
  { value: "RUSAK", label: "Rusak" },
  { value: "HILANG", label: "Hilang" },
  { value: "LAINNYA", label: "Lainnya" },
];

function formatIDR(n: number): string {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
  }).format(n);
}

function formatDate(d: string): string {
  return new Date(d + "T00:00:00").toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/* ------------------------------------------------------------------ */
/*  ProductCombo — search-and-select combobox                          */
/* ------------------------------------------------------------------ */

function ProductCombo({
  selectedProductId,
  products,
  onSelect,
  highlightQuery = "",
}: {
  selectedProductId: number;
  products: Product[];
  onSelect: (product: Product) => void;
  highlightQuery?: string;
}) {
  const [searchText, setSearchText] = useState("");
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const prevProductIdRef = useRef<number | undefined>(undefined);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId),
    [selectedProductId, products]
  );

  useEffect(() => {
    if (selectedProduct && selectedProductId !== prevProductIdRef.current) {
      setSearchText(selectedProduct.nama_produk);
    }
    prevProductIdRef.current = selectedProductId;
  }, [selectedProductId, selectedProduct]);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        inputRef.current &&
        !inputRef.current.contains(e.target as Node) &&
        listRef.current &&
        !listRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  const filtered = useMemo(() => {
    if (!searchText.trim()) return products.slice(0, 50);
    const q = searchText.toLowerCase();
    return products
      .filter(
        (p) =>
          p.nama_produk.toLowerCase().includes(q) ||
          p.barcode?.toLowerCase().includes(q) ||
          p.sku?.toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [searchText, products]);

  const selectProduct = useCallback(
    (product: Product) => {
      setSearchText(product.nama_produk);
      setOpen(false);
      onSelect(product);
    },
    [onSelect]
  );

  const handleInputChange = (value: string) => {
    setSearchText(value);
    setHighlightIdx(0);
    setOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (searchText) {
        const exactMatch = products.find(
          (p) => p.barcode === searchText || p.sku === searchText
        );
        if (exactMatch) {
          selectProduct(exactMatch);
          return;
        }
      }
      if (!open) {
        setOpen(true);
        return;
      }
      if (filtered[highlightIdx]) {
        selectProduct(filtered[highlightIdx]);
      }
      return;
    }
    if (!open) {
      if (e.key === "ArrowDown") {
        setOpen(true);
        e.preventDefault();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlightIdx((i) => Math.min(i + 1, filtered.length - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlightIdx((i) => Math.max(i - 1, 0));
        break;
      case "Escape":
        setOpen(false);
        break;
    }
  };

  // Saat input tidak sedang diedit dan ada kata kunci pencarian, teks nama produk
  // diganti lapisan Highlight agar kata yang dicari terlihat ditandai.
  const showHighlight =
    !focused && highlightQuery.trim().length > 0 && !!selectedProduct && !!searchText;

  return (
    <div className="relative w-full min-w-0">
      {showHighlight && selectedProduct && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center px-3 text-sm overflow-hidden rounded-md"
        >
          <span className="truncate">
            <Highlight text={selectedProduct.nama_produk} query={highlightQuery} />
          </span>
        </div>
      )}
      <input
        ref={inputRef}
        value={searchText}
        onChange={(e) => handleInputChange(e.target.value)}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={handleKeyDown}
        placeholder="Cari produk..."
        className={inputBase + " tabular-nums" + (showHighlight ? " text-transparent" : "")}
        autoComplete="off"
      />
      {selectedProduct && selectedProduct.sku && (
        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
          {selectedProduct.sku}
        </span>
      )}
      {open && filtered.length > 0 && (
        <div
          ref={listRef}
          className="absolute z-20 top-full left-0 right-0 mt-1 bg-background border border-border rounded-md shadow-[0_8px_24px_rgba(0,55,112,0.08)] max-h-56 overflow-y-auto"
        >
          {filtered.map((p, i) => (
            <button
              type="button"
              key={p.id}
              className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 transition-colors ${
                i === highlightIdx
                  ? "bg-primary/10 text-primary"
                  : "hover:bg-muted text-foreground"
              }`}
              onMouseDown={() => selectProduct(p)}
              onMouseEnter={() => setHighlightIdx(i)}
            >
              <span className="truncate">{p.nama_produk}</span>
              <span className="text-[11px] text-muted-foreground tabular-nums shrink-0 flex flex-col items-end gap-0">
                <span>Disp: {p.stok ?? 0} / Gdg: {p.stok_gudang ?? 0}</span>
                {p.lokasi_area?.nama && <span className="text-[10px]">{p.lokasi_area.nama}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
      {open && filtered.length === 0 && (
        <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-background border border-border rounded-md shadow-md p-3 text-sm text-muted-foreground">
          Tidak ada produk ditemukan
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  STEP 1 — Mulai Sesi                                                */
/* ------------------------------------------------------------------ */

function Step1({ onStart, loading }: { onStart: (v: StartFormValues) => void; loading: boolean }) {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });

  const form = useForm<StartFormValues>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: makeResolver(startSchema) as any,
    mode: "onSubmit",
    defaultValues: { tgl_sesi: today, keterangan: "" },
  });

  return (
    <div className="flex flex-col items-center justify-center py-12 px-6">
      <FileText className="w-14 h-14 text-primary/30 mb-4" />
      <h2 className="text-xl font-light tracking-tight text-foreground mb-1">
        Mulai Sesi Stok Opname
      </h2>
      <p className="text-sm text-muted-foreground mb-8 text-center max-w-md">
        Buat sesi baru untuk mencatat hasil penghitungan fisik stok.
        Stok sistem akan di-snapshot saat Anda menyimpan draft.
      </p>

      <FormProvider {...form}>
        <form
          onSubmit={form.handleSubmit(onStart)}
          className="w-full max-w-sm flex flex-col gap-5"
        >
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="tgl_sesi"
              className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider"
            >
              Tanggal Opname <span className="text-destructive">*</span>
            </label>
            <input
              id="tgl_sesi"
              type="date"
              {...form.register("tgl_sesi")}
              className="h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/20 focus-visible:border-primary"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="keterangan"
              className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider"
            >
              Keterangan (opsional)
            </label>
            <input
              id="keterangan"
              {...form.register("keterangan")}
              placeholder="Contoh: Opname bulanan Agustus 2026"
              className="h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/20 focus-visible:border-primary"
            />
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="rounded-full px-8 h-11 w-full bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm disabled:opacity-50 disabled:cursor-not-allowed mt-2"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Membuat Sesi...
              </>
            ) : (
              <>
                Mulai Opname
                <ArrowRight className="w-4 h-4 ml-2" />
              </>
            )}
          </Button>
        </form>
      </FormProvider>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  STEP 2 — Input Fisik                                               */
/* ------------------------------------------------------------------ */

interface Step2Item {
  id?: number;
  id_produk: number;
  stok_sistem: number;
  stok_sistem_gudang: number;
  stok_fisik: number;
  stok_fisik_gudang: number;
  klasifikasi: string;
  keterangan: string;
  dihitung?: boolean;
}

function emptyOpnameRow(): Step2Item {
  return {
    id_produk: 0,
    stok_sistem: 0,
    stok_sistem_gudang: 0,
    stok_fisik: 0,
    stok_fisik_gudang: 0,
    klasifikasi: "",
    keterangan: "",
    dihitung: false,
  };
}

/* ------------------------------------------------------------------ */
/*  OpnameRow — baris tabel Step 2 (di-memo agar ketikan hanya me-     */
/*  render ulang baris yang berubah, bukan seluruh tabel).             */
/* ------------------------------------------------------------------ */

const OpnameRow = memo(function OpnameRow({
  item,
  idx,
  displayIdx,
  product,
  products,
  onSelectProduct,
  onUpdateItem,
  onRemoveItem,
  highlightQuery = "",
  onKeteranganFocus,
  onKeteranganBlur,
  canRemove,
  rowRef,
  virtualIndex,
}: {
  item: Step2Item;
  idx: number;
  displayIdx: number;
  product: Product | undefined;
  products: Product[];
  onSelectProduct: (idx: number, product: Product) => void;
  onUpdateItem: (idx: number, field: keyof Step2Item, value: number | string) => void;
  onRemoveItem: (idx: number) => void;
  highlightQuery?: string;
  onKeteranganFocus?: (rowKey: string) => void;
  onKeteranganBlur?: () => void;
  canRemove: boolean;
  rowRef?: (el: HTMLTableRowElement | null) => void;
  virtualIndex: number;
}) {
  const selisih = (item.stok_fisik || 0) - (item.stok_sistem || 0);
  const selisihGudang = (item.stok_fisik_gudang || 0) - (item.stok_sistem_gudang || 0);

  return (
    <tr
      ref={rowRef}
      data-index={virtualIndex}
      className="border-b border-border/40 hover:bg-muted/20 transition-colors"
    >
      <td className="text-center text-sm text-muted-foreground tabular-nums px-2 py-2 align-top pt-4">
        {displayIdx}
      </td>
      <td className="px-2 py-2">
        <ProductCombo
          selectedProductId={item.id_produk}
          products={products}
          onSelect={(p) => onSelectProduct(idx, p)}
          highlightQuery={highlightQuery}
        />
      </td>
      <td className="px-2 py-2 text-sm text-muted-foreground align-top pt-4">
        {product?.lokasi_area?.nama || "-"}
      </td>
      <td className="px-2 py-2 text-center align-top pt-4">
        <div className="flex items-center justify-center gap-1">
          <span className="tabular-nums font-medium text-[13px] text-foreground">{item.stok_sistem || 0}</span>
          <span className="text-muted-foreground">/</span>
          <span className="tabular-nums font-medium text-[13px] text-foreground">{item.stok_sistem_gudang || 0}</span>
        </div>
      </td>
      <td className="px-2 py-2">
        <div className="flex items-center justify-center gap-1">
          <input
            type="number"
            min={0}
            step="any"
            value={Number.isFinite(item.stok_fisik) ? item.stok_fisik : ""}
            onChange={(e) => onUpdateItem(idx, "stok_fisik", parseFloat(e.target.value) || 0)}
            className={inputBase + " tabular-nums font-medium text-center w-14 px-1 text-[13px]"}
            title="Fisik Display"
          />
          <span className="text-muted-foreground">/</span>
          <input
            type="number"
            min={0}
            step="any"
            value={Number.isFinite(item.stok_fisik_gudang) ? item.stok_fisik_gudang : ""}
            onChange={(e) => onUpdateItem(idx, "stok_fisik_gudang", parseFloat(e.target.value) || 0)}
            className={inputBase + " tabular-nums font-medium text-center w-14 px-1 text-[13px]"}
            title="Fisik Gudang"
          />
        </div>
      </td>
      <td className="px-2 py-2 text-center align-top pt-4">
        <div className="flex items-center justify-center gap-1">
          <span
            className={`tabular-nums font-semibold px-1.5 py-0.5 rounded-full text-[11px] ${
              selisih > 0
                ? "bg-emerald-50 text-emerald-600"
                : selisih < 0
                ? "bg-destructive/10 text-destructive"
                : "bg-muted text-muted-foreground"
            }`}
            title="Selisih Display"
          >
            {selisih > 0 ? `+${selisih}` : selisih}
          </span>
          <span
            className={`tabular-nums font-semibold px-1.5 py-0.5 rounded-full text-[11px] ${
              selisihGudang > 0
                ? "bg-emerald-50 text-emerald-600"
                : selisihGudang < 0
                ? "bg-destructive/10 text-destructive"
                : "bg-muted text-muted-foreground"
            }`}
            title="Selisih Gudang"
          >
            {selisihGudang > 0 ? `+${selisihGudang}` : selisihGudang}
          </span>
        </div>
      </td>
      <td className="px-2 py-2">
        <select
          value={item.klasifikasi || ""}
          onChange={(e) => onUpdateItem(idx, "klasifikasi", e.target.value)}
          className={inputBase + " h-9 text-center"}
        >
          {KLASIFIKASI_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </td>
      <td className="px-2 py-2">
        <input
          value={item.keterangan || ""}
          onChange={(e) => onUpdateItem(idx, "keterangan", e.target.value)}
          onFocus={() =>
            onKeteranganFocus?.(item.id_produk > 0 ? `p-${item.id_produk}` : `new-${idx}`)
          }
          onBlur={() => onKeteranganBlur?.()}
          placeholder="Catatan"
          className={inputBase}
        />
      </td>
      <td className="px-2 py-2 text-center align-top pt-4">
        <Tooltip label={canRemove ? "Hapus baris ini" : "Minimal 1 baris harus ada"}>
          <span className="inline-flex">
            <button
              type="button"
              aria-label="Hapus baris"
              onClick={() => onRemoveItem(idx)}
              disabled={!canRemove}
              className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </span>
        </Tooltip>
      </td>
    </tr>
  );
});

function Step2({
  sesi,
  products,
  items,
  setItems,
  onBack,
  onReview,
  onCancel,
}: {
  sesi: SesiInfo;
  products: Product[];
  items: Step2Item[];
  setItems: React.Dispatch<React.SetStateAction<Step2Item[]>>;
  onBack: () => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [serverError, setServerError] = useState("");
  const [success, setSuccess] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [autoRemovedCount, setAutoRemovedCount] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [filterMerk, setFilterMerk] = useState("all");
  const [filterArea, setFilterArea] = useState("all");
  const [filterKategori, setFilterKategori] = useState("all");
  const [groupBy, setGroupBy] = useState<OpnameGroupBy>("area");
  // Filter tampilan tabel saja (tidak dipakai untuk cetak template).
  const [urutanAbjad, setUrutanAbjad] = useState<"az" | "za">("az");
  const [filterMerkTabel, setFilterMerkTabel] = useState("all");
  const [filterAreaTabel, setFilterAreaTabel] = useState("all");
  const [filterKategoriTabel, setFilterKategoriTabel] = useState("all");
  const [filterKeteranganTabel, setFilterKeteranganTabel] = useState("all");
  const [searchTabel, setSearchTabel] = useState("");
  const deferredSearchTabel = useDeferredValue(searchTabel);
  // Baris yang kolom Keterangannya sedang diedit tetap ditampilkan agar
  // baris tidak hilang satu per satu huruf saat filter Keterangan aktif.
  const [editingKeteranganKey, setEditingKeteranganKey] = useState<string | null>(null);

  // Ref dipakai handler stabil (useCallback) agar baris memo tidak ikut
  // render ulang setiap ada ketikan.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const dirtyRef = useRef(false);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  const inFlightRef = useRef(false);
  const hapusBerjalanRef = useRef(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSaveRef = useRef<() => Promise<void>>(async () => {});

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  // Opsi keterangan terbentuk otomatis dari isi kolom Keterangan.
  // Kunci pembanding memakai huruf kecil, jadi "DONE" dan "done" dianggap sama.
  const keteranganOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      const teks = (item.keterangan || "").trim();
      if (!teks) continue;
      const key = teks.toLowerCase();
      if (!map.has(key)) map.set(key, teks);
    }
    return Array.from(map.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "id", { sensitivity: "base" }));
  }, [items]);

  const KETERANGAN_KOSONG = "__kosong__";

  useEffect(() => {
    if (editingKeteranganKey !== null) return;
    if (
      filterKeteranganTabel !== "all" &&
      filterKeteranganTabel !== KETERANGAN_KOSONG &&
      !keteranganOptions.some((o) => o.key === filterKeteranganTabel)
    ) {
      setFilterKeteranganTabel("all");
    }
  }, [filterKeteranganTabel, keteranganOptions, editingKeteranganKey]);

  const cocokFilterTampilan = useCallback(
    (item: Step2Item) => {
      if (item.id_produk <= 0) return true;
      const p = productById.get(item.id_produk);
      if (!p) return true;
      const merk = p.merk?.nama || "Tanpa Merk";
      const area = p.lokasi_area?.nama || "Tanpa Lokasi";
      const kategori = p.kategori?.nama || "Tanpa Kategori";
      const keterangan = (item.keterangan || "").trim();
      const cocokKeterangan =
        filterKeteranganTabel === "all" ||
        (filterKeteranganTabel === KETERANGAN_KOSONG
          ? keterangan === ""
          : keterangan.toLowerCase() === filterKeteranganTabel);
      return (
        (filterMerkTabel === "all" || merk === filterMerkTabel) &&
        (filterAreaTabel === "all" || area === filterAreaTabel) &&
        (filterKategoriTabel === "all" || kategori === filterKategoriTabel) &&
        cocokKeterangan
      );
    },
    [
      productById,
      filterMerkTabel,
      filterAreaTabel,
      filterKategoriTabel,
      filterKeteranganTabel,
    ]
  );

  const visibleItems = useMemo(() => {
    const q = deferredSearchTabel.trim().toLowerCase();
    const rows = items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item, idx }) => {
        const rowKey = item.id_produk > 0 ? `p-${item.id_produk}` : `new-${idx}`;
        if (rowKey === editingKeteranganKey) return true;
        if (!cocokFilterTampilan(item)) return false;
        if (!q) return true;
        const p = item.id_produk > 0 ? productById.get(item.id_produk) : undefined;
        if (!p) return false;
        return (
          p.nama_produk.toLowerCase().includes(q) ||
          (p.sku ?? "").toLowerCase().includes(q) ||
          (p.barcode ?? "").toLowerCase().includes(q)
        );
      });
    const namaProduk = ({ item }: { item: Step2Item }) => {
      const p = item.id_produk > 0 ? productById.get(item.id_produk) : undefined;
      return p?.nama_produk ?? "";
    };
    return [...rows].sort((a, b) => {
      // Baris tanpa produk (baris tambah baru) selalu di bawah.
      const aKosong = a.item.id_produk <= 0;
      const bKosong = b.item.id_produk <= 0;
      if (aKosong !== bKosong) return aKosong ? 1 : -1;
      if (aKosong && bKosong) return 0;
      const cmp = namaProduk(a).localeCompare(namaProduk(b), "id", { sensitivity: "base" });
      return urutanAbjad === "az" ? cmp : -cmp;
    });
  }, [items, cocokFilterTampilan, productById, urutanAbjad, editingKeteranganKey, deferredSearchTabel]);

  // Virtualisasi tabel: hanya baris yang terlihat di viewport yang dirender.
  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: visibleItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 8,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0]?.start ?? 0 : 0;
  const paddingBottom =
    virtualRows.length > 0
      ? rowVirtualizer.getTotalSize() - (virtualRows[virtualRows.length - 1]?.end ?? 0)
      : 0;

  const merkOptions = useMemo(
    () =>
      Array.from(new Set(products.map((p) => p.merk?.nama || "Tanpa Merk"))).sort((a, b) =>
        a.localeCompare(b, "id")
      ),
    [products]
  );
  const areaOptions = useMemo(
    () =>
      Array.from(new Set(products.map((p) => p.lokasi_area?.nama || "Tanpa Lokasi"))).sort((a, b) =>
        a.localeCompare(b, "id")
      ),
    [products]
  );
  const kategoriOptions = useMemo(
    () =>
      Array.from(new Set(products.map((p) => p.kategori?.nama || "Tanpa Kategori"))).sort((a, b) =>
        a.localeCompare(b, "id")
      ),
    [products]
  );

  const cocokFilterCetak = useCallback(
    (p: Product) => {
      const merk = p.merk?.nama || "Tanpa Merk";
      const area = p.lokasi_area?.nama || "Tanpa Lokasi";
      const kategori = p.kategori?.nama || "Tanpa Kategori";
      return (
        (filterMerk === "all" || merk === filterMerk) &&
        (filterArea === "all" || area === filterArea) &&
        (filterKategori === "all" || kategori === filterKategori)
      );
    },
    [filterMerk, filterArea, filterKategori]
  );

  const printProductCount = useMemo(() => {
    const ids = new Set(items.filter((i) => i.id_produk > 0).map((i) => i.id_produk));
    const base = ids.size > 0 ? products.filter((p) => ids.has(p.id)) : products;
    return base.filter(cocokFilterCetak).length;
  }, [items, products, cocokFilterCetak]);

  const addItem = () => {
    // Baris kosong belum berisi produk, jadi tidak perlu memicu auto-save.
    setItems((prev) => [
      ...prev,
      { id_produk: 0, stok_sistem: 0, stok_sistem_gudang: 0, stok_fisik: 0, stok_fisik_gudang: 0, klasifikasi: "", keterangan: "", dihitung: false },
    ]);
  };

  const removeItem = useCallback(async (idx: number) => {
    setServerError("");
    const target = itemsRef.current[idx];
    // Tahan auto-save selama hapus baris agar tidak balapan dengan simpan.
    hapusBerjalanRef.current = true;
    try {
      if (target?.id) {
        const res = await hapusBarisOpname(target.id);
        if (res?.error) {
          setServerError(res.error);
          return;
        }
      }
      const sisa = itemsRef.current.filter((_, i) => i !== idx);
      const masihAdaProduk = sisa.some((i) => i.id_produk > 0);
      setItems(sisa);
      setDirty(masihAdaProduk);
      dirtyRef.current = masihAdaProduk;
    } catch {
      setServerError("Koneksi terputus. Baris belum terhapus, coba lagi.");
    } finally {
      hapusBerjalanRef.current = false;
      if (dirtyRef.current && !inFlightRef.current) void autoSaveRef.current();
    }
  }, [setItems]);

  const updateItem = useCallback((idx: number, field: keyof Step2Item, value: number | string) => {
    setDirty(true);
    setItems((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {
              ...item,
              [field]: value,
              ...((field === "stok_fisik" || field === "stok_fisik_gudang") && { dihitung: true }),
            }
          : item
      )
    );
  }, [setItems]);

  const handleKeteranganBlur = useCallback(() => {
    setEditingKeteranganKey(null);
  }, []);

  // Tambah semua produk dengan fisik = stok sistem. Operator cukup mengubah
  // baris yang memang berbeda hasil hitungannya.
  const tambahSemuaProduk = () => {
    setDirty(true);
    setItems((prev) => {
      const sudahAda = new Set(prev.filter((i) => i.id_produk > 0).map((i) => i.id_produk));
      const baru = products
        .filter((p) => !sudahAda.has(p.id))
        .map((p) => ({
          id_produk: p.id,
          stok_sistem: p.stok ?? 0,
          stok_sistem_gudang: p.stok_gudang ?? 0,
          stok_fisik: p.stok ?? 0,
          stok_fisik_gudang: p.stok_gudang ?? 0,
          klasifikasi: "",
          keterangan: "",
          dihitung: false,
        }));
      // Buang baris kosong (id_produk = 0) agar daftar rapi.
      return [...prev.filter((i) => i.id_produk > 0), ...baru];
    });
  };

  const hapusSemuaProduk = async () => {
    if (items.filter((i) => i.id_produk > 0).length === 0) return;
    if (!window.confirm("Hapus semua produk dari daftar stok opname ini?")) return;
    setServerError("");
    hapusBerjalanRef.current = true;
    try {
      const res = await hapusSemuaBarisOpname(sesi.id);
      if (res?.error) {
        setServerError(res.error);
        return;
      }
      setItems([emptyOpnameRow()]);
      setDirty(false);
      dirtyRef.current = false;
      try {
        localStorage.removeItem(`opname-draft-${sesi.id}`);
      } catch {
        // Abaikan.
      }
    } catch {
      setServerError("Koneksi terputus. Daftar belum terhapus, coba lagi.");
    } finally {
      hapusBerjalanRef.current = false;
    }
  };

  const buildPayload = (list: Step2Item[]) =>
    list
      .filter((i) => i.id_produk > 0)
      .map((i) => ({
        id_produk: i.id_produk,
        stok_fisik: i.stok_fisik,
        stok_fisik_gudang: i.stok_fisik_gudang,
        klasifikasi: i.klasifikasi || null,
        keterangan: i.keterangan,
        dihitung: i.dihitung !== false,
      }));

  const validasiLokal = (validItems: Step2Item[]): string | null => {
    if (validItems.length === 0) return "Tidak ada produk yang dipilih";
    const seen = new Set<number>();
    for (const it of validItems) {
      if (seen.has(it.id_produk)) return "Ada produk yang sama lebih dari satu baris";
      seen.add(it.id_produk);
      if (!Number.isFinite(it.stok_fisik) || it.stok_fisik < 0) return "Fisik Display tidak boleh negatif";
      if (!Number.isFinite(it.stok_fisik_gudang) || it.stok_fisik_gudang < 0) return "Fisik Gudang tidak boleh negatif";
    }
    return null;
  };

  // ---- Auto-save ----
  // Simpan otomatis 1 detik setelah user berhenti mengetik, plus cadangan
  // tiap 15 detik selama masih ada perubahan yang belum tersimpan.
  const [autoSaveState, setAutoSaveState] = useState<{
    status: "idle" | "saving" | "saved" | "error";
    at?: string;
    message?: string;
  }>({ status: "idle" });

  const syncMissingFromResult = useCallback((res: unknown) => {
    if (!res || typeof res !== "object" || !("missing_ids" in res)) return;
    const ids = (res as { missing_ids?: unknown }).missing_ids;
    if (!Array.isArray(ids)) return;
    const missing = ids.map((v) => Number(v)).filter((v) => Number.isFinite(v));
    if (missing.length === 0) {
      setAutoRemovedCount(0);
      return;
    }
    const missingSet = new Set(missing);
    // Produk yang sudah dihapus dari inventory dikeluarkan otomatis dari
    // daftar opname agar tidak ada baris orphan yang membingungkan.
    setItems((prev) => {
      const sisa = prev.filter((it) => !missingSet.has(it.id_produk));
      return sisa.length > 0 ? sisa : [emptyOpnameRow()];
    });
    setAutoRemovedCount(missing.length);
  }, [setItems]);

  const replaceItemsKeepOrphans = useCallback(
    (serverItems: Step2Item[]) => {
      setItems((prev) => {
        const serverIds = new Set(serverItems.map((s) => s.id_produk));
        const localOrphans = prev.filter(
          (it) => it.id_produk > 0 && !serverIds.has(it.id_produk)
        );
        return [...serverItems, ...localOrphans];
      });
    },
    [setItems]
  );

  const mergeServerItems = useCallback((serverItems: Step2Item[]) => {
    setItems((prev) => {
      const serverMap = new Map(serverItems.map((s) => [s.id_produk, s]));
      const localIds = new Set(prev.filter((i) => i.id_produk > 0).map((i) => i.id_produk));
      const updated = prev.map((it) => {
        if (it.id_produk <= 0) return it;
        const srv = serverMap.get(it.id_produk);
        return srv
          ? {
              ...it,
              id: srv.id ?? it.id,
              stok_sistem: srv.stok_sistem,
              stok_sistem_gudang: srv.stok_sistem_gudang,
              dihitung: it.dihitung === true ? true : (srv.dihitung ?? it.dihitung),
            }
          : it;
      });
      const extra = serverItems.filter((s) => !localIds.has(s.id_produk));
      return [...updated, ...extra];
    });
  }, [setItems]);

  const autoSave = useCallback(async () => {
    if (inFlightRef.current) return;
    if (hapusBerjalanRef.current) return;
    if (!dirtyRef.current) return;
    const snapshot = itemsRef.current;
    const validItems = snapshot.filter((i) => i.id_produk > 0);
    if (validItems.length === 0) return;
    const errLokal = validasiLokal(validItems);
    if (errLokal) {
      setAutoSaveState({ status: "error", message: errLokal });
      return;
    }
    inFlightRef.current = true;
    setAutoSaveState({ status: "saving" });
    let savedOk = false;
    try {
      const res = await saveOpnameDraft({ id_sesi: sesi.id, items: buildPayload(snapshot) });
      if (res?.error) {
        setAutoSaveState({ status: "error", message: res.error });
        return;
      }
      savedOk = true;
      syncMissingFromResult(res);
      const unchanged = itemsRef.current === snapshot;
      if ("items" in res && Array.isArray(res.items)) {
        const merged = res.items as Step2Item[];
        if (merged.length > 0) {
          if (unchanged) replaceItemsKeepOrphans(merged);
          else mergeServerItems(merged);
        }
      }
      if (unchanged) {
        setDirty(false);
        // eslint-disable-next-line react-hooks/immutability
        dirtyRef.current = false;
      }
      setAutoSaveState({
        status: "saved",
        at: new Date().toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Asia/Jakarta",
        }),
      });
    } catch (e) {
      console.error("Auto-save opname error:", e);
      setAutoSaveState({
        status: "error",
        message: "Koneksi terputus. Mencoba lagi otomatis...",
      });
    } finally {
      inFlightRef.current = false;
      // Ada perubahan baru saat penyimpanan berjalan: simpan lagi segera
      // agar input terakhir tidak menunggu interval cadangan 15 detik.
      if (savedOk && dirtyRef.current) {
        if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = setTimeout(() => {
          void autoSave();
        }, 300);
      }
    }
  }, [sesi.id, mergeServerItems, replaceItemsKeepOrphans, syncMissingFromResult]);

  useEffect(() => {
    autoSaveRef.current = autoSave;
  }, [autoSave]);

  // Debounce: simpan 1 detik setelah perubahan terakhir.
  useEffect(() => {
    if (!dirty) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      if (inFlightRef.current || hapusBerjalanRef.current) {
        // Masih ada proses berjalan: coba lagi sebentar lagi.
        autoSaveTimerRef.current = setTimeout(() => {
          void autoSave();
        }, 1500);
        return;
      }
      void autoSave();
    }, 1000);
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, [items, dirty, autoSave]);

  // Cadangan lokal: jika tab di-refresh sebelum auto-save selesai, input
  // dipulihkan dari localStorage dan disimpan ulang ke server.
  const backupKey = `opname-draft-${sesi.id}`;
  const [backupChecked, setBackupChecked] = useState(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(`opname-draft-${sesi.id}`);
      if (raw) {
        const parsed = JSON.parse(raw) as { items?: Step2Item[] };
        const rawItems = parsed && Array.isArray(parsed.items) ? parsed.items : [];
        const backupItems = rawItems.filter(
          (i) => i.id_produk > 0 && productById.has(i.id_produk)
        );
        if (backupItems.length > 0) {
          setItems((prev) => {
            const backupIds = new Set(backupItems.map((i) => i.id_produk));
            const serverOnly = prev.filter(
              (i) => i.id_produk > 0 && !backupIds.has(i.id_produk)
            );
            return [...backupItems, ...serverOnly];
          });
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setDirty(true);
          // eslint-disable-next-line react-hooks/immutability
          dirtyRef.current = true;
        } else if (rawItems.some((i) => i.id_produk > 0)) {
          localStorage.removeItem(`opname-draft-${sesi.id}`);
        }
      }
    } catch {
      // Abaikan backup yang rusak.
    }
    setBackupChecked(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sesi.id]);

  useEffect(() => {
    if (!backupChecked) return;
    if (!dirty) {
      try {
        localStorage.removeItem(backupKey);
      } catch {
        // Abaikan.
      }
      return;
    }
    // Tunda penulisan agar mengetik banyak baris tidak terasa berat.
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(backupKey, JSON.stringify({ items, at: Date.now() }));
      } catch {
        // localStorage bisa penuh/diblokir; auto-save server tetap jalan.
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [backupChecked, backupKey, items, dirty]);

  // Cadangan: cek tiap 15 detik jika masih ada perubahan belum tersimpan.
  useEffect(() => {
    const id = setInterval(() => {
      if (dirtyRef.current && !inFlightRef.current) void autoSave();
    }, 15000);
    return () => clearInterval(id);
  }, [autoSave]);

  // Peringatkan sebelum menutup tab bila masih ada perubahan belum tersimpan.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  // HP/tab ditinggal ke aplikasi lain: simpan sekarang juga bila ada perubahan.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && dirtyRef.current && !inFlightRef.current && !hapusBerjalanRef.current) {
        void autoSave();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [autoSave]);


  const handleProductSelect = useCallback(
    (idx: number, product: Product) => {
      setServerError("");
      if (itemsRef.current.some((it, i) => i !== idx && it.id_produk === product.id)) {
        setServerError(`Produk "${product.nama_produk}" sudah ada di daftar`);
        return;
      }
      setDirty(true);
      setItems((prev) => {
        return prev.map((item, i) =>
          i === idx
            ? {
                ...item,
                id_produk: product.id,
                stok_sistem: product.stok ?? 0,
                stok_sistem_gudang: product.stok_gudang ?? 0,
                // Fisik awal mengikuti stok sistem; owner cukup mengubah yang beda.
                stok_fisik: product.stok ?? 0,
                stok_fisik_gudang: product.stok_gudang ?? 0,
                dihitung: false,
              }
            : item
        );
      });
    },
    [setItems]
  );

  const handleRefresh = async () => {
    // Tunggu auto-save yang sedang jalan agar tidak balapan.
    while (inFlightRef.current) {
      await new Promise((r) => setTimeout(r, 100));
    }
    setLoading(true);
    setServerError("");
    // eslint-disable-next-line react-hooks/immutability
    inFlightRef.current = true;
    try {
      const validItems = items.filter((i) => i.id_produk > 0);
      if (validItems.length === 0) {
        setServerError("Tidak ada item dalam sesi");
        return;
      }
      // Simpan draft: server mempertahankan snapshot stok_sistem untuk baris
      // yang angka fisiknya tidak berubah, lalu mengembalikan semua baris sesi.
      const saveRes = await saveOpnameDraft({
        id_sesi: sesi.id,
        items: validItems.map((i) => ({
          id_produk: i.id_produk,
          stok_fisik: i.stok_fisik,
        stok_fisik_gudang: i.stok_fisik_gudang,
        klasifikasi: i.klasifikasi || null,
        keterangan: i.keterangan,
        dihitung: i.dihitung !== false,
      })),
      });
      if (saveRes?.error) {
        setServerError(saveRes.error);
        return;
      }
      syncMissingFromResult(saveRes);
      // Gabungan item sesi dari server (termasuk input akun lain) sudah memakai
      // snapshot stok sistem dari server; tidak perlu update per baris ke database.
      if ("items" in saveRes && Array.isArray(saveRes.items)) {
        const merged = saveRes.items as Step2Item[];
        if (merged.length > 0) replaceItemsKeepOrphans(merged);
      }
      setDirty(false);
      // eslint-disable-next-line react-hooks/immutability
      dirtyRef.current = false;
      setSuccess(true);
      setTimeout(() => setSuccess(false), 2000);
    } catch {
      setServerError("Koneksi terputus. Muat ulang stok gagal, coba lagi.");
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  const handleSaveDraft = async () => {
    // Tunggu auto-save yang sedang jalan agar tidak dobel simpan.
    while (inFlightRef.current) {
      await new Promise((r) => setTimeout(r, 100));
    }
    setSaving(true);
    setServerError("");
    // eslint-disable-next-line react-hooks/immutability
    inFlightRef.current = true;
    setAutoSaveState({ status: "saving" });
    try {
      const validItems = items.filter((i) => i.id_produk > 0);
      const errLokal = validasiLokal(validItems);
      if (errLokal) {
        setServerError(errLokal);
        setAutoSaveState({ status: "error", message: errLokal });
        return;
      }
      const res = await saveOpnameDraft({ id_sesi: sesi.id, items: buildPayload(items) });
      if (res?.error) {
        setServerError(res.error);
        setAutoSaveState({ status: "error", message: res.error });
      } else {
        syncMissingFromResult(res);
        // Sinkron otomatis: gabungan produk semua akun di sesi ini.
        if ("items" in res && Array.isArray(res.items)) {
          const merged = res.items as Step2Item[];
          if (merged.length > 0) replaceItemsKeepOrphans(merged);
        }
        setDirty(false);
        // eslint-disable-next-line react-hooks/immutability
        dirtyRef.current = false;
        setSuccess(true);
        setAutoSaveState({
          status: "saved",
          at: new Date().toLocaleTimeString("id-ID", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone: "Asia/Jakarta",
          }),
        });
        setTimeout(() => setSuccess(false), 2000);
      }
    } catch {
      setServerError("Koneksi terputus. Draft belum tersimpan, coba lagi.");
      setAutoSaveState({ status: "error", message: "Koneksi terputus" });
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleReview = async () => {
    while (inFlightRef.current) {
      await new Promise((r) => setTimeout(r, 100));
    }
    setSaving(true);
    setServerError("");
    // eslint-disable-next-line react-hooks/immutability
    inFlightRef.current = true;
    try {
      const validItems = items.filter((i) => i.id_produk > 0);
      const errLokal = validasiLokal(validItems);
      if (errLokal) {
        setServerError(errLokal);
        return;
      }
      // Wajib simpan dulu: apply di server membaca data dari database, bukan dari layar.
      const res = await saveOpnameDraft({ id_sesi: sesi.id, items: buildPayload(items) });
      if (res?.error) {
        setServerError(res.error);
        return;
      }
      syncMissingFromResult(res);
      // Gabungkan produk dari akun lain sebelum masuk review.
      if ("items" in res && Array.isArray(res.items)) {
        const merged = res.items as Step2Item[];
        if (merged.length > 0) replaceItemsKeepOrphans(merged);
      }
      setDirty(false);
      // eslint-disable-next-line react-hooks/immutability
      dirtyRef.current = false;
      onReview();
    } catch {
      setServerError("Koneksi terputus. Draft belum tersimpan, coba lagi.");
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleCancel = async () => {
    setCancelling(true);
    setServerError("");
    try {
      const res = await batalkanOpname(sesi.id);
      if (res?.error) {
        setServerError(res.error);
      } else {
        try {
          localStorage.removeItem(`opname-draft-${sesi.id}`);
        } catch {
          // Abaikan.
        }
        onCancel();
      }
    } catch {
      setServerError("Koneksi terputus. Sesi belum dibatalkan, coba lagi.");
    } finally {
      setCancelling(false);
    }
  };

  // Penanda proses untuk "Cetak Template" & "Export CSV": keduanya menyusun
  // file besar di main thread, tanpa penanda klik terasa tidak merespons.
  const [sibukExport, setSibukExport] = useState(false);
  const jalankanExport = async (kerja: () => Promise<void>) => {
    setSibukExport(true);
    await yieldToPaint();
    try {
      await kerja();
    } finally {
      setSibukExport(false);
    }
  };

  const handleExportCSV = async () => {
    // Header SAMA dengan template import stok opname agar bisa round-trip
    // (export draft → isi/edit → import ulang).
    const headers = ["SKU / Barcode", "Fisik Display", "Fisik Gudang", "Keterangan"];
    const data = items
      .filter((i) => i.id_produk > 0)
      .map((item) => {
        const p = products.find((pp) => pp.id === item.id_produk);
        const code = p?.sku || p?.barcode || (p ? `#${p.id}` : `#${item.id_produk}`);
        return [code, item.stok_fisik, item.stok_fisik_gudang, item.keterangan || ""];
      });
    await exportToCSV(`Stok_Opname_${sesi.no_sesi}`, headers, data);
  };

  const handlePrintTemplate = async () => {
    // Gunakan produk yang sudah ada di sesi ini (items yang sudah dipilih)
    // atau fallback ke semua produk
    const selectedIds = new Set(items.filter((i) => i.id_produk > 0).map((i) => i.id_produk));
    const productList = (selectedIds.size > 0
      ? products.filter((p) => selectedIds.has(p.id))
      : products
    ).filter(cocokFilterCetak);

    if (productList.length === 0) {
      setServerError("Tidak ada produk yang cocok dengan filter cetak.");
      return;
    }
    setServerError("");

    // Group by pilihan pengguna (area / kategori / merk)
    const groupValue = (p: Product) => {
      if (groupBy === "kategori") return p.kategori?.nama || "Tanpa Kategori";
      if (groupBy === "merk") return p.merk?.nama || "Tanpa Merk";
      return p.lokasi_area?.nama || "Tanpa Lokasi";
    };
    const grouped = new Map<string, typeof productList>();
    for (const p of productList) {
      const key = groupValue(p);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(p);
    }

    // Sort groups alphabetically
    const sortedGroups = Array.from(grouped.keys()).sort((a, b) => a.localeCompare(b, "id"));

    // Build array per grup → 1 PDF
    const areaProducts = sortedGroups.map((groupName) => ({
      area: groupName === "Tanpa Lokasi" ? "Umum" : groupName,
      products: grouped.get(groupName)!.map((p) => ({
        id: p.id,
        nama_produk: p.nama_produk,
        stok: p.stok ?? 0,
        stok_gudang: p.stok_gudang ?? 0,
        barcode: p.barcode,
        lokasi: groupBy === "area"
          ? (groupName === "Tanpa Lokasi" ? null : groupName)
          : (p.lokasi_area?.nama ?? null),
      })),
    }));

    await generateOpnameTemplate(areaProducts, formatDate(sesi.tgl_sesi), sesi.no_sesi, { groupBy });
  };

  const handleImportCSV = async (rows: Record<string, string>[]) => {
    let added = 0;
    let skipped = 0;
    const existingIds = new Set(
      items.filter((i) => i.id_produk > 0).map((i) => i.id_produk)
    );
    const newRows: Step2Item[] = [];

    for (const r of rows) {
      const code = (
        r["SKU / Barcode"] ||
        r["Barcode"] ||
        r["SKU"] ||
        r["Nama Produk"] ||
        ""
      )
        .trim()
        .toLowerCase();
      const rawFisik = (
        r["Fisik Display"] ??
        r["Stok Fisik"] ??
        r["stok_fisik"] ??
        ""
      ).trim();
      const rawFisikGudang = (
        r["Fisik Gudang"] ??
        r["stok_fisik_gudang"] ??
        ""
      ).trim();
      const stokFisikNum = parseFloat(rawFisik || "0");
      const stokFisikGudangNum = parseFloat(rawFisikGudang || "0");
      const ket = (r["Keterangan"] || r["keterangan"] || "").trim();
      if (!code) continue;

      const matched = products.find(
        (p) =>
          (p.barcode && p.barcode.toLowerCase() === code) ||
          (p.sku && p.sku.toLowerCase() === code) ||
          p.nama_produk.toLowerCase() === code ||
          p.nama_produk.toLowerCase().includes(code)
      );

      if (!matched) {
        skipped++;
        continue;
      }
      if (existingIds.has(matched.id)) {
        skipped++;
        continue;
      }
      existingIds.add(matched.id);
      // Kolom kosong = fisik sama dengan stok sistem, bukan 0.
      const fisikDisplay =
        rawFisik === "" || isNaN(stokFisikNum) ? matched.stok ?? 0 : stokFisikNum;
      const fisikGudang =
        rawFisikGudang === "" || isNaN(stokFisikGudangNum)
          ? matched.stok_gudang ?? 0
          : stokFisikGudangNum;
      newRows.push({
        id_produk: matched.id,
        stok_sistem: matched.stok ?? 0,
        stok_sistem_gudang: matched.stok_gudang ?? 0,
        stok_fisik: fisikDisplay,
        stok_fisik_gudang: fisikGudang,
        klasifikasi: "",
        keterangan: ket,
        dihitung: true,
      });
      added++;
    }

    if (newRows.length > 0) {
      setDirty(true);
      setItems((prev) => {
        const prevIds = new Set(prev.filter((i) => i.id_produk > 0).map((i) => i.id_produk));
        return [...prev, ...newRows.filter((r) => !prevIds.has(r.id_produk))];
      });
    }

    if (added === 0) return { error: "Tidak ada produk cocok" };
    const skippedNote = skipped > 0 ? `, ${skipped} baris dilewati (duplikat/tidak cocok)` : "";
    return {
      success: true,
      count: added,
      message: `${added} baris ditambahkan${skippedNote}`,
    };
  };

  const totalSelisihDisplay = useMemo(
    () => items.reduce((sum, i) => sum + ((i.stok_fisik || 0) - (i.stok_sistem || 0)), 0),
    [items]
  );
  const totalSelisihGudang = useMemo(
    () => items.reduce((sum, i) => sum + ((i.stok_fisik_gudang || 0) - (i.stok_sistem_gudang || 0)), 0),
    [items]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Header bar */}
      <div className="shrink-0 flex flex-col md:flex-row md:items-center justify-between gap-3 px-6 py-4 border-b border-border bg-muted/30">
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="rounded-full gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="w-4 h-4" />
            Kembali
          </Button>
          <div className="h-5 w-px bg-border" />
          <div>
            <p className="text-sm font-medium text-foreground">{sesi.no_sesi}</p>
            <p className="text-[11px] text-muted-foreground">
              {formatDate(sesi.tgl_sesi)} • Status: DRAFT
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            disabled={loading}
            className="rounded-full gap-1.5"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Muat Ulang Stok
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => jalankanExport(handlePrintTemplate)}
            disabled={sibukExport}
            className="rounded-full gap-1.5"
          >
            {sibukExport ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
            Cetak Template
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => jalankanExport(handleExportCSV)}
            disabled={sibukExport}
            className="rounded-full gap-1.5"
          >
            {sibukExport ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            Export CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIsImportOpen(true)}
            className="rounded-full gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            Import CSV
          </Button>
          <div className="h-5 w-px bg-border" />
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => setConfirmCancel(true)}
            disabled={cancelling}
            className="rounded-full gap-1.5"
          >
            {cancelling ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <X className="w-3.5 h-3.5" />
            )}
            Batalkan Sesi
          </Button>
        </div>
      </div>

      {/* Error / Success banners */}
      {serverError && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-3 bg-destructive/10 text-destructive text-sm border-b border-border">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {serverError}
        </div>
      )}
      {success && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-3 bg-emerald-50 text-emerald-700 text-sm border-b border-border">
          <Check className="w-4 h-4 shrink-0" />
          Berhasil disimpan
        </div>
      )}
      {autoRemovedCount > 0 && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-2 bg-amber-50 text-amber-800 text-xs border-b border-border">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          {autoRemovedCount} produk yang sudah dihapus dari inventory dikeluarkan otomatis dari daftar stok opname.
        </div>
      )}
      {dirty && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-2 bg-amber-50 text-amber-700 text-xs border-b border-border">
          {autoSaveState.status === "saving" ? (
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          )}
          {autoSaveState.status === "saving"
            ? "Menyimpan otomatis..."
            : autoSaveState.status === "error"
            ? `Belum tersimpan otomatis: ${autoSaveState.message || "terjadi kesalahan"}`
            : "Perubahan akan disimpan otomatis..."}
        </div>
      )}
      {!dirty && autoSaveState.status === "saved" && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-2 bg-emerald-50 text-emerald-700 text-xs border-b border-border">
          <Check className="w-3.5 h-3.5 shrink-0" />
          Tersimpan otomatis pukul {autoSaveState.at}
        </div>
      )}

      {/* Filter cetak template */}
      <div className="shrink-0 flex flex-wrap items-center gap-2 md:gap-3 px-6 py-2.5 border-b border-border bg-muted/20">
        <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
          Filter Cetak Template
        </span>
        <select
          aria-label="Filter merk"
          value={filterMerk}
          onChange={(e) => setFilterMerk(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Merk</option>
          {merkOptions.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <select
          aria-label="Filter area"
          value={filterArea}
          onChange={(e) => setFilterArea(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Area</option>
          {areaOptions.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <select
          aria-label="Filter kategori"
          value={filterKategori}
          onChange={(e) => setFilterKategori(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Kategori</option>
          {kategoriOptions.map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
        <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider ml-1">
          Kelompokkan per
        </span>
        <select
          aria-label="Kelompokkan template per"
          value={groupBy}
          onChange={(e) => setGroupBy(e.target.value as OpnameGroupBy)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="area">Per Area</option>
          <option value="kategori">Per Kategori</option>
          <option value="merk">Per Merk</option>
        </select>
        <span className="text-xs text-muted-foreground">
          {printProductCount} produk akan dicetak
        </span>
      </div>

      {/* Filter tampilan tabel */}
      <div className="shrink-0 flex flex-wrap items-center gap-2 md:gap-3 px-6 py-2.5 border-b border-border bg-background">
        <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
          Filter Tampilan
        </span>
        <div className="relative w-full sm:w-56">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <input
            aria-label="Cari nama produk"
            value={searchTabel}
            onChange={(e) => setSearchTabel(e.target.value)}
            placeholder="Cari nama produk..."
            className="h-8 w-full rounded-md border border-input bg-background pl-8 pr-7 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/20 focus-visible:border-primary"
          />
          {searchTabel && (
            <button
              type="button"
              aria-label="Hapus pencarian"
              onClick={() => setSearchTabel("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <select
          aria-label="Urutkan abjad"
          value={urutanAbjad}
          onChange={(e) => setUrutanAbjad(e.target.value === "za" ? "za" : "az")}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="az">Abjad A-Z</option>
          <option value="za">Abjad Z-A</option>
        </select>
        <select
          aria-label="Filter merk tabel"
          value={filterMerkTabel}
          onChange={(e) => setFilterMerkTabel(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Merk</option>
          {merkOptions.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <select
          aria-label="Filter kategori tabel"
          value={filterKategoriTabel}
          onChange={(e) => setFilterKategoriTabel(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Kategori</option>
          {kategoriOptions.map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
        <select
          aria-label="Filter area tabel"
          value={filterAreaTabel}
          onChange={(e) => setFilterAreaTabel(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Area</option>
          {areaOptions.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <select
          aria-label="Filter keterangan tabel"
          value={filterKeteranganTabel}
          onChange={(e) => setFilterKeteranganTabel(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
        >
          <option value="all">Semua Keterangan</option>
          <option value={KETERANGAN_KOSONG}>Belum ada keterangan</option>
          {keteranganOptions.map((o) => (
            <option key={o.key} value={o.key}>{o.label}</option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground ml-1">
          {visibleItems.length} dari {items.length} baris ditampilkan
        </span>
      </div>

      {/* Table */}
      <div ref={parentRef} className="flex-1 overflow-auto min-h-0">
        <table className="w-full min-w-[1050px] table-fixed">
          <colgroup>
            <col className="w-[40px]" />
            <col className="w-[34%]" />
            <col className="w-[105px]" />
            <col className="w-[115px]" />
            <col className="w-[155px]" />
            <col className="w-[120px]" />
            <col className="w-[120px]" />
            <col className="w-[160px]" />
            <col className="w-[40px]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border/60 bg-muted/80 backdrop-blur-md sticky top-0 z-10">
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-center px-2">#</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-left px-2">Produk</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-left px-2">Lokasi</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-center px-2">Sistem (Disp / Gdg)</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-center px-2">Fisik (Disp / Gdg)</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-center px-2">Selisih (Disp / Gdg)</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-center px-2">Klasifikasi</th>
              <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-10 text-left px-2">Keterangan</th>
              <th className="w-10 px-2" />
            </tr>
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr aria-hidden="true">
                <td colSpan={9} style={{ height: paddingTop, padding: 0, border: 0 }} />
              </tr>
            )}
            {virtualRows.map((virtualRow) => {
              const { item, idx } = visibleItems[virtualRow.index];
              const product = item.id_produk > 0 ? productById.get(item.id_produk) : undefined;
              return (
                <OpnameRow
                  key={item.id ?? `new-${idx}`}
                  item={item}
                  idx={idx}
                  displayIdx={virtualRow.index + 1}
                  product={product}
                  products={products}
                  onSelectProduct={handleProductSelect}
                  onUpdateItem={updateItem}
                  onRemoveItem={removeItem}
                  highlightQuery={deferredSearchTabel}
                  onKeteranganFocus={setEditingKeteranganKey}
                  onKeteranganBlur={handleKeteranganBlur}
                  canRemove={items.length > 1}
                  rowRef={rowVirtualizer.measureElement}
                  virtualIndex={virtualRow.index}
                />
              );
            })}
            {paddingBottom > 0 && (
              <tr aria-hidden="true">
                <td colSpan={9} style={{ height: paddingBottom, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>

        {items.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
            <PackagePlus className="w-12 h-12 mb-4 opacity-20" />
            <p className="text-base font-medium text-foreground">Belum ada item</p>
            <p className="text-sm mt-1">Tambah item untuk mencatat stok opname</p>
          </div>
        )}
        {items.length > 0 && visibleItems.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <p className="text-sm">Tidak ada item yang cocok dengan filter tampilan</p>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="shrink-0 flex flex-col md:flex-row md:items-center md:justify-between gap-3 md:gap-4 px-6 py-4 border-t border-border bg-background">
        <div className="flex flex-col md:flex-row md:items-center gap-2 w-full md:w-max">
          <Button
            type="button"
            variant="ghost"
            className="rounded-full px-4 h-9 w-full md:w-auto text-muted-foreground hover:text-foreground"
            onClick={addItem}
          >
            <Plus className="w-4 h-4 mr-1.5" />
            Tambah Baris
          </Button>
          <Button
            type="button"
            variant="outline"
            className="rounded-full px-4 h-9 w-full md:w-auto"
            onClick={tambahSemuaProduk}
            disabled={products.length === 0}
          >
            <PackagePlus className="w-4 h-4 mr-1.5" />
            Tambah Semua Produk
          </Button>
          <Button
            type="button"
            variant="outline"
            className="rounded-full px-4 h-9 w-full md:w-auto text-destructive hover:text-destructive hover:bg-destructive/10"
            onClick={hapusSemuaProduk}
            disabled={items.filter((i) => i.id_produk > 0).length === 0}
          >
            <Trash2 className="w-4 h-4 mr-1.5" />
            Hapus Semua Produk
          </Button>
        </div>

        <div className="flex flex-col md:flex-row md:items-center gap-3 md:gap-4 md:justify-end">
          <div className="text-right">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Total Item</p>
            <p className="text-lg font-light tabular-nums text-foreground">{items.length}</p>
          </div>
          <div className="text-right">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Selisih Display</p>
            <p
              className={`text-lg font-light tabular-nums ${
                totalSelisihDisplay > 0
                  ? "text-emerald-600"
                  : totalSelisihDisplay < 0
                  ? "text-destructive"
                  : "text-foreground"
              }`}
            >
              {totalSelisihDisplay > 0 ? `+${totalSelisihDisplay}` : totalSelisihDisplay}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Selisih Gudang</p>
            <p
              className={`text-lg font-light tabular-nums ${
                totalSelisihGudang > 0
                  ? "text-emerald-600"
                  : totalSelisihGudang < 0
                  ? "text-destructive"
                  : "text-foreground"
              }`}
            >
              {totalSelisihGudang > 0 ? `+${totalSelisihGudang}` : totalSelisihGudang}
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving || items.filter((i) => i.id_produk > 0).length === 0}
              onClick={handleSaveDraft}
              className="rounded-full px-5 h-10"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : null}
              Simpan Draft
            </Button>
            <Button
              type="button"
              onClick={handleReview}
              disabled={saving || items.filter((i) => i.id_produk > 0).length === 0}
              className="rounded-full px-5 h-10 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : null}
              Review & Terapkan
              <ArrowRight className="w-4 h-4 ml-2" />
            </Button>
          </div>
        </div>
      </div>

      <ImportCSVModal
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        title="Import Hasil Stok Opname dari CSV"
        description="Unggah file Excel (.xlsx) atau CSV berisi hasil penghitungan fisik lapangan (SKU / Barcode, Fisik Display, Fisik Gudang, Keterangan). Kolom fisik yang dikosongkan dianggap sama dengan stok sistem."
        templateFilename="Template_Import_Stok_Opname"
        templateHeaders={["SKU / Barcode", "Fisik Display", "Fisik Gudang", "Keterangan"]}
        sampleRows={[
          ["SMN-GRS-50", "48", "12", "2 zak rusak / bocor"],
          ["PKU-KY-03", "18", "30", "Hitungan fisik lapangan"],
        ]}
        validateRow={(row) => {
          const code = (row["SKU / Barcode"] || row["Barcode"] || row["SKU"] || row["Nama Produk"] || "").trim();
          if (!code) return "SKU / Barcode wajib diisi";
          const display = (row["Fisik Display"] ?? row["Stok Fisik"] ?? row["stok_fisik"] ?? "").trim();
          const gudang = (row["Fisik Gudang"] ?? row["stok_fisik_gudang"] ?? "").trim();
          if (display !== "" && (isNaN(parseFloat(display)) || parseFloat(display) < 0)) {
            return "Fisik Display harus angka 0 atau lebih";
          }
          if (gudang !== "" && (isNaN(parseFloat(gudang)) || parseFloat(gudang) < 0)) {
            return "Fisik Gudang harus angka 0 atau lebih";
          }
          return null;
        }}
        onImport={handleImportCSV}
      />

      {confirmCancel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-background border border-border rounded-2xl shadow-xl p-6 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-destructive" />
              </div>
              <div>
                <h3 className="text-base font-medium text-foreground">Batalkan Sesi?</h3>
                <p className="text-sm text-muted-foreground">Sesi draft dan semua item akan dihapus. Stok produk tidak berubah.</p>
              </div>
            </div>
            <p className="text-sm text-foreground mb-6">
              Apakah Anda yakin ingin membatalkan sesi <strong>{sesi.no_sesi}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmCancel(false)}
                disabled={cancelling}
                className="rounded-full"
              >
                Batal
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={async () => {
                  setConfirmCancel(false);
                  await handleCancel();
                }}
                disabled={cancelling}
                className="rounded-full"
              >
                {cancelling ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                Ya, Batalkan
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  STEP 3 — Review & Terapkan                                         */
/* ------------------------------------------------------------------ */

function Step3({
  sesi,
  items,
  products,
  onBack,
  onComplete,
  onCancel,
}: {
  sesi: SesiInfo;
  items: Step2Item[];
  products: Product[];
  onBack: () => void;
  onComplete: () => void;
  onCancel: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const belumKlasifikasi = useMemo(
    () =>
      items.filter(
        (i) =>
          i.id_produk > 0 &&
          ((i.stok_fisik || 0) - (i.stok_sistem || 0) !== 0 ||
            (i.stok_fisik_gudang || 0) - (i.stok_sistem_gudang || 0) !== 0) &&
          !i.klasifikasi
      ).length,
    [items]
  );

  const validItems = items.filter((i) => i.id_produk > 0);

  const enriched = useMemo(() => {
    return validItems.map((item) => {
      const p = products.find((pp) => pp.id === item.id_produk);
      const selisih = ((item.stok_fisik || 0) - (item.stok_sistem || 0)) + ((item.stok_fisik_gudang || 0) - (item.stok_sistem_gudang || 0));
      const selisihDisplay = (item.stok_fisik || 0) - (item.stok_sistem || 0);
      const selisihGudang = (item.stok_fisik_gudang || 0) - (item.stok_sistem_gudang || 0);
      const hargaSnap = p?.harga_pokok_avco ?? 0;
      const nilaiRp = selisih * hargaSnap;
      return {
        ...item,
        nama_produk: p?.nama_produk || "Produk dihapus",
        lokasi: p?.lokasi_area?.nama || "-",
        selisih,
        selisihDisplay,
        selisihGudang,
        nilai_rp: nilaiRp,
      };
    });
  }, [validItems, products]);

  const totalSelisih = enriched.reduce((s, i) => s + i.selisih, 0);

  // Breakdown per klasifikasi
  const breakdown = useMemo(() => {
    const map: Record<string, { count: number; nilai: number }> = {};
    for (const item of enriched) {
      const k = item.klasifikasi || "LAINNYA";
      if (!map[k]) map[k] = { count: 0, nilai: 0 };
      map[k].count++;
      map[k].nilai += item.nilai_rp;
    }
    return Object.entries(map);
  }, [enriched]);

  const handleApply = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await applyOpname(sesi.id);
      if (res?.error) {
        setError(res.error);
      } else {
        try {
          localStorage.removeItem(`opname-draft-${sesi.id}`);
        } catch {
          // Abaikan.
        }
        onComplete();
      }
    } catch {
      setError("Koneksi terputus. Opname belum diterapkan, coba lagi.");
    } finally {
      setLoading(false);
    }
  };

  const handleBatalkan = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await batalkanOpname(sesi.id);
      if (res?.error) {
        setError(res.error);
      } else {
        try {
          localStorage.removeItem(`opname-draft-${sesi.id}`);
        } catch {
          // Abaikan.
        }
        onCancel();
      }
    } catch {
      setError("Koneksi terputus. Sesi belum dibatalkan, coba lagi.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-auto">
      {/* Header bar */}
      <div className="shrink-0 flex items-center gap-3 px-6 py-4 border-b border-border bg-muted/30">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="rounded-full gap-1.5 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="w-4 h-4" />
          Kembali
        </Button>
        <div className="h-5 w-px bg-border" />
        <div>
          <p className="text-sm font-medium text-foreground">Review: {sesi.no_sesi}</p>
          <p className="text-[11px] text-muted-foreground">{formatDate(sesi.tgl_sesi)}</p>
        </div>
      </div>

      {error && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-3 bg-destructive/10 text-destructive text-sm border-b border-border">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      <div className="flex-1 overflow-auto p-6 space-y-6">
        {belumKlasifikasi > 0 && (
          <div className="flex items-center gap-2 px-4 py-3 bg-amber-50 text-amber-700 text-sm border border-amber-200 rounded-xl">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            Ada {belumKlasifikasi} baris berselisih yang belum diberi klasifikasi. Anda tetap bisa menerapkan, tetapi klasifikasi disarankan untuk laporan.
          </div>
        )}

        {/* Ringkasan */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-background border border-border rounded-xl p-4">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Total Item</p>
            <p className="text-2xl font-light tabular-nums text-foreground">{enriched.length}</p>
          </div>
          <div className="bg-background border border-border rounded-xl p-4">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Total Selisih</p>
            <p
              className={`text-2xl font-light tabular-nums ${
                totalSelisih > 0 ? "text-emerald-600" : totalSelisih < 0 ? "text-destructive" : "text-foreground"
              }`}
            >
              {totalSelisih > 0 ? `+${totalSelisih}` : totalSelisih}
            </p>
          </div>
          <div className="bg-background border border-border rounded-xl p-4">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Surplus (Rp)</p>
            <p className="text-2xl font-light tabular-nums text-emerald-600">
              {formatIDR(enriched.filter((i) => i.selisih > 0).reduce((s, i) => s + i.nilai_rp, 0))}
            </p>
          </div>
          <div className="bg-background border border-border rounded-xl p-4">
            <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Defisit (Rp)</p>
            <p className="text-2xl font-light tabular-nums text-destructive">
              {formatIDR(enriched.filter((i) => i.selisih < 0).reduce((s, i) => s + i.nilai_rp, 0))}
            </p>
          </div>
        </div>

        {/* Breakdown per klasifikasi */}
        {breakdown.length > 0 && (
          <div className="bg-background border border-border rounded-xl p-5">
            <h3 className="text-sm font-medium text-foreground mb-3">Breakdown per Klasifikasi</h3>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {breakdown.map(([key, val]) => (
                <div key={key} className="flex items-center justify-between p-3 bg-muted/40 rounded-lg">
                  <span className="text-sm text-foreground">{key}</span>
                  <div className="text-right">
                    <span className="text-sm font-medium tabular-nums">{val.count} item</span>
                    <span className="text-xs text-muted-foreground ml-2 tabular-nums">{formatIDR(val.nilai)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Detail per produk */}
        <div className="bg-background border border-border rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-border bg-muted/30">
            <h3 className="text-sm font-medium text-foreground">Detail per Produk</h3>
          </div>
          <div className="overflow-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border/60 bg-muted/40">
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-center px-3">#</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-left px-3">Produk</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-left px-3">Lokasi</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-center px-3">Sistem (Disp/Gdg)</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-center px-3">Fisik (Disp/Gdg)</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-center px-3">Selisih (Disp/Gdg)</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-center px-3">Klasifikasi</th>
                  <th className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider h-9 text-center px-3">Nilai (Rp)</th>
                </tr>
              </thead>
              <tbody>
                {enriched.map((item, idx) => (
                  <tr key={idx} className="border-b border-border/40 hover:bg-muted/20 transition-colors">
                    <td className="text-center text-sm text-muted-foreground tabular-nums px-3 py-2.5">{idx + 1}</td>
                    <td className="text-sm text-foreground px-3 py-2.5">{item.nama_produk}</td>
                    <td className="text-sm text-muted-foreground px-3 py-2.5">{item.lokasi}</td>
                    <td className="text-sm text-center tabular-nums px-3 py-2.5">{item.stok_sistem || 0} / {item.stok_sistem_gudang || 0}</td>
                    <td className="text-sm text-center tabular-nums px-3 py-2.5 font-medium">{item.stok_fisik || 0} / {item.stok_fisik_gudang || 0}</td>
                    <td className="text-center px-3 py-2.5">
                      <div className="flex items-center justify-center gap-1">
                        <span
                          className={`tabular-nums font-semibold px-2 py-0.5 rounded-full text-[12px] ${
                            item.selisihDisplay > 0
                              ? "bg-emerald-50 text-emerald-600"
                              : item.selisihDisplay < 0
                              ? "bg-destructive/10 text-destructive"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {item.selisihDisplay > 0 ? `+${item.selisihDisplay}` : item.selisihDisplay}
                        </span>
                        <span
                          className={`tabular-nums font-semibold px-2 py-0.5 rounded-full text-[12px] ${
                            item.selisihGudang > 0
                              ? "bg-emerald-50 text-emerald-600"
                              : item.selisihGudang < 0
                              ? "bg-destructive/10 text-destructive"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {item.selisihGudang > 0 ? `+${item.selisihGudang}` : item.selisihGudang}
                        </span>
                      </div>
                    </td>
                    <td className="text-sm text-center px-3 py-2.5">{item.klasifikasi || "-"}</td>
                    <td className="text-sm text-center tabular-nums px-3 py-2.5">{formatIDR(item.nilai_rp)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="shrink-0 flex items-center justify-between px-6 py-4 border-t border-border bg-background">
        <Button
          type="button"
          variant="destructive"
          onClick={() => setConfirmCancel(true)}
          disabled={loading}
          className="rounded-full gap-1.5"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <X className="w-4 h-4" />}
          Batalkan Sesi
        </Button>
        <Button
          type="button"
          onClick={() => setConfirmOpen(true)}
          disabled={loading}
          className="rounded-full px-6 h-10 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Send className="w-4 h-4 mr-2" />
          Terapkan Opname
        </Button>
      </div>

      {/* Confirm Batalkan Dialog */}
      {confirmCancel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-background border border-border rounded-2xl shadow-xl p-6 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-destructive" />
              </div>
              <div>
                <h3 className="text-base font-medium text-foreground">Batalkan Sesi?</h3>
                <p className="text-sm text-muted-foreground">Sesi draft dan semua item akan dihapus. Stok produk tidak berubah.</p>
              </div>
            </div>
            <p className="text-sm text-foreground mb-6">
              Apakah Anda yakin ingin membatalkan sesi <strong>{sesi.no_sesi}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmCancel(false)}
                disabled={loading}
                className="rounded-full"
              >
                Batal
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={async () => {
                  setConfirmCancel(false);
                  await handleBatalkan();
                }}
                disabled={loading}
                className="rounded-full"
              >
                {loading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                Ya, Batalkan
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Dialog */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-background border border-border rounded-2xl shadow-xl p-6 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              </div>
              <div>
                <h3 className="text-base font-medium text-foreground">Konfirmasi Terapkan</h3>
                <p className="text-sm text-muted-foreground">Stok produk akan diperbarui secara permanen.</p>
              </div>
            </div>
            <p className="text-sm text-foreground mb-6">
              Apakah Anda yakin ingin menerapkan stok opname <strong>{sesi.no_sesi}</strong>?
              Selisih stok akan dicatat di riwayat AVCO. Penjualan dan perpindahan
              barang setelah dihitung tetap diperhitungkan: stok akhir = stok terkini + selisih.
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmOpen(false)}
                disabled={loading}
                className="rounded-full"
              >
                Batal
              </Button>
              <Button
                type="button"
                onClick={handleApply}
                disabled={loading}
                className="rounded-full px-5 bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Check className="w-4 h-4 mr-2" />
                )}
                Ya, Terapkan
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  COMPLETED STATE                                                     */
/* ------------------------------------------------------------------ */

function CompletedState({ onReset }: { onReset: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 px-6">
      <div className="w-16 h-16 rounded-full bg-emerald-100 flex items-center justify-center mb-4">
        <Check className="w-8 h-8 text-emerald-600" />
      </div>
      <h2 className="text-xl font-light tracking-tight text-foreground mb-1">
        Stok Opname Selesai
      </h2>
      <p className="text-sm text-muted-foreground mb-6 text-center">
        Stok produk telah diperbarui dan tercatat di riwayat AVCO.
      </p>
      <Button
        type="button"
        onClick={onReset}
        className="rounded-full px-6 h-10 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm"
      >
        Mulai Sesi Baru
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  MAIN CLIENT COMPONENT                                               */
/* ------------------------------------------------------------------ */

export default function StockOpnameClient({
  products,
  initialSesi,
  initialItems,
}: {
  products: Product[];
  initialSesi?: SesiInfo | null;
  initialItems?: Step2Item[];
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(initialSesi ? 2 : 1);
  const [sesi, setSesi] = useState<SesiInfo | null>(initialSesi || null);
  const [items, setItems] = useState<Step2Item[]>(
    initialItems && initialItems.length > 0 
      ? initialItems.map((it) => ({ ...it, dihitung: it.dihitung !== false }))
      : []
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleStart = async (data: StartFormValues) => {
    setLoading(true);
    setError("");
    const res = await createSesiOpname({
      tgl_sesi: data.tgl_sesi,
      keterangan: data.keterangan,
    });
    if (res?.error) {
      setError(res.error);
      setLoading(false);
      return;
    }
    setSesi({
      id: res.id,
      no_sesi: res.no_sesi,
      tgl_sesi: data.tgl_sesi,
      keterangan: data.keterangan || null,
    });
    // Simpan id_sesi di URL agar refresh memuat kembali draft yang sama,
    // bukan kembali ke form "Mulai Sesi".
    window.history.replaceState(
      null,
      "",
      `/dashboard/inventory/stock-opname?id_sesi=${res.id}`
    );
    setItems([
      { id_produk: 0, stok_sistem: 0, stok_sistem_gudang: 0, stok_fisik: 0, stok_fisik_gudang: 0, klasifikasi: "", keterangan: "", dihitung: false },
    ]);
    setStep(2);
    setLoading(false);
  };

  const handleComplete = () => {
    setStep(4);
  };

  const handleReset = () => {
    setStep(1);
    setSesi(null);
    setItems([]);
    setError("");
  };

  return (
    <div className="flex-1 p-4 md:p-8 lg:p-12 w-full flex flex-col gap-4 md:gap-8 mx-auto h-full md:max-h-screen md:overflow-hidden">
      <header className="shrink-0">
        <h1 className="text-4xl font-light tracking-tighter text-foreground">
          Stok Opname
        </h1>
        <p className="text-muted-foreground mt-2">
          Pengecekan fisik stok dengan alur draft → review → apply
        </p>
      </header>

      {error && step === 1 && (
        <div className="shrink-0 flex items-center gap-2 px-6 py-3 bg-destructive/10 text-destructive text-sm border-b border-border rounded-xl">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      <div className="flex-1 flex flex-col min-h-0 bg-background border border-border rounded-[12px] shadow-[0_1px_3px_rgba(0,55,112,0.08)] overflow-hidden">
        {step === 1 && <Step1 onStart={handleStart} loading={loading} />}
        {step === 2 && sesi && (
          <Step2
            sesi={sesi}
            products={products}
            items={items}
            setItems={setItems}
            onBack={() => setStep(1)}
            onReview={() => setStep(3)}
            onCancel={() => setStep(1)}
          />
        )}
        {step === 3 && sesi && (
          <Step3
            sesi={sesi}
            items={items}
            products={products}
            onBack={() => setStep(2)}
            onComplete={handleComplete}
            onCancel={() => setStep(1)}
          />
        )}
        {step === 4 && <CompletedState onReset={handleReset} />}
      </div>
    </div>
  );
}
