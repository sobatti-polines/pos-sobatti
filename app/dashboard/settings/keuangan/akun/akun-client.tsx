"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  Save,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  KELOMPOK_AKUN_LABEL,
  URUTAN_KELOMPOK,
  type KelompokAkun,
  type SaldoNormal,
} from "@/lib/akun";
import {
  deleteAkun,
  loadAkunList,
  saveAkun,
  type AkunMasterData,
  type AkunMasterRow,
} from "./actions";

const KELOMPOK_OPTIONS = URUTAN_KELOMPOK.map((k) => ({
  value: k,
  label: KELOMPOK_AKUN_LABEL[k],
}));

export default function AkunClient({
  initialData,
}: {
  initialData: AkunMasterData;
}) {
  const [items, setItems] = useState<AkunMasterRow[]>(initialData.items);
  const [migrasiBelumAda, setMigrasiBelumAda] = useState(
    initialData.migrasi_belum_ada
  );
  const [cari, setCari] = useState("");
  const [filterKelompok, setFilterKelompok] = useState("");
  const [success, setSuccess] = useState("");
  const [error, setError] = useState("");

  // Dialog tambah / ubah
  const [formOpen, setFormOpen] = useState(false);
  const [kodeLama, setKodeLama] = useState<string | null>(null);
  const [kode, setKode] = useState("");
  const [nama, setNama] = useState("");
  const [kelompok, setKelompok] = useState<KelompokAkun>("ASET_LANCAR");
  const [saldoNormal, setSaldoNormal] = useState<SaldoNormal>("DEBIT");
  const [keterangan, setKeterangan] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  // Dialog hapus
  const [hapusTarget, setHapusTarget] = useState<AkunMasterRow | null>(null);
  const [menghapus, setMenghapus] = useState(false);

  const refresh = async () => {
    const res = await loadAkunList();
    if ("data" in res && res.data) {
      setItems(res.data.items);
      setMigrasiBelumAda(res.data.migrasi_belum_ada);
    } else {
      setError(("error" in res && res.error) || "Gagal memuat ulang daftar akun.");
    }
  };

  const tampilkanSukses = (pesan: string) => {
    setSuccess(pesan);
    setError("");
    setTimeout(() => setSuccess(""), 4000);
  };

  const bukaTambah = () => {
    setKodeLama(null);
    setKode("");
    setNama("");
    setKelompok("ASET_LANCAR");
    setSaldoNormal("DEBIT");
    setKeterangan("");
    setFormError("");
    setFormOpen(true);
  };

  const bukaUbah = (row: AkunMasterRow) => {
    setKodeLama(row.kode);
    setKode(row.kode);
    setNama(row.nama);
    setKelompok(row.kelompok);
    setSaldoNormal(row.saldo_normal);
    setKeterangan(row.keterangan || "");
    setFormError("");
    setFormOpen(true);
  };

  const handleSimpan = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setSaving(true);
    const res = await saveAkun({
      kode_lama: kodeLama,
      kode,
      nama,
      kelompok,
      saldo_normal: saldoNormal,
      keterangan,
    });
    if (res.error) {
      setFormError(res.error);
    } else {
      setFormOpen(false);
      tampilkanSukses(
        kodeLama ? "Perubahan akun berhasil disimpan." : "Akun baru berhasil ditambahkan."
      );
      await refresh();
    }
    setSaving(false);
  };

  const handleHapus = async () => {
    if (!hapusTarget) return;
    setMenghapus(true);
    const res = await deleteAkun(hapusTarget.kode);
    if (res.error) {
      setError(res.error);
      setHapusTarget(null);
    } else {
      tampilkanSukses(`Akun ${hapusTarget.kode} - ${hapusTarget.nama} berhasil dihapus.`);
      setHapusTarget(null);
      await refresh();
    }
    setMenghapus(false);
  };

  const disaring = useMemo(() => {
    const q = cari.trim().toLowerCase();
    return items.filter((a) => {
      if (filterKelompok && a.kelompok !== filterKelompok) return false;
      if (!q) return true;
      return (
        a.kode.toLowerCase().includes(q) ||
        a.nama.toLowerCase().includes(q) ||
        (a.keterangan || "").toLowerCase().includes(q)
      );
    });
  }, [items, cari, filterKelompok]);

  const perKelompok = useMemo(
    () =>
      URUTAN_KELOMPOK.map((kel) => ({
        kelompok: kel,
        daftar: disaring.filter((a) => a.kelompok === kel),
      })).filter((g) => g.daftar.length > 0),
    [disaring]
  );

  return (
    <div className="flex flex-col gap-4">
      {migrasiBelumAda && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-medium">
              Tabel akun belum tersedia di database.
            </p>
            <p className="mt-1">
              Terapkan migration{" "}
              <span className="font-mono">20261225090000_akun_coa.sql</span> ke
              database terlebih dahulu. Daftar di bawah hanya tampilan sementara
              dan belum bisa diubah.
            </p>
          </div>
        </div>
      )}

      {success && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          {success}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* Pencarian, filter, tombol tambah */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={cari}
              onChange={(e) => setCari(e.target.value)}
              placeholder="Cari kode atau nama akun..."
              aria-label="Cari akun"
              className="h-12 rounded-[6px] pl-10 text-base md:text-base"
            />
          </div>
          <Select
            value={filterKelompok}
            onChange={(e) => setFilterKelompok(e.target.value)}
            aria-label="Saring kelompok akun"
            className="h-12 rounded-[6px] text-base md:w-64 md:text-base"
          >
            <option value="">Semua kelompok</option>
            {KELOMPOK_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <Button
          onClick={bukaTambah}
          disabled={migrasiBelumAda}
          size="lg"
          className="h-12 gap-2 px-6 text-base"
        >
          <Plus className="h-5 w-5" />
          Tambah Akun Baru
        </Button>
      </div>

      <p className="text-sm text-muted-foreground">
        {cari || filterKelompok
          ? `Menampilkan ${disaring.length} dari ${items.length} akun.`
          : `Total ${items.length} akun.`}
      </p>

      {perKelompok.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-10 text-center text-base text-muted-foreground">
          Tidak ada akun yang cocok dengan pencarian.
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {perKelompok.map((g) => (
            <section key={g.kelompok}>
              <h2 className="mb-2 text-lg font-medium">
                {KELOMPOK_AKUN_LABEL[g.kelompok]}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  ({g.daftar.length} akun)
                </span>
              </h2>
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                {g.daftar.map((a, idx) => {
                  return (
                    <div
                      key={a.kode}
                      className={cn(
                        "flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between",
                        idx > 0 && "border-t border-dashed border-border/70"
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-base text-muted-foreground">
                            {a.kode}
                          </span>
                          <span className="text-base font-medium">{a.nama}</span>
                          <Badge variant="outline">
                            {a.saldo_normal === "DEBIT" ? "Debit" : "Kredit"}
                          </Badge>
                        </div>
                        {a.keterangan && (
                          <p className="mt-1 text-sm text-muted-foreground">
                            {a.keterangan}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button
                          variant="outline"
                          size="lg"
                          className="h-11 gap-2 text-base"
                          onClick={() => bukaUbah(a)}
                          disabled={migrasiBelumAda}
                        >
                          <Pencil className="h-4 w-4" />
                          Ubah
                        </Button>
                        <Button
                          variant="outline"
                          size="lg"
                          className="h-11 gap-2 text-base text-destructive hover:text-destructive"
                          onClick={() => setHapusTarget(a)}
                          disabled={migrasiBelumAda}
                        >
                          <Trash2 className="h-4 w-4" />
                          Hapus
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Dialog tambah / ubah */}
      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          if (!saving) setFormOpen(open);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto p-5 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl">
              {kodeLama ? "Ubah Akun" : "Tambah Akun Baru"}
            </DialogTitle>
            <DialogDescription className="text-base">
              {kodeLama
                ? "Periksa nama dan keterangan akun, lalu simpan."
                : "Isi data akun baru, lalu klik Simpan."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSimpan} className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor="akun-kode" className="text-base font-medium">
                Kode Akun
              </Label>
              <Input
                id="akun-kode"
                value={kode}
                onChange={(e) => setKode(e.target.value.toUpperCase())}
                placeholder="Contoh: 1106"
                disabled={kodeLama != null}
                maxLength={10}
                className="h-12 rounded-[6px] text-base md:text-base"
              />
              <p className="text-sm text-muted-foreground">
                {kodeLama
                  ? "Kode akun tidak bisa diubah."
                  : "3-10 karakter, hanya angka dan huruf. Kode tidak boleh sama dengan akun lain."}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="akun-nama" className="text-base font-medium">
                Nama Akun
              </Label>
              <Input
                id="akun-nama"
                value={nama}
                onChange={(e) => setNama(e.target.value)}
                placeholder="Contoh: Perlengkapan Toko"
                maxLength={120}
                className="h-12 rounded-[6px] text-base md:text-base"
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="akun-kelompok" className="text-base font-medium">
                Kelompok Akun
              </Label>
              <Select
                id="akun-kelompok"
                value={kelompok}
                onChange={(e) => setKelompok(e.target.value as KelompokAkun)}
                className="h-12 rounded-[6px] text-base md:text-base"
              >
                {KELOMPOK_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-base font-medium">Saldo Normal</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSaldoNormal("DEBIT")}
                  className={cn(
                    "rounded-xl border p-3 text-left transition-colors",
                    saldoNormal === "DEBIT"
                      ? "border-primary bg-primary/10 ring-2 ring-primary/30"
                      : "border-border hover:bg-muted/50"
                  )}
                >
                  <span className="block text-base font-medium">Debit</span>
                  <span className="block text-sm text-muted-foreground">
                    Aset, beban, pengurang pendapatan
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSaldoNormal("KREDIT")}
                  className={cn(
                    "rounded-xl border p-3 text-left transition-colors",
                    saldoNormal === "KREDIT"
                      ? "border-primary bg-primary/10 ring-2 ring-primary/30"
                      : "border-border hover:bg-muted/50"
                  )}
                >
                  <span className="block text-base font-medium">Kredit</span>
                  <span className="block text-sm text-muted-foreground">
                    Kewajiban, modal, pendapatan
                  </span>
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="akun-keterangan" className="text-base font-medium">
                Keterangan{" "}
                <span className="font-normal text-muted-foreground">
                  (boleh dikosongkan)
                </span>
              </Label>
              <Input
                id="akun-keterangan"
                value={keterangan}
                onChange={(e) => setKeterangan(e.target.value)}
                placeholder="Contoh: Stok alat tulis kantor"
                className="h-12 rounded-[6px] text-base md:text-base"
              />
            </div>

            {formError && (
              <p
                role="alert"
                className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                {formError}
              </p>
            )}

            <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="h-12 text-base"
                onClick={() => setFormOpen(false)}
                disabled={saving}
              >
                <X className="h-4 w-4" />
                Batal
              </Button>
              <Button
                type="submit"
                size="lg"
                className="h-12 gap-2 px-6 text-base"
                disabled={saving}
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Simpan
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog konfirmasi hapus */}
      <Dialog
        open={hapusTarget != null}
        onOpenChange={(open) => {
          if (!open && !menghapus) setHapusTarget(null);
        }}
      >
        <DialogContent className="p-5 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">Hapus akun ini?</DialogTitle>
                            <DialogDescription className="text-base">
              {hapusTarget && (
                <>
                  Akun{" "}
                  <span className="font-medium text-foreground">
                    {hapusTarget.kode} - {hapusTarget.nama}
                  </span>{" "}
                  akan dihapus. Transaksi lama tidak ikut terhapus. Tindakan ini
                  tidak bisa dibatalkan.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="h-12 text-base"
              onClick={() => setHapusTarget(null)}
              disabled={menghapus}
            >
              Batal
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="lg"
              className="h-12 gap-2 text-base"
              onClick={handleHapus}
              disabled={menghapus}
            >
              {menghapus ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              Ya, Hapus
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
