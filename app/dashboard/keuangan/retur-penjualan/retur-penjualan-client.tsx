"use client";

import { useState, useMemo, useDeferredValue, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw, Plus, Ban, Check, AlertCircle, Eye } from "lucide-react";
import { useTable } from "@/hooks/use-table";
import DataTable, { type Column, type FilterDef } from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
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
  createReturPenjualan,
  voidReturPenjualan,
  type ReturPenjualanRow,
  type TransaksiReturOption,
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

function formatQty(n: number) {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 }).format(n);
}

export default function ReturPenjualanClient({
  initialData,
  transaksiOptions,
}: {
  initialData: ReturPenjualanRow[];
  transaksiOptions: TransaksiReturOption[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [detailTarget, setDetailTarget] = useState<ReturPenjualanRow | null>(null);
  const [voidTarget, setVoidTarget] = useState<ReturPenjualanRow | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [selectedTxId, setSelectedTxId] = useState("");
  const [qtyMap, setQtyMap] = useState<Record<number, string>>({});
  const [metodeRefund, setMetodeRefund] = useState<"Tunai" | "Transfer" | "QRIS">("Tunai");
  const [keterangan, setKeterangan] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const selectedTx = useMemo(
    () => transaksiOptions.find((t) => String(t.id) === selectedTxId) ?? null,
    [transaksiOptions, selectedTxId]
  );

  const estTotal = useMemo(() => {
    if (!selectedTx) return 0;
    return selectedTx.items.reduce((sum, item) => {
      const qty = Number(qtyMap[item.id_detail] || 0);
      if (!Number.isFinite(qty) || qty <= 0) return sum;
      return sum + qty * item.nilai_satuan;
    }, 0);
  }, [selectedTx, qtyMap]);

  const filteredData = useMemo(() => {
    let result = [...initialData];
    if (deferredSearchQuery.trim()) {
      const q = deferredSearchQuery.toLowerCase();
      result = result.filter(
        (r) =>
          r.no_retur.toLowerCase().includes(q) ||
          r.no_transaksi.toLowerCase().includes(q) ||
          (r.keterangan ?? "").toLowerCase().includes(q)
      );
    }
    if (statusFilter !== "all") {
      result = result.filter((r) => r.status === statusFilter);
    }
    return result;
  }, [initialData, deferredSearchQuery, statusFilter]);

  const activeData = useMemo(
    () => filteredData.filter((r) => r.status === "AKTIF"),
    [filteredData]
  );
  const totalRetur = useMemo(
    () => activeData.reduce((sum, r) => sum + Number(r.total_nilai || 0), 0),
    [activeData]
  );

  const table = useTable({ data: filteredData, defaultItemsPerPage: 25 });

  const resetCreate = () => {
    setSelectedTxId("");
    setQtyMap({});
    setMetodeRefund("Tunai");
    setKeterangan("");
    setCreateError(null);
  };

  const handleOpenCreate = () => {
    setError(null);
    setSuccess(null);
    resetCreate();
    setCreateOpen(true);
  };

  const handleSelectTx = (id: string) => {
    setSelectedTxId(id);
    setQtyMap({});
    setCreateError(null);
    const tx = transaksiOptions.find((t) => String(t.id) === id);
    if (tx) {
      const m = tx.metode_bayar_nama;
      setMetodeRefund(m === "Transfer" || m === "QRIS" ? m : "Tunai");
    }
  };

  const handleSave = () => {
    if (!selectedTx) {
      setCreateError("Pilih transaksi penjualan terlebih dahulu.");
      return;
    }
    const items = selectedTx.items
      .map((item) => ({
        id_detail: item.id_detail,
        qty_retur: Number((qtyMap[item.id_detail] || "0").trim() || 0),
        sisa: item.sisa_qty,
        nama: item.nama_produk,
      }))
      .filter((item) => item.qty_retur > 0);

    if (items.length === 0) {
      setCreateError("Isi qty retur minimal untuk satu barang.");
      return;
    }
    for (const item of items) {
      if (!Number.isFinite(item.qty_retur) || item.qty_retur > item.sisa + 0.0005) {
        setCreateError(
          `Qty retur ${item.nama} melebihi sisa yang dapat diretur (${formatQty(item.sisa)}).`
        );
        return;
      }
    }

    setCreateError(null);
    startTransition(async () => {
      const res = await createReturPenjualan({
        id_transaksi: selectedTx.id,
        items: items.map(({ id_detail, qty_retur }) => ({ id_detail, qty_retur })),
        metode_refund: metodeRefund,
        keterangan: keterangan.trim(),
      });
      if (res.error) {
        setCreateError(res.error);
        return;
      }
      setCreateOpen(false);
      resetCreate();
      setSuccess("Retur penjualan berhasil disimpan");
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
      const res = await voidReturPenjualan(voidTarget.id, voidReason.trim());
      if (res.error) {
        setVoidError(res.error);
        return;
      }
      setVoidTarget(null);
      setVoidReason("");
      setSuccess("Retur penjualan berhasil dibatalkan");
      router.refresh();
    });
  };

  const filters: FilterDef[] = [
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

  const columns: Column<ReturPenjualanRow>[] = [
    {
      key: "no_retur",
      header: "No. Retur",
      sortable: true,
      className: "pl-6",
      headerClassName: "pl-6 w-[160px]",
      render: (r) => <span className="font-medium">{r.no_retur}</span>,
    },
    {
      key: "tgl_retur",
      header: "Tanggal",
      sortable: true,
      headerClassName: "w-[120px]",
      render: (r) => formatDate(r.tgl_retur),
    },
    {
      key: "no_transaksi",
      header: "Transaksi",
      sortable: true,
      sortKey: "no_transaksi",
      render: (r) => <span>#{r.no_transaksi}</span>,
    },
    {
      key: "metode_refund",
      header: "Refund",
      sortable: true,
      headerClassName: "w-[100px]",
      render: (r) => r.metode_refund,
    },
    {
      key: "total_nilai",
      header: "Total Retur",
      sortable: true,
      headerClassName: "w-[140px] text-right",
      render: (r) => (
        <span className={`tabular-nums ${r.status === "DIBATALKAN" ? "line-through text-muted-foreground" : ""}`}>
          {formatIDR(r.total_nilai)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      headerClassName: "w-[120px] text-center",
      render: (r) => (
        <div className="flex justify-center">
          {r.status === "AKTIF" ? (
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
      render: (r) => (
        <div className="flex justify-end gap-1">
          <Tooltip label="Lihat detail retur">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Lihat detail retur"
              className="h-11 w-11 md:h-8 md:w-8 rounded-full text-muted-foreground hover:text-foreground"
              onClick={() => setDetailTarget(r)}
            >
              <Eye className="h-4 w-4" />
            </Button>
          </Tooltip>
          {r.status === "AKTIF" && (
            <Tooltip label="Batalkan retur">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Batalkan retur"
                className="h-11 w-11 md:h-8 md:w-8 rounded-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                disabled={isPending}
                onClick={() => {
                  setVoidError(null);
                  setVoidReason("");
                  setVoidTarget(r);
                }}
              >
                <Ban className="h-4 w-4" />
              </Button>
            </Tooltip>
          )}
        </div>
      ),
    },
  ];

  return (
    <>
      <DataTable
        data={table.paginatedData}
        total={table.total}
        columns={columns}
        rowKey={(r) => r.id}
        search={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Cari no. retur, transaksi, keterangan..."
        sortConfig={table.sortConfig}
        onSort={table.handleSort}
        currentPage={table.currentPage}
        onPageChange={table.setCurrentPage}
        itemsPerPage={table.itemsPerPage}
        onItemsPerPageChange={table.setItemsPerPage}
        filters={filters}
        errorBanner={success ? null : error}
        actions={[
          {
            label: "Buat Retur",
            kind: "primary",
            icon: <Plus className="h-4 w-4" />,
            onClick: handleOpenCreate,
          },
          {
            label: "Reset",
            variant: "outline",
            onClick: () => {
              setSearchQuery("");
              setStatusFilter("all");
              setError(null);
            },
          },
        ]}
        topContent={
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">
                Total Retur (AKTIF)
              </p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">
                {formatIDR(totalRetur)}
              </p>
            </div>
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">
                Jumlah Retur (AKTIF)
              </p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">
                {activeData.length}
              </p>
            </div>
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">
                Total HPP Barang Retur (AKTIF)
              </p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">
                {formatIDR(activeData.reduce((sum, r) => sum + Number(r.total_hpp || 0), 0))}
              </p>
            </div>
          </div>
        }
        emptyState={{
          icon: RotateCcw,
          title: "Belum ada retur penjualan",
          description: "Gunakan tombol 'Buat Retur' untuk mencatat barang yang dikembalikan pelanggan.",
        }}
      />

      {success && !error && (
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

      {/* Dialog Buat Retur */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open && !isPending) setCreateOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Buat Retur Penjualan</DialogTitle>
            <DialogDescription>
              Pilih transaksi, isi qty barang yang dikembalikan, lalu simpan.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="retur-transaksi">
                Transaksi Penjualan <span className="text-destructive">*</span>
              </Label>
              <Select
                id="retur-transaksi"
                value={selectedTxId}
                onChange={(e) => handleSelectTx(e.target.value)}
                disabled={isPending}
              >
                <option value="">Pilih transaksi...</option>
                {transaksiOptions.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    #{t.no_transaksi} — {formatDate(t.tgl_transaksi)} — {formatIDR(t.total)}
                  </option>
                ))}
              </Select>
              {transaksiOptions.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Tidak ada transaksi berhasil yang masih bisa diretur.
                </p>
              )}
            </div>

            {selectedTx && (
              <div className="space-y-2">
                <Label>Barang Diretur <span className="text-destructive">*</span></Label>
                <div className="space-y-2">
                  {selectedTx.items.map((item) => (
                    <div
                      key={item.id_detail}
                      className="p-3 bg-muted/20 rounded-lg border border-border/50 space-y-1.5"
                    >
                      <div className="flex justify-between gap-3 text-sm font-medium">
                        <span className="truncate">{item.nama_produk}</span>
                        <span className="text-muted-foreground whitespace-nowrap">
                          Sisa {formatQty(item.sisa_qty)} {item.satuan_nama}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-muted-foreground">
                          {formatIDR(item.nilai_satuan)} / {item.satuan_nama || "unit"}
                        </span>
                        <Input
                          type="number"
                          min="0"
                          step="any"
                          max={item.sisa_qty}
                          placeholder="0"
                          value={qtyMap[item.id_detail] ?? ""}
                          onChange={(e) =>
                            setQtyMap((prev) => ({
                              ...prev,
                              [item.id_detail]: e.target.value,
                            }))
                          }
                          disabled={isPending}
                          className="h-9 w-28 text-right tabular-nums"
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex justify-between items-center text-sm pt-1">
                  <span className="text-muted-foreground">Estimasi total retur</span>
                  <span className="font-semibold tabular-nums">{formatIDR(estTotal)}</span>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="retur-metode">
                Metode Refund <span className="text-destructive">*</span>
              </Label>
              <Select
                id="retur-metode"
                value={metodeRefund}
                onChange={(e) =>
                  setMetodeRefund(e.target.value as "Tunai" | "Transfer" | "QRIS")
                }
                disabled={isPending}
              >
                <option value="Tunai">Tunai (dari Kas Admin)</option>
                <option value="Transfer">Transfer (mengurangi Kas Bank)</option>
                <option value="QRIS">QRIS (mengurangi Kas Bank)</option>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="retur-keterangan">Keterangan</Label>
              <textarea
                id="retur-keterangan"
                rows={2}
                placeholder="Opsional"
                value={keterangan}
                onChange={(e) => setKeterangan(e.target.value)}
                disabled={isPending}
                className="flex w-full rounded-[6px] border border-input bg-background px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:pointer-events-none disabled:opacity-50"
              />
            </div>

            {createError && (
              <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg p-3">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {createError}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              className="rounded-full px-6 bg-background"
              disabled={isPending}
              onClick={() => setCreateOpen(false)}
            >
              Batal
            </Button>
            <Button className="rounded-full px-6" disabled={isPending} onClick={handleSave}>
              {isPending && (
                <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              )}
              Simpan Retur
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Detail */}
      <Dialog open={detailTarget !== null} onOpenChange={(open) => !open && setDetailTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Detail Retur {detailTarget?.no_retur}</DialogTitle>
            <DialogDescription>
              Transaksi #{detailTarget?.no_transaksi} • {detailTarget && formatDate(detailTarget.tgl_retur)}
            </DialogDescription>
          </DialogHeader>
          {detailTarget && (
            <div className="space-y-3 py-1">
              <div className="bg-muted/30 rounded-xl p-4 border border-border/50 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Status</span>
                  <span className="font-medium">{detailTarget.status}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Metode Refund</span>
                  <span>{detailTarget.metode_refund}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Total Retur</span>
                  <span className="font-semibold tabular-nums">{formatIDR(detailTarget.total_nilai)}</span>
                </div>
                {detailTarget.keterangan && (
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Keterangan</span>
                    <span className="text-right">{detailTarget.keterangan}</span>
                  </div>
                )}
                {detailTarget.status === "DIBATALKAN" && detailTarget.alasan_void && (
                  <div className="flex justify-between gap-3 text-destructive">
                    <span>Alasan batal</span>
                    <span className="text-right">{detailTarget.alasan_void}</span>
                  </div>
                )}
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
                  Barang Diretur
                </p>
                <div className="space-y-2">
                  {detailTarget.details.map((d) => (
                    <div key={d.id} className="flex justify-between gap-3 p-3 bg-muted/20 rounded-lg border border-border/50 text-sm">
                      <div>
                        <p className="font-medium">{d.nama_produk}</p>
                        <p className="text-xs text-muted-foreground">
                          Qty {formatQty(d.qty_retur)} × {formatIDR(d.qty_retur > 0 ? d.nilai_retur / d.qty_retur : 0)}
                        </p>
                      </div>
                      <span className="font-medium tabular-nums whitespace-nowrap">{formatIDR(d.nilai_retur)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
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
              Batalkan Retur Penjualan
            </DialogTitle>
            <DialogDescription>
              Retur akan ditandai DIBATALKAN, stok dikembalikan ke kondisi sebelumnya, dan nilai retur tidak lagi mengurangi laporan.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {voidTarget && (
              <div className="bg-muted/30 rounded-xl p-4 border border-border/50 space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">No. Retur</span>
                  <span className="font-medium">{voidTarget.no_retur}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Total</span>
                  <span className="font-semibold tabular-nums">{formatIDR(voidTarget.total_nilai)}</span>
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="void-retur-alasan">
                Alasan Pembatalan <span className="text-destructive">*</span>
              </Label>
              <textarea
                id="void-retur-alasan"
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
