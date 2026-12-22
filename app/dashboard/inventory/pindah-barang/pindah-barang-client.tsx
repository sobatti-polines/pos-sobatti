"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRightLeft,
  Ban,
  Check,
  Minus,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import DataTable, { type Column, type FilterDef } from "@/components/data-table";
import { useTable } from "@/hooks/use-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { processPerpindahanBarang, voidPerpindahanBarang } from "./actions";
import type { PenggunaRow, ProdukRow, RiwayatRow } from "./types";

type Arah = "GUDANG_KE_DISPLAY" | "DISPLAY_KE_GUDANG";

interface ItemBaris {
  id_produk: number;
  nama_produk: string;
  qty: string;
  satuan: string;
  ratio: number;
  stok_gudang: number;
  stok_display: number;
  pilihanSatuan: { label: string; ratio: number }[];
}

function hariIniWIB() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatAngka(n: number) {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(n);
}

function formatTanggal(value: string) {
  const d = new Date(value);
  if (isNaN(d.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

/** Samakan huruf, spasi ganda, dan tanda baca supaya pencarian tidak meleset. */
function normalisasiTeks(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Cocokkan semua kata yang diketik, tanpa peduli urutan, spasi, atau tanda baca. */
function cocokCari(target: string, kataCari: string[]) {
  if (kataCari.length === 0) return false;
  const t = normalisasiTeks(target);
  return kataCari.every((k) => t.includes(k));
}

export default function PindahBarangClient({
  produk,
  pegawai,
  riwayat,
}: {
  produk: ProdukRow[];
  pegawai: PenggunaRow[];
  riwayat: RiwayatRow[];
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"catat" | "riwayat">("catat");
  const [isPending, startTransition] = useTransition();

  // ---------------- Form catat ----------------
  const [arah, setArah] = useState<Arah>("GUDANG_KE_DISPLAY");
  const [tgl, setTgl] = useState(hariIniWIB());
  const [idPelaksana, setIdPelaksana] = useState("");
  const [keterangan, setKeterangan] = useState("");
  const [items, setItems] = useState<ItemBaris[]>([]);
  const [cari, setCari] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sukses, setSukses] = useState<string | null>(null);

  const hasilCari = useMemo(() => {
    const kataCari = normalisasiTeks(cari).split(" ").filter(Boolean);
    if (kataCari.length === 0) return [];
    const q = kataCari.join(" ");

    const cocok = produk.filter((p) => {
      if (items.some((it) => it.id_produk === p.id)) return false;
      return (
        cocokCari(p.nama_produk, kataCari) ||
        cocokCari(p.sku ?? "", kataCari) ||
        cocokCari(p.barcode ?? "", kataCari)
      );
    });

    // Produk yang cocok di awal nama didahulukan, lalu yang lacak stoknya aktif.
    return cocok
      .sort((a, b) => {
        const aPrefix = normalisasiTeks(a.nama_produk).startsWith(q) ? 0 : 1;
        const bPrefix = normalisasiTeks(b.nama_produk).startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        if (a.hitung_stok !== b.hitung_stok) return a.hitung_stok ? -1 : 1;
        return a.nama_produk.localeCompare(b.nama_produk, "id");
      })
      .slice(0, 15);
  }, [cari, produk, items]);

  const stokTersedia = (item: ItemBaris) =>
    arah === "GUDANG_KE_DISPLAY" ? item.stok_gudang : item.stok_display;

  const tambahItem = (p: ProdukRow) => {
    if (!p.hitung_stok) {
      setError(
        `Produk ${p.nama_produk} tidak dilacak stoknya, jadi tidak bisa dipindah.`
      );
      return;
    }
    const ratio = Number(p.conversion_ratio) > 0 ? Number(p.conversion_ratio) : 1;
    const satuanBesar = (p.jual_satuan ?? "").trim();
    const pilihanSatuan = [{ label: "Pcs", ratio: 1 }];
    if (satuanBesar && ratio > 1) {
      pilihanSatuan.push({ label: satuanBesar, ratio });
    }

    setItems((prev) => [
      ...prev,
      {
        id_produk: p.id,
        nama_produk: p.nama_produk,
        qty: "1",
        satuan: pilihanSatuan[pilihanSatuan.length - 1].label,
        ratio: pilihanSatuan[pilihanSatuan.length - 1].ratio,
        stok_gudang: Number(p.stok_gudang ?? 0),
        stok_display: Number(p.stok ?? 0),
        pilihanSatuan,
      },
    ]);
    setCari("");
    setError(null);
    setSukses(null);
  };

  const ubahQty = (id: number, nilai: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id_produk === id ? { ...it, qty: nilai } : it))
    );
  };

  const ubahSatuan = (id: number, label: string) => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.id_produk !== id) return it;
        const pilih = it.pilihanSatuan.find((s) => s.label === label);
        return { ...it, satuan: label, ratio: pilih?.ratio ?? 1 };
      })
    );
  };

  const hapusItem = (id: number) => {
    setItems((prev) => prev.filter((it) => it.id_produk !== id));
  };

  const resetForm = () => {
    setItems([]);
    setKeterangan("");
    setCari("");
    setIdPelaksana("");
    setArah("GUDANG_KE_DISPLAY");
    setTgl(hariIniWIB());
  };

  const simpan = () => {
    setError(null);
    setSukses(null);

    if (!idPelaksana) {
      setError("Pilih dulu pegawai yang membawa barang.");
      return;
    }
    if (items.length === 0) {
      setError("Belum ada barang. Cari nama barang lalu klik untuk menambah.");
      return;
    }

    for (const it of items) {
      const qty = Number(it.qty);
      if (!qty || qty <= 0) {
        setError(`Jumlah untuk ${it.nama_produk} harus lebih dari 0.`);
        return;
      }
      const qtyBase = qty * it.ratio;
      const tersedia = stokTersedia(it);
      if (qtyBase > tersedia) {
        setError(
          `Stok ${it.nama_produk} tidak cukup. Tersedia ${formatAngka(tersedia)} Pcs.`
        );
        return;
      }
    }

    startTransition(async () => {
      const res = await processPerpindahanBarang({
        tgl_perpindahan: tgl,
        arah,
        id_pelaksana: Number(idPelaksana),
        keterangan,
        items: items.map((it) => ({
          id_produk: it.id_produk,
          qty_input: Number(it.qty),
          satuan_input: it.satuan,
          conversion_ratio: it.ratio,
        })),
      });

      if (res.error) {
        setError(res.error);
        return;
      }

      setSukses(
        `Berhasil. Dokumen ${res.nomor_do ?? ""} sudah dicatat dan stok sudah pindah.`
      );
      resetForm();
      router.refresh();
    });
  };

  // ---------------- Riwayat ----------------
  const [cariRiwayat, setCariRiwayat] = useState("");
  const [filterArah, setFilterArah] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterPelaksana, setFilterPelaksana] = useState("all");
  const [filterTanggal, setFilterTanggal] = useState({ start: "", end: "" });
  const [voidTarget, setVoidTarget] = useState<RiwayatRow | null>(null);
  const [alasanVoid, setAlasanVoid] = useState("");
  const [errorVoid, setErrorVoid] = useState<string | null>(null);

  const dataRiwayat = useMemo(() => {
    let hasil = [...riwayat];
    const kataCari = normalisasiTeks(cariRiwayat).split(" ").filter(Boolean);

    if (kataCari.length > 0) {
      hasil = hasil.filter(
        (r) =>
          cocokCari(r.nama_produk, kataCari) ||
          cocokCari(r.nomor_do, kataCari)
      );
    }
    if (filterArah !== "all") hasil = hasil.filter((r) => r.arah === filterArah);
    if (filterStatus !== "all") hasil = hasil.filter((r) => r.status === filterStatus);
    if (filterPelaksana !== "all") hasil = hasil.filter((r) => r.pelaksana === filterPelaksana);

    if (filterTanggal.start) {
      hasil = hasil.filter((r) => r.tgl_perpindahan.slice(0, 10) >= filterTanggal.start);
    }
    if (filterTanggal.end) {
      hasil = hasil.filter((r) => r.tgl_perpindahan.slice(0, 10) <= filterTanggal.end);
    }

    return hasil;
  }, [riwayat, cariRiwayat, filterArah, filterStatus, filterPelaksana, filterTanggal]);

  const table = useTable({ data: dataRiwayat, defaultItemsPerPage: 25 });

  const konfirmasiVoid = () => {
    if (!voidTarget) return;
    if (!alasanVoid.trim()) {
      setErrorVoid("Alasan pembatalan wajib diisi.");
      return;
    }
    setErrorVoid(null);
    startTransition(async () => {
      const res = await voidPerpindahanBarang(voidTarget.id_dokumen, alasanVoid.trim());
      if (res.error) {
        setErrorVoid(res.error);
        return;
      }
      setVoidTarget(null);
      setAlasanVoid("");
      router.refresh();
    });
  };

  const columns: Column<RiwayatRow>[] = [
    {
      key: "tgl_perpindahan",
      header: "Tanggal",
      sortable: true,
      headerClassName: "w-[110px]",
      render: (r) => formatTanggal(r.tgl_perpindahan),
    },
    {
      key: "nomor_do",
      header: "No. DO",
      sortable: true,
      headerClassName: "w-[150px]",
      render: (r) => <span className="tabular-nums text-[13px]">{r.nomor_do}</span>,
    },
    {
      key: "arah",
      header: "Arah",
      sortable: true,
      headerClassName: "w-[150px]",
      render: (r) => (
        <span className="text-[13px]">
          {r.arah === "GUDANG_KE_DISPLAY" ? "Gudang → Display" : "Display → Gudang"}
        </span>
      ),
    },
    {
      key: "nama_produk",
      header: "Barang",
      sortable: true,
      render: (r) => r.nama_produk,
    },
    {
      key: "qty_input",
      header: "Jumlah",
      align: "right",
      headerClassName: "w-[110px] text-right",
      render: (r) => (
        <span className="tabular-nums">
          {formatAngka(r.qty_input)} {r.satuan_input}
        </span>
      ),
    },
    {
      key: "qty_base",
      header: "Total Pcs",
      align: "right",
      headerClassName: "w-[110px] text-right",
      mobileHide: true,
      render: (r) => <span className="tabular-nums">{formatAngka(r.qty_base)}</span>,
    },
    {
      key: "pelaksana",
      header: "Pegawai",
      sortable: true,
      mobileHide: true,
      render: (r) => r.pelaksana,
    },
    {
      key: "admin",
      header: "Dicatat Admin",
      sortable: true,
      mobileHide: true,
      render: (r) => r.admin,
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      headerClassName: "w-[110px] text-center",
      render: (r) =>
        r.status === "DIVOID" ? (
          <span className="inline-flex items-center rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-widest text-destructive">
            Dibatalkan
          </span>
        ) : (
          <span className="inline-flex items-center rounded-full bg-success/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-widest text-success">
            Aktif
          </span>
        ),
    },
    {
      key: "aksi",
      header: "",
      headerClassName: "w-[70px] pr-6",
      className: "pr-6",
      render: (r) =>
        r.status === "AKTIF" ? (
          <div className="flex justify-end">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Batalkan dokumen"
              className="h-8 w-8 rounded-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              disabled={isPending}
              onClick={() => {
                setErrorVoid(null);
                setAlasanVoid("");
                setVoidTarget(r);
              }}
            >
              <Ban className="h-4 w-4" />
            </Button>
          </div>
        ) : null,
    },
  ];

  const filters: FilterDef[] = [
    {
      type: "select",
      label: "Arah",
      value: filterArah,
      onChange: setFilterArah,
      options: [
        { value: "all", label: "Semua arah" },
        { value: "GUDANG_KE_DISPLAY", label: "Gudang → Display" },
        { value: "DISPLAY_KE_GUDANG", label: "Display → Gudang" },
      ],
    },
    {
      type: "select",
      label: "Status",
      value: filterStatus,
      onChange: setFilterStatus,
      options: [
        { value: "all", label: "Semua status" },
        { value: "AKTIF", label: "Aktif" },
        { value: "DIVOID", label: "Dibatalkan" },
      ],
    },
    {
      type: "select",
      label: "Pegawai",
      value: filterPelaksana,
      onChange: setFilterPelaksana,
      options: [
        { value: "all", label: "Semua pegawai" },
        ...Array.from(new Set(riwayat.map((r) => r.pelaksana))).map((nama) => ({
          value: nama,
          label: nama,
        })),
      ],
    },
    {
      type: "date-range",
      start: filterTanggal.start,
      end: filterTanggal.end,
      onStartChange: (v) => setFilterTanggal((prev) => ({ ...prev, start: v })),
      onEndChange: (v) => setFilterTanggal((prev) => ({ ...prev, end: v })),
    },
  ];

  return (
    <>
      <div className="shrink-0 flex gap-2 border-b border-border">
        <button
          type="button"
          onClick={() => setTab("catat")}
          className={`px-4 py-2.5 text-sm rounded-t-lg transition-colors ${
            tab === "catat"
              ? "text-primary font-medium border-b-2 border-primary -mb-px"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Catat Perpindahan
        </button>
        <button
          type="button"
          onClick={() => setTab("riwayat")}
          className={`px-4 py-2.5 text-sm rounded-t-lg transition-colors ${
            tab === "riwayat"
              ? "text-primary font-medium border-b-2 border-primary -mb-px"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Riwayat
        </button>
      </div>

      {tab === "catat" ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="flex flex-col gap-5">
            {sukses && (
              <div className="flex items-start gap-2 rounded-lg border border-success/20 bg-success/10 p-4 text-sm text-success">
                <Check className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{sukses}</span>
              </div>
            )}
            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="tgl">Tanggal di Surat <span className="text-destructive">*</span></Label>
                <Input
                  id="tgl"
                  type="date"
                  value={tgl}
                  onChange={(e) => setTgl(e.target.value)}
                  className="h-11"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="pegawai">Pegawai yang Membawa <span className="text-destructive">*</span></Label>
                <select
                  id="pegawai"
                  value={idPelaksana}
                  onChange={(e) => setIdPelaksana(e.target.value)}
                  className="h-11 w-full rounded-[6px] border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20"
                >
                  <option value="">— Pilih pegawai —</option>
                  {pegawai.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nama || p.username}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <Label>Arah Perpindahan</Label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setArah("GUDANG_KE_DISPLAY")}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left text-sm transition-colors ${
                    arah === "GUDANG_KE_DISPLAY"
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-border text-muted-foreground hover:border-primary/40"
                  }`}
                >
                  <span className="font-medium">Gudang → Display</span>
                  <ArrowRightLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setArah("DISPLAY_KE_GUDANG")}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left text-sm transition-colors ${
                    arah === "DISPLAY_KE_GUDANG"
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-border text-muted-foreground hover:border-primary/40"
                  }`}
                >
                  <span className="font-medium">Display → Gudang</span>
                  <ArrowRightLeft className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="cari">Tambah Barang</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="cari"
                  value={cari}
                  onChange={(e) => setCari(e.target.value)}
                  placeholder="Ketik nama barang atau SKU..."
                  className="h-11 pl-9"
                  autoComplete="off"
                />
              </div>
              {hasilCari.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-border">
                  {hasilCari.map((p) => {
                    const tidakDilacak = !p.hitung_stok;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={tidakDilacak}
                        onClick={() => tambahItem(p)}
                        className="flex w-full items-center justify-between gap-3 border-b border-border/60 px-4 py-3 text-left text-sm last:border-b-0 hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{p.nama_produk}</span>
                          {tidakDilacak ? (
                            <span className="text-xs text-muted-foreground">
                              Stok tidak dilacak — tidak bisa dipindah
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Gudang {formatAngka(Number(p.stok_gudang ?? 0))} · Display{" "}
                              {formatAngka(Number(p.stok ?? 0))}
                            </span>
                          )}
                        </span>
                        <Plus className="h-4 w-4 shrink-0 text-primary" />
                      </button>
                    );
                  })}
                </div>
              )}
              {cari.trim() !== "" && hasilCari.length === 0 && (
                <p className="text-sm text-muted-foreground">Barang tidak ditemukan.</p>
              )}
            </div>

            {items.length > 0 && (
              <div className="flex flex-col gap-3">
                <Label>Barang yang Dipindah <span className="text-destructive">*</span></Label>
                {items.map((it) => {
                  const tersedia = stokTersedia(it);
                  const qtyBase = (Number(it.qty) || 0) * it.ratio;
                  const lewat = qtyBase > tersedia;
                  return (
                    <div
                      key={it.id_produk}
                      className="rounded-xl border border-border p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{it.nama_produk}</p>
                          <p className="text-xs text-muted-foreground">
                            Tersedia {formatAngka(tersedia)} Pcs
                            {it.ratio > 1
                              ? ` · 1 ${it.satuan} = ${formatAngka(it.ratio)} Pcs`
                              : ""}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Hapus barang"
                          className="h-8 w-8 shrink-0 rounded-full text-muted-foreground hover:text-destructive"
                          onClick={() => hapusItem(it.id_produk)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="icon"
                            aria-label="Kurangi"
                            className="h-10 w-10 rounded-full"
                            onClick={() =>
                              ubahQty(
                                it.id_produk,
                                String(Math.max(0, (Number(it.qty) || 0) - 1))
                              )
                            }
                          >
                            <Minus className="h-4 w-4" />
                          </Button>
                          <Input
                            type="number"
                            min={0}
                            value={it.qty}
                            onChange={(e) => ubahQty(it.id_produk, e.target.value)}
                            className="h-10 w-20 text-center tabular-nums"
                          />
                          <Button
                            variant="outline"
                            size="icon"
                            aria-label="Tambah"
                            className="h-10 w-10 rounded-full"
                            onClick={() =>
                              ubahQty(it.id_produk, String((Number(it.qty) || 0) + 1))
                            }
                          >
                            <Plus className="h-4 w-4" />
                          </Button>
                        </div>

                        {it.pilihanSatuan.length > 1 && (
                          <select
                            value={it.satuan}
                            onChange={(e) => ubahSatuan(it.id_produk, e.target.value)}
                            className="h-10 rounded-[6px] border border-input bg-background px-3 text-sm outline-none focus-visible:border-primary"
                          >
                            {it.pilihanSatuan.map((s) => (
                              <option key={s.label} value={s.label}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        )}

                        <span className="text-sm text-muted-foreground">
                          = {formatAngka(qtyBase)} Pcs
                        </span>
                      </div>

                      {lewat && (
                        <p className="mt-2 text-sm text-destructive">
                          Stok tidak cukup. Tersedia {formatAngka(tersedia)} Pcs.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="ket">Keterangan (opsional)</Label>
              <Input
                id="ket"
                value={keterangan}
                onChange={(e) => setKeterangan(e.target.value)}
                placeholder="Catatan dari surat, misalnya: titipan rak depan"
                className="h-11"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pb-8">
              <Button
                className="h-11 rounded-full px-6"
                onClick={simpan}
                disabled={isPending}
              >
                {isPending && (
                  <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                )}
                Catat Perpindahan
              </Button>
              <Button
                variant="outline"
                className="h-11 rounded-full px-6 bg-background"
                onClick={resetForm}
                disabled={isPending}
              >
                Kosongkan
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          <DataTable
            data={table.paginatedData}
            total={table.total}
            columns={columns}
            rowKey={(r) => r.id_baris}
            search={cariRiwayat}
            onSearchChange={setCariRiwayat}
            searchPlaceholder="Cari barang atau No. DO..."
            sortConfig={table.sortConfig}
            onSort={table.handleSort}
            currentPage={table.currentPage}
            onPageChange={table.setCurrentPage}
            itemsPerPage={table.itemsPerPage}
            onItemsPerPageChange={table.setItemsPerPage}
            filters={filters}
            actions={[
              {
                label: "Reset",
                variant: "outline",
                onClick: () => {
                  setCariRiwayat("");
                  setFilterArah("all");
                  setFilterStatus("all");
                  setFilterPelaksana("all");
                  setFilterTanggal({ start: "", end: "" });
                },
              },
            ]}
            emptyState={{
              icon: ArrowRightLeft,
              title: "Belum ada riwayat perpindahan",
              description: "Catat perpindahan pertama di tab Catat Perpindahan.",
            }}
          />
        </div>
      )}

      <Dialog
        open={voidTarget !== null}
        onOpenChange={(open) => {
          if (!open) setVoidTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Ban className="h-5 w-5 text-destructive" />
              Batalkan Perpindahan
            </DialogTitle>
            <DialogDescription>
              Stok akan dikembalikan ke posisi semula. Tindakan ini tercatat di riwayat.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {voidTarget && (
              <div className="space-y-1.5 rounded-xl border border-border/50 bg-muted/30 p-4 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Dokumen</span>
                  <span className="font-medium tabular-nums">{voidTarget.nomor_do}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Barang</span>
                  <span className="text-right">{voidTarget.nama_produk}</span>
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="alasan-void">
                Alasan Pembatalan <span className="text-destructive">*</span>
              </Label>
              <textarea
                id="alasan-void"
                rows={3}
                value={alasanVoid}
                onChange={(e) => setAlasanVoid(e.target.value)}
                placeholder="Contoh: salah jumlah"
                disabled={isPending}
                className="flex w-full rounded-[6px] border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20"
              />
            </div>
            {errorVoid && (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorVoid}</span>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              className="rounded-full bg-background px-6"
              onClick={() => setVoidTarget(null)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button
              variant="destructive"
              className="rounded-full px-6"
              onClick={konfirmasiVoid}
              disabled={isPending}
            >
              {isPending && (
                <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              )}
              Ya, Batalkan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
