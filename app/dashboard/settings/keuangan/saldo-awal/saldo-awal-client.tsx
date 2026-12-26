"use client";

import { useState } from "react";
import {
  AlertCircle,
  Check,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RupiahInput } from "@/components/rp-input";
import { Select } from "@/components/ui/select";
import { getTodayWIB } from "@/lib/utils";
import {
  deleteAsetTetap,
  deleteKewajiban,
  deleteSaldoAwalAkun,
  loadSaldoAwalData,
  saveAsetTetap,
  saveKewajiban,
  saveSaldoAwalAkun,
  type AsetTetapRow,
  type KewajibanRow,
  type SaldoAwalData,
  type SaldoAwalRow,
} from "./actions";

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

const AKUN_OPTIONS = [
  { value: "PIUTANG_LAIN", label: "Piutang Lain-Lain" },
  { value: "PAJAK_DIBAYAR_DIMUKA", label: "Pajak Dibayar Dimuka" },
  { value: "BIAYA_DIBAYAR_DIMUKA", label: "Biaya Dibayar Dimuka" },
];

const KATEGORI_OPTIONS = [
  { value: "TANAH", label: "Tanah" },
  { value: "BANGUNAN", label: "Bangunan" },
  { value: "PERLENGKAPAN", label: "Perlengkapan Kantor" },
  { value: "KENDARAAN", label: "Kendaraan" },
];

const JENIS_OPTIONS = [
  { value: "BANK", label: "Hutang Bank" },
  { value: "USAHA", label: "Hutang Usaha" },
  { value: "PAJAK", label: "Hutang Pajak" },
  { value: "LAINNYA", label: "Hutang Lain-Lain" },
];

const KELOMPOK_OPTIONS = [
  { value: "LANCAR", label: "Lancar" },
  { value: "JANGKA_PANJANG", label: "Jangka Panjang" },
];

function labelDari(options: { value: string; label: string }[], value: string) {
  return options.find((o) => o.value === value)?.label || value;
}

export default function SaldoAwalClient({
  initialData,
}: {
  initialData: SaldoAwalData;
}) {
  const [saldoRows, setSaldoRows] = useState<SaldoAwalRow[]>(
    initialData.saldo_awal
  );
  const [asetRows, setAsetRows] = useState<AsetTetapRow[]>(
    initialData.aset_tetap
  );
  const [kewajibanRows, setKewajibanRows] = useState<KewajibanRow[]>(
    initialData.kewajiban
  );
  const [migrasiBelumAda, setMigrasiBelumAda] = useState(
    initialData.migrasi_belum_ada
  );
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const [sKode, setSKode] = useState("PIUTANG_LAIN");
  const [sTanggal, setSTanggal] = useState(getTodayWIB());
  const [sSaldo, setSSaldo] = useState("0");
  const [sCatatan, setSCatatan] = useState("");

  const [aId, setAId] = useState<string | null>(null);
  const [aNama, setANama] = useState("");
  const [aKategori, setAKategori] = useState("TANAH");
  const [aTanggal, setATanggal] = useState("");
  const [aNilai, setANilai] = useState("0");
  const [aUmur, setAUmur] = useState("");
  const [aResidu, setAResidu] = useState("0");
  const [aAkumulasi, setAAkumulasi] = useState("0");
  const [aCatatan, setACatatan] = useState("");

  const [kId, setKId] = useState<string | null>(null);
  const [kNama, setKNama] = useState("");
  const [kJenis, setKJenis] = useState("BANK");
  const [kKelompok, setKKelompok] = useState("LANCAR");
  const [kTanggal, setKTanggal] = useState("");
  const [kSaldo, setKSaldo] = useState("0");
  const [kJatuhTempo, setKJatuhTempo] = useState("");
  const [kCatatan, setKCatatan] = useState("");

  const refreshData = async () => {
    const res = await loadSaldoAwalData();
    if ("data" in res && res.data) {
      setSaldoRows(res.data.saldo_awal);
      setAsetRows(res.data.aset_tetap);
      setKewajibanRows(res.data.kewajiban);
      setMigrasiBelumAda(res.data.migrasi_belum_ada);
    } else {
      setError(("error" in res && res.error) || "Gagal memuat ulang data.");
    }
  };

  const selesai = async (pesan: string) => {
    setSuccess(pesan);
    await refreshData();
    setTimeout(() => setSuccess(""), 3000);
  };

  const handleSaveSaldo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("saldo");
    setError("");
    setSuccess("");
    const res = await saveSaldoAwalAkun({
      kode_akun: sKode,
      tanggal: sTanggal,
      saldo: Number(sSaldo),
      catatan: sCatatan,
    });
    if (res.error) setError(res.error);
    else {
      setSCatatan("");
      await selesai("Saldo awal berhasil disimpan.");
    }
    setBusy(null);
  };

  const handleEditSaldo = (row: SaldoAwalRow) => {
    setSKode(row.kode_akun);
    setSTanggal(row.tanggal);
    setSSaldo(String(row.saldo));
    setSCatatan(row.catatan || "");
  };

  const handleDeleteSaldo = async (row: SaldoAwalRow) => {
    if (!window.confirm(`Hapus saldo awal "${row.nama_akun || row.kode_akun}"?`)) return;
    setBusy("saldo");
    setError("");
    const res = await deleteSaldoAwalAkun(row.id);
    if (res.error) setError(res.error);
    else await selesai("Saldo awal berhasil dihapus.");
    setBusy(null);
  };

  const resetAset = () => {
    setAId(null);
    setANama("");
    setAKategori("TANAH");
    setATanggal("");
    setANilai("0");
    setAUmur("");
    setAResidu("0");
    setAAkumulasi("0");
    setACatatan("");
  };

  const handleSaveAset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("aset");
    setError("");
    setSuccess("");
    const res = await saveAsetTetap({
      id: aId,
      nama_aset: aNama,
      kategori: aKategori,
      tanggal_perolehan: aTanggal || null,
      nilai_perolehan: Number(aNilai),
      umur_ekonomis_tahun: aUmur ? Number(aUmur) : null,
      nilai_residu: Number(aResidu),
      akumulasi_penyusutan: Number(aAkumulasi),
      catatan: aCatatan,
    });
    if (res.error) setError(res.error);
    else {
      resetAset();
      await selesai("Aset tetap berhasil disimpan.");
    }
    setBusy(null);
  };

  const handleEditAset = (row: AsetTetapRow) => {
    setAId(row.id);
    setANama(row.nama_aset);
    setAKategori(row.kategori);
    setATanggal(row.tanggal_perolehan || "");
    setANilai(String(row.nilai_perolehan));
    setAUmur(row.umur_ekonomis_tahun == null ? "" : String(row.umur_ekonomis_tahun));
    setAResidu(String(row.nilai_residu));
    setAAkumulasi(String(row.akumulasi_penyusutan));
    setACatatan(row.catatan || "");
  };

  const handleDeleteAset = async (row: AsetTetapRow) => {
    if (!window.confirm(`Hapus aset tetap "${row.nama_aset}"?`)) return;
    setBusy("aset");
    setError("");
    const res = await deleteAsetTetap(row.id);
    if (res.error) setError(res.error);
    else await selesai("Aset tetap berhasil dihapus.");
    setBusy(null);
  };

  const resetKewajiban = () => {
    setKId(null);
    setKNama("");
    setKJenis("BANK");
    setKKelompok("LANCAR");
    setKTanggal("");
    setKSaldo("0");
    setKJatuhTempo("");
    setKCatatan("");
  };

  const handleSaveKewajiban = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("kewajiban");
    setError("");
    setSuccess("");
    const res = await saveKewajiban({
      id: kId,
      nama: kNama,
      jenis: kJenis,
      kelompok: kKelompok,
      tanggal: kTanggal || null,
      saldo: Number(kSaldo),
      jatuh_tempo: kJatuhTempo || null,
      catatan: kCatatan,
    });
    if (res.error) setError(res.error);
    else {
      resetKewajiban();
      await selesai("Kewajiban berhasil disimpan.");
    }
    setBusy(null);
  };

  const handleEditKewajiban = (row: KewajibanRow) => {
    setKId(row.id);
    setKNama(row.nama);
    setKJenis(row.jenis);
    setKKelompok(row.kelompok);
    setKTanggal(row.tanggal || "");
    setKSaldo(String(row.saldo));
    setKJatuhTempo(row.jatuh_tempo || "");
    setKCatatan(row.catatan || "");
  };

  const handleDeleteKewajiban = async (row: KewajibanRow) => {
    if (!window.confirm(`Hapus kewajiban "${row.nama}"?`)) return;
    setBusy("kewajiban");
    setError("");
    const res = await deleteKewajiban(row.id);
    if (res.error) setError(res.error);
    else await selesai("Kewajiban berhasil dihapus.");
    setBusy(null);
  };

  return (
    <div className="space-y-4">
      {migrasiBelumAda && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            Tabel Saldo Awal belum tersedia. Jalankan migration{" "}
            <code className="font-mono">20261224090100_neraca_saldo_awal.sql</code>{" "}
            terlebih dahulu.
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}
      {success && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">
          <Check className="w-4 h-4 shrink-0" />
          {success}
        </div>
      )}

      {/* Saldo Awal Akun */}
      <section className="bg-background border border-border rounded-xl shadow-[0_1px_3px_rgba(0,55,112,0.08)] p-5">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-foreground">Saldo Awal Akun</h2>
          <p className="text-xs text-muted-foreground mt-1">
            Untuk akun yang tidak lahir dari transaksi. Tanah, Bangunan, Perlengkapan,
            dan Kendaraan diisi di bagian Aset Tetap. Hutang diisi di bagian Kewajiban.
          </p>
        </div>

        <form onSubmit={handleSaveSaldo} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <div className="space-y-1.5 md:col-span-1">
            <Label htmlFor="sKode">Akun</Label>
            <Select id="sKode" value={sKode} onChange={(e) => setSKode(e.target.value)}>
              {AKUN_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sTanggal">Tanggal</Label>
            <Input id="sTanggal" type="date" value={sTanggal} onChange={(e) => setSTanggal(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sSaldo">Saldo</Label>
            <RupiahInput id="sSaldo" value={sSaldo} onValueChange={setSSaldo} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sCatatan">Catatan</Label>
            <Input id="sCatatan" value={sCatatan} onChange={(e) => setSCatatan(e.target.value)} placeholder="Opsional" />
          </div>
          <Button type="submit" disabled={busy === "saldo"} className="h-10">
            {busy === "saldo" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Simpan
          </Button>
        </form>

        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Akun</th>
                <th className="px-3 py-2 font-medium">Tanggal</th>
                <th className="px-3 py-2 text-right font-medium">Saldo</th>
                <th className="px-3 py-2 font-medium">Catatan</th>
                <th className="px-3 py-2 text-right font-medium">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {saldoRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">
                    Belum ada saldo awal akun.
                  </td>
                </tr>
              ) : (
                saldoRows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2">{row.nama_akun || row.kode_akun}</td>
                    <td className="px-3 py-2 text-muted-foreground">{row.tanggal}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatIDR(row.saldo)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{row.catatan || "-"}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <Button type="button" variant="ghost" size="sm" onClick={() => handleEditSaldo(row)}>
                          <Pencil className="w-3.5 h-3.5" /> Ubah
                        </Button>
                        <Button type="button" variant="destructive" size="sm" onClick={() => handleDeleteSaldo(row)} disabled={busy === "saldo"}>
                          <Trash2 className="w-3.5 h-3.5" /> Hapus
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Aset Tetap */}
      <section className="bg-background border border-border rounded-xl shadow-[0_1px_3px_rgba(0,55,112,0.08)] p-5">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-foreground">Aset Tetap</h2>
          <p className="text-xs text-muted-foreground mt-1">
            Penyusutan masih memakai angka manual. Isi akumulasi penyusutan bila sudah ada.
          </p>
        </div>

        <form onSubmit={handleSaveAset} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="aNama">Nama Aset</Label>
              <Input id="aNama" value={aNama} onChange={(e) => setANama(e.target.value)} placeholder="Contoh: Bangunan toko" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="aKategori">Kategori</Label>
              <Select id="aKategori" value={aKategori} onChange={(e) => setAKategori(e.target.value)}>
                {KATEGORI_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="aTanggal">Tanggal Perolehan</Label>
              <Input id="aTanggal" type="date" value={aTanggal} onChange={(e) => setATanggal(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="aNilai">Nilai Perolehan</Label>
              <RupiahInput id="aNilai" value={aNilai} onValueChange={setANilai} required />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="aUmur">Umur Ekonomis (tahun)</Label>
              <Input id="aUmur" type="number" min={0} step={1} value={aUmur} onChange={(e) => setAUmur(e.target.value)} placeholder="Opsional" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="aResidu">Nilai Residu</Label>
              <RupiahInput id="aResidu" value={aResidu} onValueChange={setAResidu} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="aAkumulasi">Akumulasi Penyusutan</Label>
              <RupiahInput id="aAkumulasi" value={aAkumulasi} onValueChange={setAAkumulasi} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="aCatatan">Catatan</Label>
              <Input id="aCatatan" value={aCatatan} onChange={(e) => setACatatan(e.target.value)} placeholder="Opsional" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy === "aset"}>
              {busy === "aset" ? <Loader2 className="w-4 h-4 animate-spin" /> : aId ? <Save className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {aId ? "Simpan Perubahan" : "Tambah Aset Tetap"}
            </Button>
            {aId && (
              <Button type="button" variant="outline" onClick={resetAset}>
                <X className="w-4 h-4" /> Batal Ubah
              </Button>
            )}
          </div>
        </form>

        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Nama</th>
                <th className="px-3 py-2 font-medium">Kategori</th>
                <th className="px-3 py-2 font-medium">Perolehan</th>
                <th className="px-3 py-2 text-right font-medium">Nilai Perolehan</th>
                <th className="px-3 py-2 text-right font-medium">Akumulasi Penyusutan</th>
                <th className="px-3 py-2 text-right font-medium">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {asetRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                    Belum ada aset tetap.
                  </td>
                </tr>
              ) : (
                asetRows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2">{row.nama_aset}</td>
                    <td className="px-3 py-2 text-muted-foreground">{labelDari(KATEGORI_OPTIONS, row.kategori)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{row.tanggal_perolehan || "-"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatIDR(row.nilai_perolehan)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatIDR(row.akumulasi_penyusutan)}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <Button type="button" variant="ghost" size="sm" onClick={() => handleEditAset(row)}>
                          <Pencil className="w-3.5 h-3.5" /> Ubah
                        </Button>
                        <Button type="button" variant="destructive" size="sm" onClick={() => handleDeleteAset(row)} disabled={busy === "aset"}>
                          <Trash2 className="w-3.5 h-3.5" /> Hapus
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Kewajiban */}
      <section className="bg-background border border-border rounded-xl shadow-[0_1px_3px_rgba(0,55,112,0.08)] p-5">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-foreground">Kewajiban</h2>
          <p className="text-xs text-muted-foreground mt-1">
            Saldo hutang per tanggal laporan. Hutang Pajak penjualan dihitung otomatis dari transaksi.
          </p>
        </div>

        <form onSubmit={handleSaveKewajiban} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="kNama">Nama Kewajiban</Label>
              <Input id="kNama" value={kNama} onChange={(e) => setKNama(e.target.value)} placeholder="Contoh: Kredit bank" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kJenis">Jenis</Label>
              <Select id="kJenis" value={kJenis} onChange={(e) => setKJenis(e.target.value)}>
                {JENIS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kKelompok">Kelompok</Label>
              <Select id="kKelompok" value={kKelompok} onChange={(e) => setKKelompok(e.target.value)}>
                {KELOMPOK_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kSaldo">Saldo</Label>
              <RupiahInput id="kSaldo" value={kSaldo} onValueChange={setKSaldo} required />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="kTanggal">Tanggal Saldo</Label>
              <Input id="kTanggal" type="date" value={kTanggal} onChange={(e) => setKTanggal(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kJatuhTempo">Jatuh Tempo</Label>
              <Input id="kJatuhTempo" type="date" value={kJatuhTempo} onChange={(e) => setKJatuhTempo(e.target.value)} />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="kCatatan">Catatan</Label>
              <Input id="kCatatan" value={kCatatan} onChange={(e) => setKCatatan(e.target.value)} placeholder="Opsional" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy === "kewajiban"}>
              {busy === "kewajiban" ? <Loader2 className="w-4 h-4 animate-spin" /> : kId ? <Save className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {kId ? "Simpan Perubahan" : "Tambah Kewajiban"}
            </Button>
            {kId && (
              <Button type="button" variant="outline" onClick={resetKewajiban}>
                <X className="w-4 h-4" /> Batal Ubah
              </Button>
            )}
          </div>
        </form>

        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Nama</th>
                <th className="px-3 py-2 font-medium">Jenis</th>
                <th className="px-3 py-2 font-medium">Kelompok</th>
                <th className="px-3 py-2 font-medium">Tanggal</th>
                <th className="px-3 py-2 font-medium">Jatuh Tempo</th>
                <th className="px-3 py-2 text-right font-medium">Saldo</th>
                <th className="px-3 py-2 text-right font-medium">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {kewajibanRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                    Belum ada data kewajiban.
                  </td>
                </tr>
              ) : (
                kewajibanRows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2">{row.nama}</td>
                    <td className="px-3 py-2 text-muted-foreground">{labelDari(JENIS_OPTIONS, row.jenis)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{labelDari(KELOMPOK_OPTIONS, row.kelompok)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{row.tanggal || "-"}</td>
                    <td className="px-3 py-2 text-muted-foreground">{row.jatuh_tempo || "-"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatIDR(row.saldo)}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <Button type="button" variant="ghost" size="sm" onClick={() => handleEditKewajiban(row)}>
                          <Pencil className="w-3.5 h-3.5" /> Ubah
                        </Button>
                        <Button type="button" variant="destructive" size="sm" onClick={() => handleDeleteKewajiban(row)} disabled={busy === "kewajiban"}>
                          <Trash2 className="w-3.5 h-3.5" /> Hapus
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
