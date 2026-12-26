"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, RefreshCw, ListChecks, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  JURNAL_SUMBER_LABEL,
  type BukuJurnalResult,
} from "@/lib/buku-jurnal";
import {
  KELOMPOK_AKUN_LABEL,
  URUTAN_KELOMPOK,
  type Akun,
} from "@/lib/akun";
import type { UjiSilangResult } from "@/lib/uji-silang";
import { fetchBukuJurnal, fetchUjiSilang } from "./actions";

function formatIDR(n: number | null | undefined) {
  if (n == null) return "—";
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function formatTanggal(t: string) {
  if (!t) return "—";
  try {
    return new Intl.DateTimeFormat("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(`${t}T00:00:00`));
  } catch {
    return t;
  }
}

type Tab = "jurnal" | "akun" | "silang";

export default function BukuJurnalClient({
  initialData,
  initialAkun,
  defaultStart,
  defaultEnd,
}: {
  initialData: BukuJurnalResult | null;
  initialAkun: Akun[];
  defaultStart: string;
  defaultEnd: string;
}) {
  const [tab, setTab] = useState<Tab>("jurnal");
  const [start, setStart] = useState(initialData?.periode.start || defaultStart);
  const [end, setEnd] = useState(initialData?.periode.end || defaultEnd);
  const [data, setData] = useState<BukuJurnalResult | null>(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [tanggalSilang, setTanggalSilang] = useState(
    initialData?.periode.end || defaultEnd
  );
  const [silang, setSilang] = useState<UjiSilangResult | null>(null);
  const [loadingSilang, setLoadingSilang] = useState(false);
  const [errorSilang, setErrorSilang] = useState("");

  const muatJurnal = async () => {
    if (!start || !end) {
      setError("Tanggal mulai dan tanggal akhir wajib diisi.");
      return;
    }
    if (start > end) {
      setError("Tanggal mulai tidak boleh lebih besar dari tanggal akhir.");
      return;
    }
    setLoading(true);
    setError("");
    const res = await fetchBukuJurnal(start, end);
    if (res.data) {
      setData(res.data);
    } else {
      setError(res.error || "Buku Jurnal tidak dapat dimuat. Silakan coba lagi.");
    }
    setLoading(false);
  };

  const jalankanUjiSilang = async () => {
    if (!tanggalSilang) {
      setErrorSilang("Tanggal uji silang wajib diisi.");
      return;
    }
    setLoadingSilang(true);
    setErrorSilang("");
    const res = await fetchUjiSilang(tanggalSilang);
    if (res.data) {
      setSilang(res.data);
    } else {
      setErrorSilang(
        res.error || "Uji silang tidak dapat dijalankan. Silakan coba lagi."
      );
    }
    setLoadingSilang(false);
  };

  const tabClass = (aktif: boolean) =>
    aktif
      ? "bg-primary text-primary-foreground hover:bg-primary/90"
      : "bg-muted text-muted-foreground hover:bg-muted/80";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2 print:hidden">
        <button
          type="button"
          className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${tabClass(tab === "jurnal")}`}
          onClick={() => setTab("jurnal")}
        >
          Jurnal
        </button>
        <button
          type="button"
          className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${tabClass(tab === "akun")}`}
          onClick={() => setTab("akun")}
        >
          Daftar Akun
        </button>
        <button
          type="button"
          className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${tabClass(tab === "silang")}`}
          onClick={() => setTab("silang")}
        >
          Uji Silang
        </button>
      </div>

      {tab === "jurnal" && (
        <>
          <div className="flex flex-wrap items-end gap-3 print:hidden">
            <div className="flex flex-col gap-1">
              <Label htmlFor="jurnal-start" className="text-xs text-muted-foreground">
                Tanggal mulai
              </Label>
              <Input
                id="jurnal-start"
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="w-[170px] rounded-[6px]"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="jurnal-end" className="text-xs text-muted-foreground">
                Tanggal akhir
              </Label>
              <Input
                id="jurnal-end"
                type="date"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="w-[170px] rounded-[6px]"
              />
            </div>
            <Button onClick={muatJurnal} disabled={loading} className="gap-2">
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              Tampilkan
            </Button>
          </div>

          {error && (
            <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {error}
            </p>
          )}

          {data && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-border bg-card px-4 py-3">
                  <p className="text-xs text-muted-foreground">Jumlah entri</p>
                  <p className="text-xl font-medium tabular-nums">
                    {data.total_entri.toLocaleString("id-ID")}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card px-4 py-3">
                  <p className="text-xs text-muted-foreground">Total debit</p>
                  <p className="text-xl font-medium tabular-nums">
                    {formatIDR(data.total_debit)}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card px-4 py-3">
                  <p className="text-xs text-muted-foreground">Total kredit</p>
                  <p className="text-xl font-medium tabular-nums">
                    {formatIDR(data.total_kredit)}
                  </p>
                </div>
              </div>

              {data.terpotong && (
                <p className="text-sm text-muted-foreground">
                  Menampilkan {data.entri.length} entri terbaru dari{" "}
                  {data.total_entri} entri. Perkecil rentang tanggal untuk
                  melihat entri lain.
                </p>
              )}

              {data.entri.length === 0 ? (
                <p className="rounded-xl border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
                  Tidak ada transaksi pada periode ini.
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {data.entri.map((e) => (
                    <div
                      key={e.id}
                      className="overflow-hidden rounded-xl border border-border bg-card"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{e.dokumen}</span>
                          <Badge variant="outline">
                            {JURNAL_SUMBER_LABEL[e.sumber]}
                          </Badge>
                          <span className="text-muted-foreground">
                            {e.keterangan}
                          </span>
                        </div>
                        <span className="text-muted-foreground tabular-nums">
                          {formatTanggal(e.tanggal)}
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                              <th className="px-4 py-2 font-medium">Akun</th>
                              <th className="px-4 py-2 text-right font-medium">
                                Debit
                              </th>
                              <th className="px-4 py-2 text-right font-medium">
                                Kredit
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {e.baris.map((b, idx) => (
                              <tr
                                key={`${e.id}-${b.akun_kode}-${idx}`}
                                className="border-t border-dashed border-border/70"
                              >
                                <td className="px-4 py-1.5">
                                  <span className="mr-2 text-muted-foreground tabular-nums">
                                    {b.akun_kode}
                                  </span>
                                  {b.akun_nama}
                                </td>
                                <td className="px-4 py-1.5 text-right tabular-nums">
                                  {b.debit !== 0 ? formatIDR(b.debit) : ""}
                                </td>
                                <td className="px-4 py-1.5 text-right tabular-nums">
                                  {b.kredit !== 0 ? formatIDR(b.kredit) : ""}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                {data.catatan.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      {tab === "akun" && (
        <>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-sm text-muted-foreground">
            Daftar akun referensi. Untuk menambah, mengubah, atau menghapus
            akun, buka halaman kelola.
          </p>
          <Button asChild size="lg" className="h-11 gap-2 text-base">
            <Link href="/dashboard/settings/keuangan/akun">
              <Pencil className="h-4 w-4" />
              Kelola Daftar Akun
            </Link>
          </Button>
        </div>
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Kode</th>
                  <th className="px-4 py-2 font-medium">Nama Akun</th>
                  <th className="px-4 py-2 font-medium">Kelompok</th>
                  <th className="px-4 py-2 font-medium">Saldo Normal</th>
                  <th className="px-4 py-2 font-medium">Keterangan</th>
                </tr>
              </thead>
              <tbody>
                {URUTAN_KELOMPOK.flatMap((kelompok) =>
                  initialAkun
                    .filter((a) => a.kelompok === kelompok)
                    .map((a, idx, arr) => (
                      <tr
                        key={a.kode}
                        className={
                          idx === 0
                            ? "border-t-2 border-border bg-muted/20"
                            : "border-t border-dashed border-border/70"
                        }
                      >
                        <td className="px-4 py-1.5 tabular-nums">{a.kode}</td>
                        <td className="px-4 py-1.5">
                          {a.nama}
                          {idx === 0 && arr.length > 0 && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              {KELOMPOK_AKUN_LABEL[kelompok]}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-1.5 text-muted-foreground">
                          {KELOMPOK_AKUN_LABEL[a.kelompok]}
                        </td>
                        <td className="px-4 py-1.5 text-muted-foreground">
                          {a.saldo_normal === "DEBIT" ? "Debit" : "Kredit"}
                        </td>
                        <td className="px-4 py-1.5 text-muted-foreground">
                          {a.keterangan || "—"}
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}

      {tab === "silang" && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="silang-date" className="text-xs text-muted-foreground">
                Tanggal laporan
              </Label>
              <Input
                id="silang-date"
                type="date"
                value={tanggalSilang}
                onChange={(e) => setTanggalSilang(e.target.value)}
                className="w-[170px] rounded-[6px]"
              />
            </div>
            <Button
              onClick={jalankanUjiSilang}
              disabled={loadingSilang}
              className="gap-2"
            >
              {loadingSilang ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ListChecks className="w-4 h-4" />
              )}
              Jalankan Uji Silang
            </Button>
          </div>

          {errorSilang && (
            <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {errorSilang}
            </p>
          )}

          {silang && (
            <>
              <div
                className={`rounded-xl border px-4 py-3 text-sm ${
                  silang.cocok_semua
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                }`}
              >
                {silang.cocok_semua
                  ? "Semua akun yang diuji cocok dengan angka Neraca."
                  : "Ada selisih antara Buku Jurnal dan Neraca. Lihat tabel di bawah."}
              </div>

              <div className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 font-medium">Akun</th>
                        <th className="px-4 py-2 text-right font-medium">
                          Saldo Jurnal
                        </th>
                        <th className="px-4 py-2 text-right font-medium">
                          Saldo Neraca
                        </th>
                        <th className="px-4 py-2 text-right font-medium">
                          Selisih
                        </th>
                        <th className="px-4 py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {silang.baris.map((b) => (
                        <tr
                          key={b.akun_kode}
                          className="border-t border-dashed border-border/70 align-top"
                        >
                          <td className="px-4 py-2">
                            <span className="mr-2 text-muted-foreground tabular-nums">
                              {b.akun_kode}
                            </span>
                            {b.akun_nama}
                            {b.catatan && (
                              <p className="mt-1 text-xs text-muted-foreground">
                                {b.catatan}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatIDR(b.saldo_jurnal)}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatIDR(b.saldo_neraca)}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatIDR(b.selisih)}
                          </td>
                          <td className="px-4 py-2">
                            <Badge
                              variant={
                                b.status === "SELISIH"
                                  ? "destructive"
                                  : b.status === "COCOK"
                                    ? "secondary"
                                    : "outline"
                              }
                            >
                              {b.status === "COCOK"
                                ? "Cocok"
                                : b.status === "SELISIH"
                                  ? "Selisih"
                                  : "Info"}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-border bg-card">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 font-medium">Ringkasan</th>
                        <th className="px-4 py-2 text-right font-medium">
                          Jurnal
                        </th>
                        <th className="px-4 py-2 text-right font-medium">
                          Neraca
                        </th>
                        <th className="px-4 py-2 text-right font-medium">
                          Selisih
                        </th>
                        <th className="px-4 py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {silang.ringkasan.map((r, i) => (
                        <tr
                          key={i}
                          className="border-t border-dashed border-border/70 align-top"
                        >
                          <td className="px-4 py-2">
                            {r.label}
                            {r.catatan && (
                              <p className="mt-1 text-xs text-muted-foreground">
                                {r.catatan}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatIDR(r.jurnal)}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatIDR(r.neraca)}
                          </td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {formatIDR(r.selisih)}
                          </td>
                          <td className="px-4 py-2">
                            <Badge
                              variant={
                                r.status === "SELISIH" ? "destructive" : "secondary"
                              }
                            >
                              {r.status === "COCOK" ? "Cocok" : "Selisih"}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                {silang.catatan.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
