"use client";

import { useState } from "react";
import { Printer, Search, Loader2, AlertCircle, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { fetchLabaRugi } from "./actions";
import { yieldToPaint } from "@/lib/export-utils";
import { ExportDropdown } from "@/components/export-dropdown";
import { terbilangRupiah } from "@/lib/terbilang";
import type { StoreSettings } from "@/lib/store-settings";
import type { LabaRugiReport } from "@/lib/laporan-laba-rugi";
import {
  buildRowsLabaRugi,
  exportLabaRugiCSV,
  exportLabaRugiExcel,
  exportLabaRugiPDF,
  NAMA_BULAN,
  type LabaRugiRow,
} from "./export-laba-rugi";

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function rowClass(kind: LabaRugiRow["kind"]) {
  switch (kind) {
    case "group":
      return "bg-muted/60 font-bold uppercase text-[12px] md:text-[13px] tracking-wide";
    case "item":
      return "border-b border-dashed border-border/70";
    case "subtotal":
      return "border-t border-foreground/40 font-semibold";
    case "total":
      return "border-y-2 border-foreground bg-muted/40 font-bold text-[15px] md:text-base";
    case "grand":
      return "border-y-2 border-foreground bg-primary/10 font-bold text-[18px] md:text-[20px]";
  }
}

export default function LabaRugiClient({
  initialData,
  store,
  initialBulan,
  initialTahun,
}: {
  initialData: LabaRugiReport | null;
  store?: StoreSettings | null;
  initialBulan: number;
  initialTahun: number;
}) {
  const storeName = store?.nama_toko?.trim() || "Putra Logam Kencana";
  const [bulan, setBulan] = useState(
    initialData?.periode?.bulan ?? initialBulan
  );
  const [tahun, setTahun] = useState(
    initialData?.periode?.tahun ?? initialTahun
  );
  const [data, setData] = useState<LabaRugiReport | null>(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isExporting, setIsExporting] = useState(false);

  const baseYear = initialTahun;
  const tahunOptions = Array.from({ length: 5 }, (_, i) => baseYear - 4 + i)
    .sort((a, b) => b - a);

  const handleFetch = async () => {
    setLoading(true);
    setError("");
    const res = await fetchLabaRugi(Number(bulan), Number(tahun));
    if (res && "data" in res && res.data) {
      setData(res.data);
    } else {
      setError(
        (res && "error" in res ? res.error : "") ||
          "Laporan tidak dapat dimuat. Silakan coba lagi."
      );
    }
    setLoading(false);
  };

  // Spinner export: ditampilkan di ExportDropdown supaya klik langsung terlihat.
  const jalankanExport = async (kerja: () => Promise<void>) => {
    setIsExporting(true);
    await yieldToPaint();
    try {
      await kerja();
    } finally {
      setIsExporting(false);
    }
  };

  const rows = data ? buildRowsLabaRugi(data) : [];
  const namaBulan = data
    ? NAMA_BULAN[data.periode.bulan - 1] ?? ""
    : "";
  const hppKosong = data?.hpp_kosong ?? { jumlah_item: 0, jumlah_transaksi: 0 };
  const calkNotes = data
    ? [
        "1. Laporan memakai HPP metode AVCO perpetual. Pendapatan dan beban dicatat sesuai periode transaksi.",
        "2. Retur penjualan mengurangi penjualan dan HPP barang yang diretur.",
        hppKosong.jumlah_item > 0
          ? `3. Terdapat ${hppKosong.jumlah_item} item terjual dengan HPP Rp 0 pada periode ini. HPP dapat dikoreksi lewat Riwayat Transaksi.`
          : "3. Tidak ada item terjual dengan HPP Rp 0 pada periode ini.",
        "4. Pendapatan di luar usaha dicatat dari modul Pendapatan Lain dan menambah laba bersih.",
        "5. Selisih kas tutup kasir hanya informasi tambahan dan tidak memengaruhi laba.",
        "6. Piutang dan hutang 0 karena transaksi diselesaikan saat itu. Kas Bank/QRIS adalah akumulasi penjualan non-tunai.",
      ]
    : [];

  return (
    <div className="bg-background border border-border rounded-[12px] shadow-[0_1px_3px_rgba(0,55,112,0.08)] relative w-full print-area print:border-none print:shadow-none print:bg-transparent">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border print:hidden">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="bulan" className="text-sm font-medium">
              Bulan
            </Label>
            <Select
              id="bulan"
              value={bulan}
              onChange={(e) => setBulan(Number(e.target.value))}
              disabled={loading}
              className="h-9 w-[140px] text-base"
            >
              {NAMA_BULAN.map((nama, idx) => (
                <option key={nama} value={idx + 1}>
                  {nama}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="tahun" className="text-sm font-medium">
              Tahun
            </Label>
            <Select
              id="tahun"
              value={tahun}
              onChange={(e) => setTahun(Number(e.target.value))}
              disabled={loading}
              className="h-9 w-[100px] text-base"
            >
              {tahunOptions.map((th) => (
                <option key={th} value={th}>
                  {th}
                </option>
              ))}
            </Select>
          </div>
          <Button
            onClick={handleFetch}
            disabled={loading}
            className="h-9 font-medium rounded-md px-4 text-sm"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
            ) : (
              <Search className="w-4 h-4 mr-2" />
            )}
            Tampilkan Laporan
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ExportDropdown
            onExportCSV={() =>
              data &&
              jalankanExport(async () => {
                await exportLabaRugiCSV(data);
              })
            }
            onExportExcel={() =>
              data &&
              jalankanExport(async () => {
                await exportLabaRugiExcel(data);
              })
            }
            onExportPDF={() =>
              data &&
              jalankanExport(async () => {
                await exportLabaRugiPDF(data, storeName);
              })
            }
            isLoading={isExporting}
            disabled={!data || loading}
          />
          <Button
            variant="outline"
            className="rounded-full px-4 h-9 gap-2"
            onClick={() => window.print()}
            disabled={!data || loading}
          >
            <Printer className="w-4 h-4" /> Cetak Laporan
          </Button>
        </div>
      </div>

      <div className="relative">
        {loading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
          </div>
        )}

        {error && !loading && (
          <div className="p-4">
            <div className="p-4 bg-destructive/10 border border-destructive/20 text-destructive text-sm rounded-lg flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {error}
            </div>
          </div>
        )}

        {!data && !loading && !error && (
          <div className="text-center py-16 px-4">
            <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center text-muted-foreground mx-auto mb-4">
              <Search className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-medium text-foreground mb-1">
              Belum ada data ditampilkan
            </h3>
            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
              Pilih Bulan dan Tahun, lalu klik &quot;Tampilkan Laporan&quot;.
            </p>
          </div>
        )}

        {data && !loading && (
          <div className="w-full max-w-6xl mx-auto p-2.5 md:p-3">
            {/* Header laporan */}
            <div className="pb-1.5 mb-1.5 border-b-2 border-foreground">
              <h2 className="text-base md:text-lg font-bold uppercase tracking-wide">
                LAPORAN LABA/RUGI ({storeName.toUpperCase()})
              </h2>
              <p className="text-sm md:text-base font-semibold mt-0.5">
                PERIODE {namaBulan.toUpperCase()} {data.periode.tahun}
              </p>
            </div>

            {hppKosong.jumlah_item > 0 && (
              <div className="mb-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] leading-snug text-amber-900 print:border-black print:bg-white print:text-black">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Perhatian: {hppKosong.jumlah_item} item dari{" "}
                  {hppKosong.jumlah_transaksi} transaksi memiliki HPP Rp 0.
                  Laba dapat terlihat lebih besar dari sebenarnya.
                </span>
              </div>
            )}

            {/* Tabel utama: keterangan + 2 kolom angka */}
            <table className="w-full border-collapse table-fixed text-[14px] leading-[1.15] text-foreground print:text-[11px]">
              <colgroup>
                <col />
                <col className="w-[27%] sm:w-[25%]" />
                <col className="w-[27%] sm:w-[25%]" />
              </colgroup>
              <thead>
                <tr className="border-b-2 border-foreground">
                  <th className="py-1 pr-2 text-left font-bold uppercase text-[13px] md:text-sm">
                    Keterangan
                  </th>
                  <th className="py-1 pl-2 text-right font-bold uppercase text-[13px] md:text-sm">
                    Bulan Ini
                  </th>
                  <th className="py-1 pl-2 text-right font-bold uppercase text-[13px] md:text-sm">
                    Akumulasi s/d Bulan Ini
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => {
                  const isGroup = row.kind === "group";
                  const isGrand = row.kind === "grand";
                  return (
                    <tr
                      key={`${row.kind}-${row.keterangan}-${idx}`}
                      className={`${rowClass(row.kind)} break-inside-avoid`}
                    >
                      <td
                        className={`pr-2 align-top ${
                          isGroup
                            ? "py-1"
                            : row.kind === "item"
                              ? "py-0.5 pl-3"
                              : row.kind === "grand"
                                ? "py-1.5"
                                : "py-1"
                        }`}
                      >
                        {row.keterangan}
                      </td>
                      <td
                        className={`pl-2 text-right align-top tabular-nums whitespace-nowrap text-[12px] sm:text-[14px] ${
                          isGroup
                            ? "py-1"
                            : row.kind === "item"
                              ? "py-0.5"
                              : row.kind === "grand"
                                ? "py-1.5 text-[16px] sm:text-[18px]"
                                : "py-1"
                        } ${isGrand && row.bulanIni < 0 ? "text-destructive" : ""}`}
                      >
                        {isGroup ? "" : formatIDR(row.bulanIni)}
                      </td>
                      <td
                        className={`pl-2 text-right align-top tabular-nums whitespace-nowrap text-[12px] sm:text-[14px] ${
                          isGroup
                            ? "py-1"
                            : row.kind === "item"
                              ? "py-0.5"
                              : row.kind === "grand"
                                ? "py-1.5 text-[16px] sm:text-[18px]"
                                : "py-1"
                        } ${isGrand && row.akumulasi < 0 ? "text-destructive" : ""}`}
                      >
                        {isGroup ? "" : formatIDR(row.akumulasi)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Informasi tambahan: tidak mengubah laba */}
            <div className="mt-1.5 rounded-md bg-muted/40 px-3 py-1 text-[12px] text-muted-foreground flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 print:border print:border-black print:bg-white print:text-black">
              <span>
                Informasi Tambahan (tidak memengaruhi laba): Selisih Kas Tutup
                Kasir
              </span>
              <span className="font-medium tabular-nums text-foreground print:text-black">
                Bulan Ini: {formatIDR(data.informasi_tambahan.selisih_kas)}
              </span>
            </div>

            <p className="hidden print:block text-sm text-muted-foreground text-right mt-1">
              Terbilang: {terbilangRupiah(data.hasil.laba_bersih)}
            </p>

            {/* Catatan atas Laporan Keuangan (CaLK): dilipat di layar, lengkap saat cetak */}
            <details className="mt-1.5 text-[12px] leading-snug text-muted-foreground border-t border-dashed border-border pt-1 print:hidden">
              <summary className="cursor-pointer font-semibold uppercase tracking-wider text-[11px]">
                Catatan atas Laporan Keuangan
              </summary>
              <div className="mt-1 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-0.5">
                {calkNotes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </div>
            </details>
            <div className="hidden print:block text-[11px] leading-snug text-muted-foreground border-t border-dashed border-border pt-2 mt-2 print:text-black print:border-black">
              <p className="font-semibold uppercase tracking-wider text-[10px]">
                Catatan atas Laporan Keuangan
              </p>
              {calkNotes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>

            {/* Tanda tangan untuk cetak */}
            <div className="hidden print:grid grid-cols-2 gap-20 p-8 text-center text-sm border-t border-border mt-8">
              <div className="space-y-16">
                <p>Disetujui oleh,</p>
                <div className="border-t border-border mx-auto w-40"></div>
                <p className="font-bold">( Pemilik )</p>
              </div>
              <div className="space-y-16">
                <p>Dibuat oleh,</p>
                <div className="border-t border-border mx-auto w-40"></div>
                <p className="font-bold">( Kasir / Admin )</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
