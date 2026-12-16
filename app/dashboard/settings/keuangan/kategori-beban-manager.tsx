"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil, Power, Loader2, AlertCircle, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  createKategoriBeban,
  updateKategoriBeban,
  type KategoriBebanItem,
} from "./actions";

interface FormState {
  id: number | null;
  nama: string;
  kelompok: string;
}

const emptyForm: FormState = { id: null, nama: "", kelompok: "" };

export default function KategoriBebanManager({
  initialData,
}: {
  initialData: KategoriBebanItem[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [list, setList] = useState<KategoriBebanItem[]>(initialData);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const resetMessages = () => {
    setError(null);
    setSuccess(null);
  };

  const handleEdit = (item: KategoriBebanItem) => {
    resetMessages();
    setForm({
      id: item.id,
      nama: item.nama,
      kelompok: item.kelompok ?? "",
    });
  };

  const handleCancelEdit = () => {
    resetMessages();
    setForm(emptyForm);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const nama = form.nama.trim();
    const kelompok = form.kelompok.trim();
    if (!nama) {
      setError("Nama kategori wajib diisi.");
      return;
    }

    startTransition(async () => {
      if (form.id == null) {
        const res = await createKategoriBeban({ nama, kelompok });
        if (res.error) {
          setError(res.error);
          return;
        }
        const created: KategoriBebanItem = {
          id: Number(res.id),
          nama,
          kelompok: kelompok || nama,
          aktif: true,
        };
        setList((prev) =>
          [...prev, created].sort((a, b) => {
            const byKelompok = (a.kelompok || "").localeCompare(
              b.kelompok || "",
              "id"
            );
            if (byKelompok !== 0) return byKelompok;
            return a.nama.localeCompare(b.nama, "id");
          })
        );
        setForm(emptyForm);
        setSuccess("Kategori beban berhasil ditambahkan.");
      } else {
        const current = list.find((item) => item.id === form.id);
        const res = await updateKategoriBeban({
          id: form.id,
          nama,
          kelompok,
          aktif: current?.aktif ?? true,
        });
        if (res.error) {
          setError(res.error);
          return;
        }
        setList((prev) =>
          prev
            .map((item) =>
              item.id === form.id
                ? {
                    ...item,
                    nama,
                    kelompok: kelompok || nama,
                  }
                : item
            )
            .sort((a, b) => {
              const byKelompok = (a.kelompok || "").localeCompare(
                b.kelompok || "",
                "id"
              );
              if (byKelompok !== 0) return byKelompok;
              return a.nama.localeCompare(b.nama, "id");
            })
        );
        setForm(emptyForm);
        setSuccess("Kategori beban berhasil diperbarui.");
      }
      router.refresh();
    });
  };

  const handleToggleAktif = (item: KategoriBebanItem) => {
    resetMessages();
    if (form.id === item.id) setForm(emptyForm);
    const nextAktif = !item.aktif;
    startTransition(async () => {
      const res = await updateKategoriBeban({
        id: item.id,
        nama: item.nama,
        kelompok: item.kelompok ?? undefined,
        aktif: nextAktif,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      setList((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, aktif: nextAktif } : row
        )
      );
      setSuccess(
        nextAktif
          ? `Kategori "${item.nama}" diaktifkan kembali.`
          : `Kategori "${item.nama}" dinonaktifkan.`
      );
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-foreground">Kategori Beban</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Kelola kategori untuk pengeluaran operasional. Kategori yang
          dinonaktifkan tidak tampil sebagai pilihan baru, tetapi data lama tetap
          tersimpan.
        </p>
      </div>

      {error && (
        <div className="flex items-center gap-2 p-3 bg-destructive/10 text-destructive text-sm rounded-md">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}
      {success && (
        <div className="flex items-center gap-2 p-3 bg-emerald-50 text-emerald-700 text-sm rounded-md">
          <Check className="w-4 h-4 shrink-0" />
          {success}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="space-y-3 p-4 rounded-lg border border-border bg-muted/30"
      >
        <p className="text-sm font-medium">
          {form.id == null ? "Tambah Kategori" : "Ubah Kategori"}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="kategori-nama">
              Nama Kategori <span className="text-destructive">*</span>
            </Label>
            <Input
              id="kategori-nama"
              value={form.nama}
              onChange={(e) =>
                setForm((f) => ({ ...f, nama: e.target.value }))
              }
              placeholder="Contoh: Gaji & Tunjangan"
              disabled={isPending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="kategori-kelompok">Kelompok</Label>
            <Input
              id="kategori-kelompok"
              value={form.kelompok}
              onChange={(e) =>
                setForm((f) => ({ ...f, kelompok: e.target.value }))
              }
              placeholder="Opsional, default sama dengan nama"
              disabled={isPending}
            />
          </div>
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={isPending} className="h-10">
            {isPending ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Plus className="w-4 h-4 mr-2" />
            )}
            {form.id == null ? "Tambah Kategori" : "Simpan Perubahan"}
          </Button>
          {form.id != null && (
            <Button
              type="button"
              variant="outline"
              onClick={handleCancelEdit}
              disabled={isPending}
              className="h-10"
            >
              Batal
            </Button>
          )}
        </div>
      </form>

      <div className="rounded-lg border border-border divide-y divide-border">
        {list.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            Belum ada kategori beban.
          </p>
        ) : (
          list.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {item.nama}
                </p>
                <p className="text-xs text-muted-foreground">
                  Kelompok: {item.kelompok || "-"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge
                  variant="secondary"
                  className={
                    item.aktif
                      ? "bg-success/10 text-success border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest"
                      : "bg-muted text-muted-foreground border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest"
                  }
                >
                  {item.aktif ? "Aktif" : "Nonaktif"}
                </Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Ubah ${item.nama}`}
                  title="Ubah"
                  onClick={() => handleEdit(item)}
                  disabled={isPending}
                  className="h-9 w-9 rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10"
                >
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={
                    item.aktif
                      ? `Nonaktifkan ${item.nama}`
                      : `Aktifkan ${item.nama}`
                  }
                  title={item.aktif ? "Nonaktifkan" : "Aktifkan"}
                  onClick={() => handleToggleAktif(item)}
                  disabled={isPending}
                  className={
                    item.aktif
                      ? "h-9 w-9 rounded-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                      : "h-9 w-9 rounded-full text-muted-foreground hover:text-success hover:bg-success/10"
                  }
                >
                  <Power className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
