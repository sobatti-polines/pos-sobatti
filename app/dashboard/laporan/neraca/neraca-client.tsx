"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { id } from "date-fns/locale";
import {
  Printer,
  Search,
  Loader2,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { fetchNeraca, fetchNeracaDetail } from "./actions";
import {
  exportNeracaCSV,
  exportNeracaExcel,
  exportNeracaPDF,
} from "./export-neraca";
import { yieldToPaint } from "@/lib/export-utils";
import { ExportDropdown } from "@/components/export-dropdown";
import { terbilangRupiah } from "@/lib/terbilang";
import { getTodayWIB } from "@/lib/utils";
import type { StoreSettings } from "@/lib/store-settings";
import type { NeracaBaris, NeracaDetail, NeracaReport } from "@/lib/neraca";

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function tanggalIndo(tanggal: string) {
  return format(new Date(`${tanggal}T00:00:00`), "dd MMMM yyyy", {
    locale: id,
  });
}

type JenisBaris = "group" | "item" | "subtotal" | "total" | "grand";

function rowClass(jenis: JenisBaris) {
  switch (jenis) {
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

function cellPadding(jenis: JenisBaris) {
  switch (jenis) {
    case "group":
      return "py-1";
    case "item":
      return "py-0.5 pl-3";
    case "grand":
      return "py-1.5";
    default:
      return "py-1";
  }
}

function TitikSumber({ sumber }: { sumber: NeracaBaris["sumber"] }) {
  return (
    <span
      title={sumber === "otomatis" ? "Data otomatis" : "Data manual"}
      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
        sumber === "otomatis" ? "bg-sky-400" : "bg-amber-400"
      } print:hidden`}
    />
  );
}

function BarisTabel({
  label,
  jumlah,
  jenis,
  drill,
  sumber,
  onDetail,
}: {
  label: string;
  jumlah?: number;
  jenis: JenisBaris;
  drill?: string;
  sumber?: NeracaBaris["sumber"];
  onDetail?: (kode?: string, sumber?: NeracaBaris["sumber"]) => void;
}) {
  const isGroup = jenis === "group";
  const isGrand = jenis === "grand";
  const padding = cellPadding(jenis);
  return (
    <tr className={`${rowClass(jenis)} break-inside-avoid`}>
      <td className={`pr-2 align-top ${padding}`}>
        {drill && onDetail ? (
          <button
            type="button"
            onClick={() => onDetail(drill, sumber)}
            className="inline-flex items-center gap-1.5 text-left underline decoration-dotted decoration-1 underline-offset-4 hover:text-primary print:no-underline"
            title="Klik untuk melihat rincian"
          >
            {label}
            {sumber && <TitikSumber sumber={sumber} />}
          </button>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            {label}
            {!isGroup && sumber && <TitikSumber sumber={sumber} />}
          </span>
        )}
      </td>
      <td
        className={`pl-2 text-right align-top tabular-nums whitespace-nowrap ${
          isGrand
            ? "text-[16px] sm:text-[18px]"
            : "text-[12px] sm:text-[14px]"
        } ${padding}`}
      >
        {isGroup || jumlah === undefined ? "" : formatIDR(jumlah)}
      </td>
    </tr>
  );
}

function TabelSisi({
  judul,
  children,
}: {
  judul: string;
  children: ReactNode;
}) {
  return (
    <table className="w-full border-collapse table-fixed text-[14px] leading-[1.15] text-foreground print:text-[11px]">
      <colgroup>
        <col />
        <col className="w-[44%]" />
      </colgroup>
      <thead>
        <tr className="border-b-2 border-foreground">
          <th className="py-1 pr-2 text-left font-bold uppercase text-[13px] md:text-sm">
            {judul}
          </th>
          <th className="py-1 pl-2 text-right font-bold uppercase text-[13px] md:text-sm">
            Jumlah
          </th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export default function NeracaClient({
  initialData,
  store,
  npwp,
  defaultDate,
}: {
  initialData: NeracaReport | null;
  store?: StoreSettings | null;
  npwp?: string | null;
  defaultDate?: string;
}) {
  const [date, setDate] = useState(
    initialData?.tanggal || defaultDate || getTodayWIB()
  );
  const [data, setData] = useState<NeracaReport | null>(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isExporting, setIsExporting] = useState(false);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detail, setDetail] = useState<NeracaDetail | null>(null);
  const [detailSumber, setDetailSumber] = useState<NeracaBaris["sumber"] | null>(
    null
  );

  const handleFetch = async () => {
    setLoading(true);
    setError("");
    const res = await fetchNeraca(date);
    if (res.data) {
      setData(res.data);
    } else {
      setError(res.error || "Neraca tidak dapat dimuat. Silakan coba lagi.");
    }
    setLoading(false);
  };

  const handleDetail = async (
    kode?: string,
    sumber?: NeracaBaris["sumber"]
  ) => {
    if (!kode || !data) return;
    setDetailOpen(true);
    setDetail(null);
    setDetailError("");
    setDetailSumber(sumber ?? null);
    setDetailLoading(true);
    const res = await fetchNeracaDetail(kode, data.tanggal);
    if (res.data) {
      setDetail(res.data);
    } else {
      setDetailError(res.error || "Rincian tidak dapat dimuat.");
    }
    setDetailLoading(false);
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

  const storeName = store?.nama_toko?.trim() || "Putra Logam Kencana";

  const calkNotes = data
    ? [
        "1. Neraca disusun dari data operasional dan Saldo Awal. Persediaan dinilai dengan metode AVCO perpetual. Laba mengikuti Laporan Laba Rugi.",
        "2. Piutang usaha Rp 0 karena fitur piutang sudah dihapus. Piutang lain-lain mengikuti Saldo Awal.",
        "3. Kas adalah kas kasir (laci) ditambah kas admin. Bank adalah penjualan dan transaksi non-tunai.",
        "4. Hutang mengikuti data Kewajiban. Hutang Pajak adalah akumulasi pajak penjualan yang belum disetor.",
        "5. Selisih kas tutup kasir hanya informasi tambahan dan tidak menambah ekuitas.",
        "6. Penyusutan aset tetap memakai angka manual. Selisih yang belum seimbang dijelaskan di Panel Diagnosa.",
        "Keterangan: titik biru = data otomatis, titik kuning = data manual.",
      ]
    : [];

  const hpJangkaPanjang = data?.kewajiban.jangka_panjang.baris[0];

  return (
    <div className="bg-background border border-border rounded-[12px] shadow-[0_1px_3px_rgba(0,55,112,0.08)] relative w-full print-area print:border-none print:shadow-none print:bg-transparent">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border print:hidden">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="date" className="text-sm font-medium">
              Tanggal
            </Label>
            <Input
              id="date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              disabled={loading}
              className="h-9 w-[150px] text-base"
            />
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
              jalankanExport(async () => {
                if (data) await exportNeracaCSV(data);
              })
            }
            onExportExcel={() =>
              jalankanExport(async () => {
                if (data) await exportNeracaExcel(data);
              })
            }
            onExportPDF={() =>
              jalankanExport(async () => {
                if (data) await exportNeracaPDF(data, storeName);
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
              Atur Tanggal, lalu klik &quot;Tampilkan Laporan&quot;. Pastikan
              Modal Awal dan Saldo Awal sudah diatur di Pengaturan Keuangan.
            </p>
          </div>
        )}

        {data && !loading && (
          <div className="w-full p-2.5 md:p-3 neraca-print">
            {/* Header laporan: sama dengan Laporan Laba Rugi */}
            <div className="pb-1.5 mb-1.5 border-b-2 border-foreground">
              <h2 className="text-base md:text-lg print:text-[14px] font-bold uppercase tracking-wide">
                LAPORAN NERACA ({storeName.toUpperCase()})
              </h2>
              <p className="text-sm md:text-base print:text-[12px] font-semibold mt-0.5">
                PER {tanggalIndo(data.tanggal).toUpperCase()}
              </p>
              {npwp && (
                <p className="text-[11px] text-muted-foreground mt-0.5 print:text-black">
                  NPWP: {npwp}
                </p>
              )}
            </div>

            {/* Dua tabel sisi: Aktiva | Pasiva */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4">
              <TabelSisi judul="Aktiva">
                <BarisTabel label="Aktiva Lancar" jenis="group" />
                {data.aset.lancar.baris.map((b) => (
                  <BarisTabel
                    key={b.kode}
                    label={b.label}
                    jumlah={b.jumlah}
                    jenis="item"
                    drill={b.drill}
                    sumber={b.sumber}
                    onDetail={handleDetail}
                  />
                ))}
                <BarisTabel
                  label="Jumlah Aktiva Lancar"
                  jumlah={data.aset.lancar.total}
                  jenis="subtotal"
                />

                <BarisTabel label="Aktiva Tetap" jenis="group" />
                {data.aset.tetap.baris.map((b) => (
                  <BarisTabel
                    key={b.kode}
                    label={b.label}
                    jumlah={b.jumlah}
                    jenis="item"
                    drill={b.drill}
                    sumber={b.sumber}
                    onDetail={handleDetail}
                  />
                ))}
                <BarisTabel
                  label="Jumlah Aktiva Tetap"
                  jumlah={data.aset.tetap.total}
                  jenis="subtotal"
                />
                <BarisTabel
                  label="Jumlah Aktiva"
                  jumlah={data.aset.total_aset}
                  jenis="grand"
                />
              </TabelSisi>

              <TabelSisi judul="Pasiva">
                <BarisTabel label="Hutang Lancar" jenis="group" />
                {data.kewajiban.lancar.baris.map((b) => (
                  <BarisTabel
                    key={b.kode}
                    label={b.label}
                    jumlah={b.jumlah}
                    jenis="item"
                    drill={b.drill}
                    sumber={b.sumber}
                    onDetail={handleDetail}
                  />
                ))}
                <BarisTabel
                  label="Jumlah Hutang Lancar"
                  jumlah={data.kewajiban.lancar.total}
                  jenis="subtotal"
                />

                <BarisTabel label="Hutang Jangka Panjang" jenis="group" />
                <BarisTabel
                  label="Jumlah Hutang Jangka Panjang"
                  jumlah={data.kewajiban.jangka_panjang.total}
                  jenis="subtotal"
                  drill={hpJangkaPanjang?.drill}
                  sumber={hpJangkaPanjang?.sumber}
                  onDetail={handleDetail}
                />

                <BarisTabel label="Modal" jenis="group" />
                {data.modal.baris.map((b) => (
                  <BarisTabel
                    key={b.kode}
                    label={b.label}
                    jumlah={b.jumlah}
                    jenis="item"
                    drill={b.drill}
                    sumber={b.sumber}
                    onDetail={handleDetail}
                  />
                ))}
                <BarisTabel
                  label="Jumlah Modal"
                  jumlah={data.modal.total}
                  jenis="subtotal"
                />
                <BarisTabel
                  label="Jumlah Pasiva"
                  jumlah={data.total_pasiva}
                  jenis="grand"
                />
              </TabelSisi>
            </div>

            {/* Panel Diagnosa: gaya sama dengan peringatan Laba Rugi */}
            {data.seimbang ? (
              <div className="mt-2 flex items-start gap-2 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-[13px] leading-snug text-emerald-900 print:border-black print:bg-white print:text-black">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Seimbang: Jumlah Aktiva sama dengan Jumlah Pasiva.</span>
              </div>
            ) : (
              <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] leading-snug text-amber-900 print:border-black print:bg-white print:text-black">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                    <span>Selisih (harus Rp 0)</span>
                    <span className="tabular-nums">
                      {formatIDR(data.selisih)}
                    </span>
                  </div>
                  {data.diagnosa.penyebab.length > 0 && (
                    <>
                      {data.diagnosa.penyebab.map((p) => (
                        <div
                          key={p.label}
                          className="flex items-start justify-between gap-3"
                        >
                          <span>{p.label}</span>
                          <span className="shrink-0 tabular-nums">
                            {formatIDR(p.jumlah)}
                          </span>
                        </div>
                      ))}
                      <div className="flex items-start justify-between gap-3 border-t border-amber-200 pt-0.5 font-medium">
                        <span>Belum teridentifikasi</span>
                        <span className="shrink-0 tabular-nums">
                          {formatIDR(data.diagnosa.belum_teridentifikasi)}
                        </span>
                      </div>
                    </>
                  )}
                  {data.diagnosa.catatan.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4 text-[12px]">
                      {data.diagnosa.catatan.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            <div className="mt-1.5 rounded-md bg-muted/40 px-3 py-1 text-[12px] text-muted-foreground flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 print:border print:border-black print:bg-white print:text-black">
              <span>
                Informasi Tambahan (tidak memengaruhi neraca): Selisih Kas Tutup
                Kasir
              </span>
              <span className="font-medium tabular-nums text-foreground print:text-black">
                {formatIDR(data.informasi_tambahan.selisih_kas)}
              </span>
            </div>

            <p className="hidden print:block text-sm text-muted-foreground text-right mt-1">
              Terbilang: {terbilangRupiah(data.aset.total_aset)}
            </p>

            {/* CaLK: dilipat di layar, lengkap saat cetak */}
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

      {/* Dialog Rincian Akun */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-lg">
              {detail?.judul || "Rincian Akun"}
            </DialogTitle>
            <DialogDescription className="text-sm">
              {data ? `Per tanggal ${tanggalIndo(data.tanggal)}` : ""}
              {detailSumber
                ? ` · Sumber: ${
                    detailSumber === "otomatis" ? "otomatis" : "manual"
                  }`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {detailLoading && (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          )}

          {detailError && !detailLoading && (
            <div className="flex items-center gap-2 rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {detailError}
            </div>
          )}

          {detail && !detailLoading && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
                <span className="font-medium">Total</span>
                <span className="font-bold tabular-nums text-base">
                  {formatIDR(detail.total)}
                </span>
              </div>

              {detail.rows.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-6 text-center text-sm text-muted-foreground">
                  <p>Tidak ada dokumen. Data akun ini belum diisi.</p>
                  {detailSumber === "manual" && (
                    <Button asChild variant="outline" size="sm" className="gap-2" onClick={() => setDetailOpen(false)}>
                      <Link href="/dashboard/settings/keuangan/saldo-awal">
                        Isi Saldo Awal &amp; Aset Tetap
                      </Link>
                    </Button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-xs md:text-sm">
                    <thead className="bg-muted/60 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Tanggal</th>
                        <th className="px-3 py-2 font-medium">Dokumen</th>
                        <th className="px-3 py-2 font-medium">Keterangan</th>
                        <th className="px-3 py-2 text-right font-medium">
                          Jumlah
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {detail.rows.map((r, idx) => (
                        <tr key={`${r.dokumen}-${r.tanggal}-${idx}`}>
                          <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                            {r.tanggal
                              ? format(
                                  new Date(`${r.tanggal}T00:00:00`),
                                  "dd/MM/yyyy"
                                )
                              : "-"}
                          </td>
                          <td className="px-3 py-2">{r.dokumen}</td>
                          <td className="px-3 py-2 text-muted-foreground">
                            {r.keterangan}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                            {formatIDR(r.jumlah)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {detail.catatan && (
                <p className="text-xs text-muted-foreground">{detail.catatan}</p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
