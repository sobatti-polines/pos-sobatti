"use client";

import { useState, useMemo, useDeferredValue, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil, Ban, Check, AlertCircle, Wallet } from "lucide-react";
import { useTable } from "@/hooks/use-table";
import DataTable, { type Column, type FilterDef } from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { RupiahInput } from "@/components/rp-input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  createPendapatanLain,
  updatePendapatanLain,
  voidPendapatanLain,
  type PendapatanLainRow,
} from "./actions";

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDate(dateStr: string) {
  const date = new Date(`${dateStr.slice(0, 10)}T00:00:00`);
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function todayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

type FormState = {
  tanggal: string;
  nama_pendapatan: string;
  jumlah: string;
  metode_bayar: "Tunai" | "Transfer" | "QRIS";
  keterangan: string;
};

const emptyForm: FormState = {
  tanggal: "",
  nama_pendapatan: "",
  jumlah: "",
  metode_bayar: "Tunai",
  keterangan: "",
};

function validateForm(form: FormState): string | null {
  if (!form.tanggal) return "Tanggal wajib diisi";
  if (!form.nama_pendapatan.trim()) return "Nama pendapatan wajib diisi";
  if (!form.jumlah || Number(form.jumlah) <= 0) return "Jumlah harus lebih dari 0";
  return null;
}

export default function PendapatanLainClient({
  initialData,
}: {
  initialData: PendapatanLainRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [metodeFilter, setMetodeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PendapatanLainRow | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);

  const [voidTarget, setVoidTarget] = useState<PendapatanLainRow | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);

  const filteredData = useMemo(() => {
    let result = [...initialData];
    if (deferredSearchQuery.trim()) {
      const q = deferredSearchQuery.toLowerCase();
      result = result.filter(
        (p) =>
          p.nama_pendapatan.toLowerCase().includes(q) ||
          (p.keterangan ?? "").toLowerCase().includes(q)
      );
    }
    if (metodeFilter !== "all") {
      result = result.filter((p) => p.metode_bayar === metodeFilter);
    }
    if (statusFilter !== "all") {
      result = result.filter((p) => p.status === statusFilter);
    }
    return result;
  }, [initialData, deferredSearchQuery, metodeFilter, statusFilter]);

  const activeData = useMemo(
    () => filteredData.filter((p) => p.status === "AKTIF"),
    [filteredData]
  );
  const totalAktif = useMemo(
    () => activeData.reduce((sum, p) => sum + Number(p.jumlah || 0), 0),
    [activeData]
  );
  const totalTunai = useMemo(
    () =>
      activeData
        .filter((p) => p.metode_bayar === "Tunai")
        .reduce((sum, p) => sum + Number(p.jumlah || 0), 0),
    [activeData]
  );

  const table = useTable({ data: filteredData, defaultItemsPerPage: 25 });

  const handleOpenCreate = () => {
    setFormError(null);
    setEditing(null);
    setForm({ ...emptyForm, tanggal: todayStr() });
    setFormOpen(true);
  };

  const handleOpenEdit = (p: PendapatanLainRow) => {
    if (p.status === "DIBATALKAN") return;
    setFormError(null);
    setEditing(p);
    setForm({
      tanggal: (p.tanggal || "").slice(0, 10),
      nama_pendapatan: p.nama_pendapatan,
      jumlah: String(p.jumlah),
      metode_bayar: p.metode_bayar,
      keterangan: p.keterangan || "",
    });
    setFormOpen(true);
  };

  const handleCloseForm = () => {
    if (isPending) return;
    setFormOpen(false);
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
  };

  const handleSave = () => {
    const errMsg = validateForm(form);
    if (errMsg) {
      setFormError(errMsg);
      return;
    }
    setFormError(null);
    startTransition(async () => {
      const payload = {
        tanggal: form.tanggal,
        nama_pendapatan: form.nama_pendapatan.trim(),
        jumlah: Number(form.jumlah),
        metode_bayar: form.metode_bayar,
        keterangan: form.keterangan.trim(),
      };
      const res = editing
        ? await updatePendapatanLain({ id: editing.id, ...payload })
        : await createPendapatanLain(payload);
      if (res.error) {
        setFormError(res.error);
        return;
      }
      setFormOpen(false);
      setEditing(null);
      setForm(emptyForm);
      setSuccess(editing ? "Pendapatan berhasil diperbarui" : "Pendapatan berhasil ditambahkan");
      router.refresh();
    });
  };

  const handleConfirmVoid = () => {
    if (!voidTarget) return;
    if (!voidReason.trim()) {
      setVoidError("Alasan pembatalan wajib diisi");
      return;
    }
    setVoidError(null);
    startTransition(async () => {
      const res = await voidPendapatanLain(voidTarget.id, voidReason.trim());
      if (res.error) {
        setVoidError(res.error);
        return;
      }
      setVoidTarget(null);
      setVoidReason("");
      setSuccess("Pendapatan berhasil dibatalkan");
      router.refresh();
    });
  };

  const filters: FilterDef[] = [
    {
      type: "select",
      label: "Metode",
      value: metodeFilter,
      onChange: setMetodeFilter,
      options: [
        { value: "Tunai", label: "Tunai" },
        { value: "Transfer", label: "Transfer" },
        { value: "QRIS", label: "QRIS" },
      ],
      placeholder: "Semua Metode",
    },
    {
      type: "select",
      label: "Status",
      value: statusFilter,
      onChange: setStatusFilter,
      options: [
        { value: "AKTIF", label: "AKTIF" },
        { value: "DIBATALKAN", label: "DIBATALKAN" },
      ],
      placeholder: "Semua Status",
    },
  ];

  const columns: Column<PendapatanLainRow>[] = [
    {
      key: "tanggal",
      header: "Tanggal",
      sortable: true,
      className: "pl-6",
      headerClassName: "pl-6 w-[120px]",
      render: (p) => formatDate(p.tanggal),
    },
    {
      key: "nama_pendapatan",
      header: "Nama Pendapatan",
      sortable: true,
      render: (p) => (
        <span className={p.status === "DIBATALKAN" ? "line-through text-muted-foreground/70" : "font-medium"}>
          {p.nama_pendapatan}
        </span>
      ),
    },
    {
      key: "metode_bayar",
      header: "Metode",
      sortable: true,
      headerClassName: "w-[110px]",
      render: (p) => p.metode_bayar,
    },
    {
      key: "jumlah",
      header: "Jumlah",
      sortable: true,
      headerClassName: "w-[150px] text-right",
      render: (p) => (
        <span className={`tabular-nums ${p.status === "DIBATALKAN" ? "line-through text-muted-foreground" : ""}`}>
          {formatIDR(p.jumlah)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      headerClassName: "w-[120px] text-center",
      render: (p) => (
        <div className="flex justify-center">
          {p.status === "AKTIF" ? (
            <Badge variant="secondary" className="bg-success/10 text-success hover:bg-success/20 font-medium border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest leading-tight">
              AKTIF
            </Badge>
          ) : (
            <Badge variant="secondary" className="bg-destructive/10 text-destructive hover:bg-destructive/20 font-medium border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest leading-tight">
              DIBATALKAN
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: "aksi",
      header: "",
      headerClassName: "w-[100px] pr-6",
      className: "pr-6",
      render: (p) => {
        if (p.status === "DIBATALKAN") return null;
        return (
          <div className="flex justify-end gap-1">
            <Tooltip label="Edit pendapatan">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Edit pendapatan"
                className="h-11 w-11 md:h-8 md:w-8 rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10"
                disabled={isPending}
                onClick={() => handleOpenEdit(p)}
              >
                <Pencil className="h-4 w-4" />
              </Button>
            </Tooltip>
            <Tooltip label="Batalkan pendapatan">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Batalkan pendapatan"
                className="h-11 w-11 md:h-8 md:w-8 rounded-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                disabled={isPending}
                onClick={() => {
                  setVoidError(null);
                  setVoidReason("");
                  setVoidTarget(p);
                }}
              >
                <Ban className="h-4 w-4" />
              </Button>
            </Tooltip>
          </div>
        );
      },
    },
  ];

  return (
    <>
      <DataTable
        data={table.paginatedData}
        total={table.total}
        columns={columns}
        rowKey={(p) => p.id}
        search={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Cari nama pendapatan..."
        sortConfig={table.sortConfig}
        onSort={table.handleSort}
        currentPage={table.currentPage}
        onPageChange={table.setCurrentPage}
        itemsPerPage={table.itemsPerPage}
        onItemsPerPageChange={table.setItemsPerPage}
        filters={filters}
        actions={[
          {
            label: "Tambah Pendapatan",
            kind: "primary",
            icon: <Plus className="h-4 w-4" />,
            onClick: handleOpenCreate,
          },
          {
            label: "Reset",
            variant: "outline",
            onClick: () => {
              setSearchQuery("");
              setMetodeFilter("all");
              setStatusFilter("all");
              setFormError(null);
            },
          },
        ]}
        topContent={
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">
                Total Pendapatan (AKTIF)
              </p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">
                {formatIDR(totalAktif)}
              </p>
            </div>
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">
                Tunai (Kas Admin)
              </p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">
                {formatIDR(totalTunai)}
              </p>
            </div>
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">
                Jumlah Catatan (AKTIF)
              </p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">
                {activeData.length}
              </p>
            </div>
          </div>
        }
        emptyState={{
          icon: Wallet,
          title: "Belum ada pendapatan lain",
          description: "Gunakan tombol 'Tambah Pendapatan' untuk mencatat pendapatan di luar usaha.",
        }}
      />

      {success && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-xl bg-success/10 text-success border border-success/20 shadow-lg">
          <Check className="h-4 w-4 shrink-0" />
          <span className="text-sm font-medium">{success}</span>
          <button
            aria-label="Tutup notifikasi"
            onClick={() => setSuccess(null)}
            className="ml-2 text-muted-foreground hover:text-foreground"
          >
            &times;
          </button>
        </div>
      )}

      {/* Dialog Tambah/Edit */}
      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          if (!open) handleCloseForm();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Pendapatan Lain" : "Tambah Pendapatan Lain"}</DialogTitle>
            <DialogDescription>
              {editing
                ? "Ubah data pendapatan di luar usaha."
                : "Catat pendapatan di luar usaha toko."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="pendapatan-tanggal">
                Tanggal <span className="text-destructive">*</span>
              </Label>
              <Input
                id="pendapatan-tanggal"
                type="date"
                value={form.tanggal}
                onChange={(e) => setForm((f) => ({ ...f, tanggal: e.target.value }))}
                disabled={isPending}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="pendapatan-nama">
                Nama Pendapatan <span className="text-destructive">*</span>
              </Label>
              <Input
                id="pendapatan-nama"
                placeholder="Contoh: Penjualan barang bekas"
                value={form.nama_pendapatan}
                onChange={(e) => setForm((f) => ({ ...f, nama_pendapatan: e.target.value }))}
                disabled={isPending}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="pendapatan-jumlah">
                Jumlah (Rp) <span className="text-destructive">*</span>
              </Label>
              <RupiahInput
                id="pendapatan-jumlah"
                placeholder="0"
                value={form.jumlah}
                onValueChange={(raw) => setForm((f) => ({ ...f, jumlah: raw }))}
                disabled={isPending}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="pendapatan-metode">
                Metode Penerimaan <span className="text-destructive">*</span>
              </Label>
              <Select
                id="pendapatan-metode"
                value={form.metode_bayar}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    metode_bayar: e.target.value as "Tunai" | "Transfer" | "QRIS",
                  }))
                }
                disabled={isPending}
              >
                <option value="Tunai">Tunai (masuk Kas Admin)</option>
                <option value="Transfer">Transfer (masuk Kas Bank)</option>
                <option value="QRIS">QRIS (masuk Kas Bank)</option>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="pendapatan-keterangan">Keterangan</Label>
              <textarea
                id="pendapatan-keterangan"
                rows={2}
                placeholder="Opsional"
                value={form.keterangan}
                onChange={(e) => setForm((f) => ({ ...f, keterangan: e.target.value }))}
                disabled={isPending}
                className="flex w-full rounded-[6px] border border-input bg-background px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:pointer-events-none disabled:opacity-50"
              />
            </div>

            {formError && (
              <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg p-3">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {formError}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              className="rounded-full px-6 bg-background"
              disabled={isPending}
              onClick={handleCloseForm}
            >
              Batal
            </Button>
            <Button className="rounded-full px-6" disabled={isPending} onClick={handleSave}>
              {isPending && (
                <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              )}
              {editing ? "Simpan Perubahan" : "Simpan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Void */}
      <Dialog
        open={voidTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isPending) setVoidTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Ban className="h-5 w-5 text-destructive" />
              Batalkan Pendapatan
            </DialogTitle>
            <DialogDescription>
              Catatan akan ditandai DIBATALKAN dan tidak lagi dihitung dalam laporan laba rugi maupun kas.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {voidTarget && (
              <div className="bg-muted/30 rounded-xl p-4 border border-border/50 space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Nama</span>
                  <span className="font-medium text-right">{voidTarget.nama_pendapatan}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Jumlah</span>
                  <span className="font-semibold tabular-nums">{formatIDR(voidTarget.jumlah)}</span>
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="void-pendapatan-alasan">
                Alasan Pembatalan <span className="text-destructive">*</span>
              </Label>
              <textarea
                id="void-pendapatan-alasan"
                rows={3}
                placeholder="Wajib diisi"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                disabled={isPending}
                className="flex w-full rounded-[6px] border border-input bg-background px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:pointer-events-none disabled:opacity-50"
              />
            </div>
            {voidError && (
              <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg p-3">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {voidError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              className="rounded-full px-6 bg-background"
              disabled={isPending}
              onClick={() => setVoidTarget(null)}
            >
              Batal
            </Button>
            <Button
              variant="destructive"
              className="rounded-full px-6"
              disabled={isPending}
              onClick={handleConfirmVoid}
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
