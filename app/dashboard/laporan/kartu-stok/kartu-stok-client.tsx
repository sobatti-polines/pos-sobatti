"use client";

import { useMemo, useState, useTransition } from "react";
import { Check, Loader2, PackageSearch, Printer, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchKartuStok } from "./actions";
import {
  exportKartuStokCSV,
  exportKartuStokExcel,
  exportKartuStokPDF,
  formatHpp,
  formatQty,
  formatQtySigned,
  formatTanggal,
} from "./export";
import type { KartuStokResult } from "@/lib/kartu-stok";

export interface KartuStokProductOption {
  id: number;
  nama_produk: string;
  sku: string | null;
  barcode: string | null;
  satuan: string | null;
}

function hariIniWib(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function periodeCepat(
  jenis: "hari-ini" | "bulan-ini" | "bulan-lalu" | "tahun-ini"
): { start: string; end: string } {
  const today = hariIniWib();
  const [y, m] = today.split("-").map(Number);

  if (jenis === "hari-ini") return { start: today, end: today };
  if (jenis === "tahun-ini") return { start: `${y}-01-01`, end: today };
  if (jenis === "bulan-ini") return { start: `${today.slice(0, 8)}01`, end: today };

  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const lastDay = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  const mm = String(prevM).padStart(2, "0");
  return {
    start: `${prevY}-${mm}-01`,
    end: `${prevY}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

function saldoTeks(n: number): string {
  return n < 0 ? "—" : formatQty(n);
}

export default function KartuStokClient({
  products,
  storeName,
  defaultStart,
  defaultEnd,
  initialReport,
}: {
  products: KartuStokProductOption[];
  storeName: string;
  defaultStart: string;
  defaultEnd: string;
  initialReport: KartuStokResult | null;
}) {
  const [selectedProductId, setSelectedProductId] = useState(
    initialReport ? String(initialReport.produk.id) : ""
  );
  const [productSearch, setProductSearch] = useState(
    initialReport
      ? `${initialReport.produk.sku ? `${initialReport.produk.sku} - ` : ""}${initialReport.produk.nama}`
      : ""
  );
  const [showResults, setShowResults] = useState(false);
  const [start, setStart] = useState(initialReport?.periode.start ?? defaultStart);
  const [end, setEnd] = useState(initialReport?.periode.end ?? defaultEnd);
  const [report, setReport] = useState<KartuStokResult | null>(initialReport);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isExporting, setIsExporting] = useState(false);

  const filteredProducts = useMemo(() => {
    const keyword = productSearch.trim().toLowerCase();
    const dasar = keyword
      ? products.filter((p) =>
          [p.nama_produk, p.sku, p.barcode]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(keyword)
        )
      : products;
    return dasar.slice(0, 25);
  }, [products, productSearch]);

  const pilihProduk = (p: KartuStokProductOption) => {
    setSelectedProductId(String(p.id));
    setProductSearch(`${p.sku ? `${p.sku} - ` : ""}${p.nama_produk}`);
    setShowResults(false);
    setError(null);
  };

  const resetProduk = () => {
    setSelectedProductId("");
    setProductSearch("");
    setShowResults(false);
    setReport(null);
    setError(null);
  };

  const aturPeriode = (jenis: "hari-ini" | "bulan-ini" | "bulan-lalu" | "tahun-ini") => {
    const p = periodeCepat(jenis);
    setStart(p.start);
    setEnd(p.end);
  };

  const tampilkan = () => {
    const idProduk = Number(selectedProductId);
    if (!idProduk) {
      setError("Pilih barang terlebih dahulu.");
      return;
    }
    if (!start || !end) {
      setError("Tanggal mulai dan tanggal akhir wajib diisi.");
      return;
    }
    if (start > end) {
      setError("Tanggal mulai tidak boleh lebih besar dari tanggal akhir.");
      return;
    }
    startTransition(() => {
      void (async () => {
        setError(null);
        const res = await fetchKartuStok({ id_produk: idProduk, start, end });
        if (res.error) {
          setError(res.error);
          return;
        }
        setReport(res.data ?? null);
      })();
    });
  };

  const jalankanEkspor = async (kerja: () => Promise<void>) => {
    if (!report) return;
    setIsExporting(true);
    try {
      await kerja();
    } catch (err) {
      console.error("Gagal mengekspor Kartu Stok:", err);
      setError("Gagal mengunduh berkas. Silakan coba lagi.");
    } finally {
      setIsExporting(false);
    }
  };

  const infoProduk = report?.produk ?? null;

  return (
    <>
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 10mm; }
          .kartu-stok-print { font-size: 10px; color: #000; }
          .kartu-stok-print table { width: 100%; border-collapse: collapse; }
          .kartu-stok-print th, .kartu-stok-print td {
            border: 0.5px solid #555 !important;
            padding: 2px 4px !important;
            color: #000 !important;
            background: transparent !important;
            font-size: 10px !important;
          }
          .kartu-stok-print thead { display: table-header-group; }
          .kartu-stok-print tr { break-inside: avoid; page-break-inside: avoid; }
        }
      `}</style>

      <div className="flex-1 min-h-0 flex flex-col gap-4 md:overflow-hidden print:block print:overflow-visible">
        {/* Filter */}
        <div className="rounded-[12px] border border-border bg-background shadow-level-1 p-4 lg:p-5 print:hidden">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.4fr)_170px_170px_auto]">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Barang
              </span>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="text"
                  value={productSearch}
                  onChange={(e) => {
                    setProductSearch(e.target.value);
                    setSelectedProductId("");
                    setShowResults(true);
                  }}
                  onFocus={() => setShowResults(true)}
                  onBlur={() => window.setTimeout(() => setShowResults(false), 140)}
                  placeholder="Ketik nama, SKU, atau barcode barang"
                  className="h-12 pl-10 pr-10 text-base"
                  autoComplete="off"
                />
                {productSearch && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={resetProduk}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full text-muted-foreground transition-colors hover:text-foreground"
                    aria-label="Kosongkan pilihan barang"
                  >
                    <X className="size-5" />
                  </button>
                )}
                {showResults && (
                  <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 max-h-80 overflow-y-auto rounded-[12px] border border-border bg-background shadow-level-2">
                    {filteredProducts.length > 0 ? (
                      filteredProducts.map((p) => {
                        const isSelected = String(p.id) === selectedProductId;
                        const label = [
                          p.sku,
                          p.nama_produk,
                          p.satuan,
                        ].filter(Boolean).join(" - ");
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => pilihProduk(p)}
                            className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left text-sm transition-colors hover:bg-muted/60 focus:bg-muted/60 focus:outline-none"
                          >
                            <span className="min-w-0 truncate font-medium text-foreground">
                              {label}
                            </span>
                            {isSelected && <Check className="size-4 shrink-0 text-primary" />}
                          </button>
                        );
                      })
                    ) : (
                      <div className="px-3 py-4 text-sm text-muted-foreground">
                        Barang tidak ditemukan. Coba ketik nama, SKU, atau barcode lain.
                      </div>
                    )}
                  </div>
                )}
              </div>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Dari Tanggal
              </span>
              <Input
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="h-12 text-base"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Sampai Tanggal
              </span>
              <Input
                type="date"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="h-12 text-base"
              />
            </label>

            <div className="flex items-end">
              <Button
                type="button"
                onClick={tampilkan}
                disabled={isPending || products.length === 0}
                className="h-12 w-full rounded-full text-base"
              >
                {isPending && <RefreshCw className="mr-2 size-5 animate-spin" />}
                Tampilkan
              </Button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">Periode cepat:</span>
            <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => aturPeriode("hari-ini")}>
              Hari Ini
            </Button>
            <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => aturPeriode("bulan-ini")}>
              Bulan Ini
            </Button>
            <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => aturPeriode("bulan-lalu")}>
              Bulan Lalu
            </Button>
            <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => aturPeriode("tahun-ini")}>
              Tahun Ini
            </Button>
          </div>

          {infoProduk && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-[8px] bg-muted/50 px-3 py-2 text-sm">
              <span>
                Stok gudang saat ini:{" "}
                <span className="font-semibold tabular-nums">{formatQty(infoProduk.stok_gudang_saat_ini)}</span>
              </span>
              <span>
                Stok display saat ini:{" "}
                <span className="font-semibold tabular-nums">{formatQty(infoProduk.stok_display_saat_ini)}</span>
              </span>
              <span>
                Total:{" "}
                <span className="font-semibold tabular-nums">{formatQty(infoProduk.total_saat_ini)}</span>
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-[8px] border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive print:hidden">
            {error}
          </div>
        )}

        {!report && !error && (
          <div className="flex flex-1 min-h-[300px] flex-col items-center justify-center rounded-[12px] border border-dashed border-border text-center text-muted-foreground print:hidden">
            <PackageSearch className="mb-4 size-10" />
            <p className="text-base">Pilih barang di atas untuk melihat kartu stok.</p>
          </div>
        )}

        {report && (
          <div className="kartu-stok-print flex-1 min-h-0 flex flex-col rounded-[12px] border border-border bg-background shadow-level-1 md:overflow-hidden print:border-none print:shadow-none print:rounded-none">
            {/* Tombol aksi laporan */}
            <div className="flex flex-wrap items-center justify-end gap-2 border-b border-border px-4 py-3 print:hidden">
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                disabled={isExporting || report.baris.length === 0}
                onClick={() => jalankanEkspor(() => exportKartuStokCSV(report))}
              >
                Unduh CSV
              </Button>
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                disabled={isExporting || report.baris.length === 0}
                onClick={() => jalankanEkspor(() => exportKartuStokExcel(report))}
              >
                Unduh Excel
              </Button>
              <Button
                type="button"
                className="rounded-full"
                disabled={isExporting || report.baris.length === 0}
                onClick={() => jalankanEkspor(() => exportKartuStokPDF(report, storeName))}
              >
                {isExporting ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Printer className="mr-2 size-4" />}
                Cetak / PDF
              </Button>
            </div>

            <div className="flex-1 min-h-0 overflow-auto p-4 lg:p-6 print:p-0 print:overflow-visible">
              {/* Kepala laporan */}
              <div className="mb-3 print:mb-2">
                <p className="text-lg font-bold tracking-wide text-foreground print:text-[13px]">
                  LAPORAN KARTU STOCK
                </p>
                <p className="text-sm text-muted-foreground print:text-black">
                  {storeName}
                </p>
                <p className="text-sm text-muted-foreground print:text-black">
                  Periode : {formatTanggal(report.periode.start)} s/d {formatTanggal(report.periode.end)}
                </p>
              </div>

              {/* Judul produk */}
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-1 print:border-black">
                <p className="text-base font-bold text-foreground print:text-[11px]">
                  {report.produk.sku ? `${report.produk.sku} - ` : ""}
                  {report.produk.nama}
                </p>
                {report.produk.satuan && (
                  <p className="text-sm text-muted-foreground print:text-black">
                    Satuan: {report.produk.satuan}
                  </p>
                )}
              </div>
              {!report.produk.hitung_stok && (
                <p className="mb-2 text-sm font-medium text-amber-700 print:text-black">
                  Barang ini tidak menghitung stok.
                </p>
              )}

              {/* Tabel */}
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full min-w-[820px] border-collapse text-sm print:min-w-0">
                  <thead>
                    <tr className="bg-muted/60 text-left print:bg-transparent">
                      <th className="border border-border px-2 py-2 text-center print:border-black">No</th>
                      <th className="border border-border px-2 py-2 print:border-black">Nota/Tgl</th>
                      <th className="border border-border px-2 py-2 print:border-black">Keterangan</th>
                      <th className="border border-border px-2 py-2 text-center print:border-black" colSpan={3}>
                        Quantity
                      </th>
                      <th className="border border-border px-2 py-2 text-center print:border-black">Hpp</th>
                    </tr>
                    <tr className="bg-muted/60 text-left print:bg-transparent">
                      <th className="border border-border px-2 py-1.5 print:border-black" />
                      <th className="border border-border px-2 py-1.5 print:border-black" />
                      <th className="border border-border px-2 py-1.5 print:border-black" />
                      <th className="border border-border px-2 py-1.5 text-right print:border-black">Jml</th>
                      <th className="border border-border px-2 py-1.5 text-right print:border-black">Gudang</th>
                      <th className="border border-border px-2 py-1.5 text-right print:border-black">Display</th>
                      <th className="border border-border px-2 py-1.5 print:border-black" />
                    </tr>
                  </thead>
                  <tbody>
                    {report.baris.map((b) => {
                      const rowBg =
                        b.arah === "MASUK"
                          ? "bg-emerald-50/50"
                          : b.arah === "KELUAR"
                            ? "bg-rose-50/50"
                            : "";
                      return (
                        <tr key={`${b.no}-${b.no_dokumen}`} className={`${rowBg} print:bg-transparent`}>
                          <td className="border border-border px-2 py-1.5 text-center align-top tabular-nums print:border-black">
                            {b.no}
                          </td>
                          <td className="border border-border px-2 py-1.5 align-top print:border-black">
                            <div className="font-medium">{b.no_dokumen}</div>
                            <div className="text-xs text-muted-foreground print:text-black">
                              {formatTanggal(b.tanggal)}
                            </div>
                          </td>
                          <td className="border border-border px-2 py-1.5 align-top print:border-black">
                            <div className="font-semibold">{b.jenis}</div>
                            <div className="text-xs text-muted-foreground print:text-black">
                              {b.keterangan}
                              {b.pelanggan_supplier ? " ->" : ""}
                            </div>
                          </td>
                          <td
                            className={`border border-border px-2 py-1.5 text-right align-top font-mono tabular-nums print:border-black ${
                              b.arah === "MASUK"
                                ? "text-emerald-700"
                                : b.arah === "KELUAR"
                                  ? "text-rose-700"
                                  : ""
                            } print:text-black`}
                          >
                            {formatQtySigned(b.qty, b.arah)}
                          </td>
                          <td className="border border-border px-2 py-1.5 text-right align-top font-mono tabular-nums print:border-black">
                            {saldoTeks(b.saldo_gudang)}
                          </td>
                          <td className="border border-border px-2 py-1.5 text-right align-top font-mono tabular-nums print:border-black">
                            {saldoTeks(b.saldo_display)}
                          </td>
                          <td className="border border-border px-2 py-1.5 text-right align-top font-mono tabular-nums print:border-black">
                            {b.hpp_sebelum == null && b.hpp_sesudah == null ? (
                              "—"
                            ) : b.hpp_sesudah == null || b.hpp_sesudah === b.hpp_sebelum ? (
                              formatHpp(b.hpp_sebelum)
                            ) : (
                              <>
                                <div>{formatHpp(b.hpp_sebelum)}</div>
                                <div className="text-xs text-muted-foreground print:text-black">
                                  {formatHpp(b.hpp_sesudah)}
                                </div>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {report.baris.length === 0 && (
                      <tr>
                        <td colSpan={7} className="border border-border px-3 py-8 text-center text-muted-foreground print:border-black">
                          Tidak ada mutasi pada rentang tanggal ini.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Penutup */}
              <div className="mt-3 space-y-1 rounded-[8px] border border-border bg-muted/30 p-3 text-sm print:rounded-none print:border-black print:bg-transparent print:p-2">
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>
                    <span className="font-semibold">Total Mutasi:</span> Masuk{" "}
                    <span className="font-mono tabular-nums">+{formatQty(report.total_masuk)}</span>, Keluar{" "}
                    <span className="font-mono tabular-nums">−{formatQty(report.total_keluar)}</span>, Bersih{" "}
                    <span className="font-mono tabular-nums">{formatQty(report.total_bersih)}</span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>
                    <span className="font-semibold">Saldo Akhir:</span> Gudang{" "}
                    <span className="font-mono tabular-nums">{saldoTeks(report.saldo_akhir.gudang)}</span>, Display{" "}
                    <span className="font-mono tabular-nums">{saldoTeks(report.saldo_akhir.display)}</span>, Total{" "}
                    <span className="font-mono tabular-nums">{formatQty(report.saldo_akhir.total)}</span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>
                    <span className="font-semibold">Nilai Persediaan Akhir:</span>{" "}
                    <span className="font-mono tabular-nums">
                      {new Intl.NumberFormat("id-ID", {
                        style: "currency",
                        currency: "IDR",
                        minimumFractionDigits: 0,
                        maximumFractionDigits: 0,
                      }).format(report.saldo_akhir.nilai)}
                    </span>
                  </span>
                </div>
              </div>

              {/* Catatan kaki */}
              {report.catatan.length > 0 && (
                <div className="mt-3 text-xs text-muted-foreground print:text-black">
                  <p className="font-semibold">Catatan:</p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {report.catatan.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
