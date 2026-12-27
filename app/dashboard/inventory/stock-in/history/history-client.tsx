"use client";

import { useState, useMemo, useDeferredValue, useTransition, useRef } from "react";
import { PackagePlus, Pencil, Ban, Printer, Repeat, AlertCircle, Info, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTable } from "@/hooks/use-table";
import DataTable, { type Column, type FilterDef } from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { RupiahInput } from "@/components/rp-input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { voidBarangMasuk, updateBarangMasuk } from "../actions";
import { exportToCSV, exportGroupedToPDF, yieldToPaint } from "@/lib/export-utils";
import { ExportDropdown } from "@/components/export-dropdown";

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDate(dateStr: string) {
  const date = new Date(dateStr);
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

/**
 * Ubah nilai waktu dari database menjadi Date.
 * Nilai tanpa zona waktu (kolom lama) diperlakukan sebagai UTC,
 * karena Supabase menyimpan now() dalam UTC.
 */
function parseDbTimestamp(dateStr: string): Date {
  const value = dateStr.trim();
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return new Date(hasZone ? value : `${value}Z`);
}

function formatDateTime(dateStr: string | null) {
  if (!dateStr) return "-";
  const date = parseDbTimestamp(dateStr);
  if (isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Jakarta",
  }).format(date);
}

interface StockInHistoryRecord {
  id: number;
  tgl_masuk: string;
  tgl_nota?: string | null;
  tgl_jatuh_tempo?: string | null;
  no_nota?: string | null;
  supplier: { id: number; nama_supplier: string } | null;
  produk: { id: number; nama_produk: string; conversion_ratio?: number | null } | null;
  harga_beli: number;
  jumlah: number;
  total: number;
  keterangan?: string;
  no_surat: string | null;
  supplied_unit: string | null;
  supplied_qty: number | null;
  applied_conversion_ratio: number | null;
  base_qty_added: number | null;
  total_cost: number | null;
  base_cost_per_piece: number | null;
  status?: string;
  jenis_masuk?: string | null;
  created_at: string | null;
}

interface SupplierRecord {
  id: number;
  nama_supplier: string;
}

interface ProductOption {
  id: number;
  nama_produk: string;
  conversion_ratio: number | null;
}

interface SatuanOption {
  id: number;
  nama: string;
}

export default function StockInHistoryClient({
  initialHistory,
  suppliers,
  products = [],
  satuanOptions = [],
  isOwner = false,
  canVoid = false,
}: {
  initialHistory: StockInHistoryRecord[];
  suppliers: SupplierRecord[];
  products?: ProductOption[];
  satuanOptions?: SatuanOption[];
  isOwner?: boolean;
  canVoid?: boolean;
}) {
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [supplierFilter, setSupplierFilter] = useState("all");
  const [jenisFilter, setJenisFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState({ start: "", end: "" });

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editTarget, setEditTarget] = useState<StockInHistoryRecord | null>(null);
  const [editForm, setEditForm] = useState({
    tgl_masuk: "",
    tgl_nota: "",
    tgl_jatuh_tempo: "",
    no_surat: "",
    no_nota: "",
    keterangan: "",
    id_supplier: "",
    id_produk: "",
    supplied_qty: 0,
    supplied_unit: "",
    total_cost: 0,
  });
  const [voidTarget, setVoidTarget] = useState<StockInHistoryRecord | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [pendingAction, setPendingAction] = useState<"edit" | "void" | null>(null);

  const voidReasonRef = useRef<HTMLTextAreaElement>(null);

  const isVoided = (h: StockInHistoryRecord) => h.status === "DIVOID";

  const handleOpenEdit = (h: StockInHistoryRecord) => {
    if (isVoided(h)) return;
    setError(null);
    setEditForm({
      tgl_masuk: (h.tgl_masuk || "").slice(0, 10),
      tgl_nota: (h.tgl_nota || "").slice(0, 10),
      tgl_jatuh_tempo: (h.tgl_jatuh_tempo || "").slice(0, 10),
      no_surat: h.no_surat || "",
      no_nota: h.no_nota || "",
      keterangan: h.keterangan || "",
      id_supplier: h.supplier?.id ? String(h.supplier.id) : "",
      id_produk: h.produk?.id ? String(h.produk.id) : "",
      supplied_qty: Number(h.supplied_qty ?? h.jumlah ?? 0),
      supplied_unit: h.supplied_unit || "",
      total_cost: Number(h.total_cost ?? h.total ?? 0),
    });
    setEditTarget(h);
  };

  const handleConfirmEdit = () => {
    if (!editTarget) return;
    if (!editForm.id_produk) {
      setError("Produk harus dipilih");
      return;
    }
    if (!editForm.supplied_qty || editForm.supplied_qty <= 0) {
      setError("Qty suplai harus lebih dari 0");
      return;
    }
    if (!editForm.supplied_unit.trim()) {
      setError("Satuan suplai harus diisi");
      return;
    }
    setPendingAction("edit");
    setError(null);
    startTransition(async () => {
      const res = await updateBarangMasuk({
        id: editTarget.id,
        id_produk: Number(editForm.id_produk),
        id_supplier: editForm.id_supplier ? Number(editForm.id_supplier) : null,
        supplied_qty: Number(editForm.supplied_qty),
        supplied_unit: editForm.supplied_unit.trim(),
        total_cost: Number(editForm.total_cost),
        tgl_masuk: editForm.tgl_masuk,
        tgl_nota: editForm.tgl_nota,
        tgl_jatuh_tempo: editForm.tgl_jatuh_tempo,
        no_surat: editForm.no_surat,
        no_nota: editForm.no_nota,
        keterangan: editForm.keterangan,
      });
      if (res.error) {
        setError(res.error);
        setPendingAction(null);
      } else {
        setEditTarget(null);
        setPendingAction(null);
        router.refresh();
      }
    });
  };

  const handleOpenVoid = (h: StockInHistoryRecord) => {
    if (isVoided(h)) return;
    setError(null);
    setVoidReason("");
    setVoidTarget(h);
    setTimeout(() => voidReasonRef.current?.focus(), 50);
  };

  const handleConfirmVoid = () => {
    if (!voidTarget) return;
    if (!voidReason.trim()) {
      setError("Alasan pembatalan wajib diisi.");
      voidReasonRef.current?.focus();
      return;
    }
    setPendingAction("void");
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await voidBarangMasuk(voidTarget.id, voidReason.trim());
      if (res.error) {
        setError(res.error);
        setPendingAction(null);
      } else {
        setVoidTarget(null);
        setVoidReason("");
        setPendingAction(null);
        setNotice(res.warning ?? null);
        router.refresh();
      }
    });
  };

  // Pratinjau rasio, base qty, dan HPP/pcs untuk form edit.
  const editProduct = products.find((p) => String(p.id) === editForm.id_produk);
  const editRatio = editProduct
    ? editTarget?.produk?.id === editProduct.id && editTarget.applied_conversion_ratio
      ? editTarget.applied_conversion_ratio
      : editProduct.conversion_ratio || 1
    : 1;
  const editBaseQty = editForm.supplied_qty * editRatio;
  const editHpp = editBaseQty > 0 ? editForm.total_cost / editBaseQty : 0;
  const editProductOptions =
    editTarget?.produk && !products.some((p) => p.id === editTarget.produk!.id)
      ? [
          ...products,
          {
            id: editTarget.produk.id,
            nama_produk: editTarget.produk.nama_produk,
            conversion_ratio: editTarget.produk.conversion_ratio ?? 1,
          },
        ]
      : products;
  const editUnitOptions = Array.from(
    new Set([
      ...satuanOptions.map((s) => s.nama),
      ...(editForm.supplied_unit ? [editForm.supplied_unit] : []),
    ])
  );

  const filteredData = useMemo(() => {
    let result = [...initialHistory];

    if (deferredSearchQuery.trim()) {
      const q = deferredSearchQuery.toLowerCase();
      result = result.filter(
        (h) =>
          h.produk?.nama_produk.toLowerCase().includes(q) ||
          (h.no_surat ?? "").toLowerCase().includes(q) ||
          (h.no_nota ?? "").toLowerCase().includes(q)
      );
    }

    if (supplierFilter !== "all") {
      result = result.filter((h) => h.supplier?.id.toString() === supplierFilter);
    }

    if (jenisFilter !== "all") {
      const target = jenisFilter === "BARU" ? "BARU" : "RESTOCK";
      result = result.filter((h) => (h.jenis_masuk ?? "RESTOCK") === target);
    }

    if (dateFilter.start) {
      const start = new Date(dateFilter.start);
      start.setHours(0, 0, 0, 0);
      result = result.filter((h) => new Date(h.tgl_masuk) >= start);
    }
    if (dateFilter.end) {
      const end = new Date(dateFilter.end);
      end.setHours(23, 59, 59, 999);
      result = result.filter((h) => new Date(h.tgl_masuk) <= end);
    }

    return result;
  }, [initialHistory, deferredSearchQuery, supplierFilter, jenisFilter, dateFilter]);

  const table = useTable({ data: filteredData, defaultItemsPerPage: 25 });

  const activeData = useMemo(() => {
    return filteredData.filter((h) => h.status !== "DIVOID");
  }, [filteredData]);

  const totalValue = useMemo(() => {
    return activeData.reduce((sum, h) => sum + Number(h.total_cost || h.total), 0);
  }, [activeData]);

  const [isExporting, setIsExporting] = useState(false);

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

  const handleExportCSV = async () => {
    const headers = [
      "Tanggal Supplier",
      "Tanggal Beli",
      "Tanggal Jatuh Tempo",
      "Nota Supplier",
      "Nomor Pembelian",
      "Supplier",
      "Produk",
      "Satuan Suplai",
      "Qty Suplai",
      "Rasio",
      "Base Qty",
      ...(isOwner ? ["HPP/Pcs", "Total Biaya"] : []),
      "Jenis",
      "Status",
      "Keterangan",
    ];
    const rows = filteredData.map(h => [
      formatDate(h.tgl_masuk),
      h.tgl_nota ? formatDate(h.tgl_nota) : "-",
      h.tgl_jatuh_tempo ? formatDate(h.tgl_jatuh_tempo) : "-",
      h.no_surat || "",
      h.no_nota || "",
      h.supplier?.nama_supplier || "Umum",
      h.produk?.nama_produk || "Produk dihapus",
      h.supplied_unit || "-",
      h.supplied_qty ?? "-",
      h.applied_conversion_ratio ?? "-",
      h.base_qty_added ?? h.jumlah,
      ...(isOwner ? [h.base_cost_per_piece ?? h.harga_beli, h.total_cost ?? h.total] : []),
      h.jenis_masuk === "BARU" ? "Barang Baru" : "Restock",
      h.status || "AKTIF",
      h.keterangan || "",
    ]);
    await exportToCSV(`Riwayat_Stok_Masuk_${new Date().toISOString().split("T")[0]}`, headers, rows);
  };

  const handleExportPDF = async () => {
    const headers = [
      "Tanggal",
      "Nota Supplier",
      "No. Pembelian",
      "Produk",
      "Qty",
      ...(isOwner ? ["HPP/Pcs"] : []),
      "Total Biaya",
      "Status",
    ];

    // Kelompokkan per supplier; supplier kosong masuk grup "Umum"
    const groupsMap = new Map<string, StockInHistoryRecord[]>();
    for (const h of filteredData) {
      const name = h.supplier?.nama_supplier || "Umum";
      const list = groupsMap.get(name);
      if (list) list.push(h);
      else groupsMap.set(name, [h]);
    }
    const sortedGroups = [...groupsMap.entries()].sort((a, b) =>
      a[0].localeCompare(b[0], "id", { sensitivity: "base" })
    );

    // Urutkan tiap grup dari tanggal terlama ke terbaru agar saldo berjalan naik
    for (const [, items] of sortedGroups) {
      items.sort((a, b) => new Date(a.tgl_masuk).getTime() - new Date(b.tgl_masuk).getTime());
    }

    const groups = sortedGroups.map(([name, items]) => {
      let total = 0;
      const rows = items.map(h => {
        const nilai = h.status !== "DIVOID" ? Number(h.total_cost ?? h.total) : 0;
        total += nilai;
        return [
          formatDate(h.tgl_masuk),
          h.no_nota || "-",
          h.no_surat || "-",
          h.produk?.nama_produk || "Produk dihapus",
          String(h.base_qty_added ?? h.jumlah),
          ...(isOwner ? [formatIDR(h.base_cost_per_piece ?? h.harga_beli)] : []),
          formatIDR(h.total_cost ?? h.total),
          h.status === "DIVOID" ? "DIVOID" : h.jenis_masuk === "BARU" ? "Barang Baru" : "Restock",
        ];
      });
      return {
        title: `Supplier: ${name}`,
        rows,
        summaryLabel: `Sub-Total Supplier ${name}`,
        summaryTotal: formatIDR(total),
      };
    });

    const grandTotal = activeData.reduce((sum, h) => sum + Number(h.total_cost ?? h.total), 0);
    // Lebar kolom (mm) untuk A4 landscape; kolom Produk memakai sisa lebar
    const totalIdx = headers.indexOf("Total Biaya");
    const columnWidths: Record<number, number> = { 0: 26, 1: 31, 2: 33, 4: 17, [totalIdx]: 37, [totalIdx + 1]: 26 };
    const columnAlign: Record<number, "left" | "center" | "right"> = {
      0: "center",
      4: "right",
      ...(isOwner ? { [totalIdx - 1]: "right" as const } : {}),
      [totalIdx]: "right",
      [totalIdx + 1]: "center",
    };

    await exportGroupedToPDF(
      `Riwayat_Pembelian_${new Date().toISOString().split("T")[0]}`,
      "Riwayat Barang Masuk",
      headers,
      groups,
      {
        grandTotalLabel: "Total Keseluruhan",
        grandTotal: formatIDR(grandTotal),
        columnWidths,
        columnAlign,
        subtitle: `Dicetak: ${new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}`,
        footer: `${filteredData.length} transaksi · ${sortedGroups.length} supplier`,
        groupHeaderAlign: "left",
      }
    );
  };

  const filters: FilterDef[] = [
    {
      type: "select",
      label: "Supplier",
      value: supplierFilter,
      onChange: setSupplierFilter,
      options: suppliers.map((s) => ({ value: String(s.id), label: s.nama_supplier })),
    },
    {
      type: "select",
      label: "Jenis",
      value: jenisFilter,
      onChange: setJenisFilter,
      options: [
        { value: "all", label: "Semua" },
        { value: "BARU", label: "Barang Baru" },
        { value: "RESTOCK", label: "Restock" },
      ],
    },
    {
      type: "date-range",
      start: dateFilter.start,
      end: dateFilter.end,
      onStartChange: (v) => setDateFilter(prev => ({ ...prev, start: v })),
      onEndChange: (v) => setDateFilter(prev => ({ ...prev, end: v })),
    },
  ];

  const statusBadge = (h: StockInHistoryRecord) => {
    if (isVoided(h)) {
      return (
        <Badge variant="secondary" className="bg-destructive/10 text-destructive hover:bg-destructive/20 font-medium border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest leading-tight line-through">
          DIVOID
        </Badge>
      );
    }
    return (
      <Badge variant="secondary" className="bg-success/10 text-success hover:bg-success/20 font-medium border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest leading-tight">
        AKTIF
      </Badge>
    );
  };

  const jenisBadge = (h: StockInHistoryRecord) => {
    if (h.jenis_masuk === "BARU") {
      return (
        <Badge variant="secondary" className="bg-primary/10 text-primary hover:bg-primary/20 font-medium border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest leading-tight">
          Baru
        </Badge>
      );
    }
    return (
      <Badge variant="secondary" className="bg-muted-foreground/10 text-muted-foreground hover:bg-muted-foreground/20 font-medium border-none rounded-full px-2 py-0.5 text-[10px] uppercase tracking-widest leading-tight">
        Restock
      </Badge>
    );
  };

  const rowText = (h: StockInHistoryRecord, content: React.ReactNode) => {
    return isVoided(h) ? <span className="line-through text-muted-foreground/70">{content}</span> : content;
  };

  const columns: Column<StockInHistoryRecord>[] = [
    { key: "tgl_masuk", header: "Tanggal Supplier", sortable: true, className: "pl-6", headerClassName: "pl-6 w-[130px]", render: (h) => rowText(h, formatDate(h.tgl_masuk)) },
    { key: "tgl_nota", header: "Tanggal Beli", sortable: true, mobileHide: true, headerClassName: "w-[130px]", render: (h) => rowText(h, h.tgl_nota ? formatDate(h.tgl_nota) : "-") },
    { key: "tgl_jatuh_tempo", header: "Jatuh Tempo", sortable: true, mobileHide: true, headerClassName: "w-[120px]", render: (h) => rowText(h, h.tgl_jatuh_tempo ? formatDate(h.tgl_jatuh_tempo) : "-") },
    { key: "created_at", header: "Waktu Input", sortable: true, mobileHide: true, headerClassName: "w-[140px]", render: (h) => rowText(h, formatDateTime(h.created_at)) },
    { key: "no_surat", header: "Nota Supplier", sortable: true, mobileHide: true, render: (h) => rowText(h, h.no_surat || "-") },
    { key: "no_nota", header: "Nomor Pembelian", sortable: true, mobileHide: true, render: (h) => rowText(h, h.no_nota || "-") },
    { key: "supplier", header: "Supplier", sortable: true, sortKey: "supplier.nama_supplier", render: (h) => rowText(h, h.supplier?.nama_supplier || "Umum") },
    { key: "produk", header: "Produk", sortable: true, sortKey: "produk.nama_produk", render: (h) => rowText(h, h.produk?.nama_produk || "Produk dihapus") },
    {
      key: "jenis_masuk", header: "Jenis", sortable: true, sortKey: "jenis_masuk", headerClassName: "w-[100px] text-center",
      render: (h) => rowText(h, <div className="flex justify-center">{jenisBadge(h)}</div>),
    },
    {
      key: "suplai", header: "Suplai", headerClassName: "w-[100px] text-center",
      render: (h) => {
        const isUom = h.supplied_qty != null;
        return rowText(h, <span className="text-center text-sm">{isUom ? `${h.supplied_qty} ${h.supplied_unit}` : `${h.jumlah} pcs`}</span>);
      },
    },
    {
      key: "rasio", header: "Rasio", headerClassName: "w-[80px] text-center",
      render: (h) => {
        const isUom = h.supplied_qty != null;
        return rowText(h, <span className="text-center text-sm text-muted-foreground">{isUom ? `1:${h.applied_conversion_ratio}` : "-"}</span>);
      },
    },
    { key: "base_qty", header: "Base Qty", headerClassName: "w-[100px] text-right", render: (h) => rowText(h, <span className="tabular-nums">{h.base_qty_added ?? h.jumlah}</span>) },
    ...(isOwner ? [
      { key: "harga_beli" as const, header: "HPP/Pcs", sortable: true, headerClassName: "w-[120px] text-right", render: (h: StockInHistoryRecord) => rowText(h, <span className="tabular-nums">{formatIDR(h.base_cost_per_piece ?? h.harga_beli)}</span>) },
      { key: "total" as const, header: "Total", sortable: true, className: "pr-6", headerClassName: "w-[140px] text-right pr-6", render: (h: StockInHistoryRecord) => rowText(h, <span className="tabular-nums">{formatIDR(h.total_cost ?? h.total)}</span>) },
    ] : []),
    {
      key: "status", header: "Status", sortable: true, sortKey: "status", headerClassName: "w-[110px] text-center",
      render: (h) => <div className="flex justify-center">{statusBadge(h)}</div>,
    },
    {
      key: "aksi", header: "", headerClassName: "w-[150px] pr-6", className: "pr-6",
      render: (h) => {
        return (
          <div className="flex justify-end gap-1">
            {isOwner && (
              <Tooltip label="Cetak dokumen barang masuk">
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  aria-label="Cetak Dokumen"
                  className="h-8 w-8 rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10"
                >
                  <a
                    href={`/dashboard/inventory/stock-in/print/${h.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Printer className="h-4 w-4" />
                  </a>
                </Button>
              </Tooltip>
            )}
            {!isVoided(h) && (
              <>
                <Tooltip label="Buat ulang: ulangi pembelian ini">
                  <Button
                    asChild
                    variant="ghost"
                    size="icon"
                    aria-label="Buat Ulang (Ulangi Pembelian)"
                    className="h-8 w-8 rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10"
                  >
                    <a href={`/dashboard/inventory/stock-in?reorder=${h.id}`}>
                      <Repeat className="h-4 w-4" />
                    </a>
                  </Button>
                </Tooltip>
                {isOwner && (
                  <Tooltip label="Edit data barang masuk">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Edit"
                      className="h-8 w-8 rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10"
                      disabled={isPending}
                      onClick={() => handleOpenEdit(h)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </Tooltip>
                )}
                {canVoid && (
                  <Tooltip label="Batalkan barang masuk">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Batalkan"
                      className="h-8 w-8 rounded-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                      disabled={isPending}
                      onClick={() => handleOpenVoid(h)}
                    >
                      <Ban className="h-4 w-4" />
                    </Button>
                  </Tooltip>
                )}
              </>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <>
      {notice && (
        <div className="flex items-start gap-2 text-sm bg-primary/10 border border-primary/20 rounded-lg p-3">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="flex-1">{notice}</span>
          <button
            type="button"
            aria-label="Tutup pemberitahuan"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setNotice(null)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <DataTable
        data={table.paginatedData}
        total={table.total}
        columns={columns}
        rowKey={(h) => h.id}
        search={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Cari produk / Nota Supplier / Nomor Pembelian..."
        sortConfig={table.sortConfig}
        onSort={table.handleSort}
        currentPage={table.currentPage}
        onPageChange={table.setCurrentPage}
        itemsPerPage={table.itemsPerPage}
        onItemsPerPageChange={table.setItemsPerPage}
        filters={filters}
        errorBanner={error}
        actions={[
          { label: "Reset", variant: "outline", onClick: () => { setSearchQuery(""); setSupplierFilter("all"); setJenisFilter("all"); setDateFilter({ start: "", end: "" }); } },
          {
            label: "Export",
            customRender: () => (
              <ExportDropdown
                onExportCSV={() => jalankanExport(handleExportCSV)}
                onExportPDF={() => jalankanExport(handleExportPDF)}
                isLoading={isExporting}
                className="flex-1 md:flex-none"
              />
            ),
          },
        ]}
        topContent={
          <div className={`grid grid-cols-1 gap-4 ${isOwner ? 'md:grid-cols-2' : ''}`}>
            {isOwner && (
              <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
                <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">Total Nilai Pembelian</p>
                <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">{formatIDR(totalValue)}</p>
              </div>
            )}
            <div className="bg-muted/30 rounded-xl p-4 border border-border/50">
              <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest mb-1">Jumlah Catatan</p>
              <p className="text-2xl font-light tracking-tight text-foreground tabular-nums">{activeData.length}</p>
            </div>
          </div>
        }
        emptyState={{
          icon: PackagePlus,
          title: "Tidak ada riwayat barang masuk ditemukan",
          description: "Coba gunakan kata kunci pencarian atau filter yang lain.",
        }}
      />

      {/* Edit Dialog */}
      <Dialog open={editTarget !== null} onOpenChange={(open) => { if (!open) setEditTarget(null); }}>
        <DialogContent className="w-[96vw] sm:max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl p-6 sm:p-8 gap-6 text-base">
          <DialogHeader className="gap-2 pr-10">
            <DialogTitle className="text-2xl font-semibold">Edit Barang Masuk</DialogTitle>
            <DialogDescription className="text-base leading-relaxed">
              Ubah data barang masuk. Stok gudang, HPP/AVCO, dan riwayat dihitung ulang otomatis.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-5 py-2 [&_label]:text-base [&_label]:font-medium [&_input]:h-12 [&_input]:text-base [&_select]:h-12 [&_select]:text-base [&_textarea]:text-base">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-supplier">Supplier</Label>
                <select
                  id="edit-supplier"
                  value={editForm.id_supplier}
                  onChange={(e) => setEditForm((f) => ({ ...f, id_supplier: e.target.value }))}
                  disabled={pendingAction === "edit"}
                  className="flex h-9 w-full rounded-[6px] border border-input bg-background px-3 py-1.5 text-sm shadow-xs outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:opacity-50"
                >
                  <option value="">Umum (tanpa supplier)</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={String(s.id)}>{s.nama_supplier}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-produk">Produk <span className="text-destructive">*</span></Label>
                <select
                  id="edit-produk"
                  value={editForm.id_produk}
                  onChange={(e) => setEditForm((f) => ({ ...f, id_produk: e.target.value }))}
                  disabled={pendingAction === "edit"}
                  className="flex h-9 w-full rounded-[6px] border border-input bg-background px-3 py-1.5 text-sm shadow-xs outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:opacity-50"
                >
                  <option value="">Pilih produk</option>
                  {editProductOptions.map((p) => (
                    <option key={p.id} value={String(p.id)}>{p.nama_produk}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-qty">Qty Suplai <span className="text-destructive">*</span></Label>
                <Input
                  id="edit-qty"
                  type="number"
                  min={0}
                  step="any"
                  value={editForm.supplied_qty}
                  onChange={(e) => setEditForm((f) => ({ ...f, supplied_qty: Number(e.target.value) }))}
                  disabled={pendingAction === "edit"}
                  className="tabular-nums"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-unit">Satuan Suplai <span className="text-destructive">*</span></Label>
                <select
                  id="edit-unit"
                  value={editForm.supplied_unit}
                  onChange={(e) => setEditForm((f) => ({ ...f, supplied_unit: e.target.value }))}
                  disabled={pendingAction === "edit"}
                  className="flex h-9 w-full rounded-[6px] border border-input bg-background px-3 py-1.5 text-sm shadow-xs outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:opacity-50"
                >
                  <option value="">Pilih satuan</option>
                  {editUnitOptions.map((nama) => (
                    <option key={nama} value={nama}>{nama}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-total">Total Harga <span className="text-destructive">*</span></Label>
                <RupiahInput
                  id="edit-total"
                  allowDecimal
                  value={editForm.total_cost}
                  onValueChange={(raw) => setEditForm((f) => ({ ...f, total_cost: raw === "" ? 0 : Number(raw) }))}
                  disabled={pendingAction === "edit"}
                  className="tabular-nums font-medium"
                />
              </div>
              <div className="space-y-2">
                <Label>HPP / Pcs (otomatis)</Label>
                <div className="flex h-12 items-center rounded-[6px] border border-border/60 bg-muted/40 px-3 text-base tabular-nums">
                  {editHpp > 0 ? formatIDR(Math.round(editHpp)) : "-"}
                  <span className="ml-auto text-sm text-muted-foreground">
                    {editBaseQty > 0 ? `${editBaseQty} pcs` : "0 pcs"}
                  </span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-tgl">Tanggal Supplier <span className="text-destructive">*</span></Label>
                <Input
                  id="edit-tgl"
                  type="date"
                  value={editForm.tgl_masuk}
                  onChange={(e) => setEditForm((f) => ({ ...f, tgl_masuk: e.target.value }))}
                  disabled={pendingAction === "edit"}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-tgl-nota">Tanggal Beli</Label>
                <Input
                  id="edit-tgl-nota"
                  type="date"
                  value={editForm.tgl_nota}
                  onChange={(e) => setEditForm((f) => ({ ...f, tgl_nota: e.target.value }))}
                  disabled={pendingAction === "edit"}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-tempo">Tanggal Jatuh Tempo</Label>
                <Input
                  id="edit-tempo"
                  type="date"
                  value={editForm.tgl_jatuh_tempo}
                  onChange={(e) => setEditForm((f) => ({ ...f, tgl_jatuh_tempo: e.target.value }))}
                  disabled={pendingAction === "edit"}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-no">Nota Supplier</Label>
                <Input
                  id="edit-no"
                  placeholder="Opsional"
                  value={editForm.no_surat}
                  onChange={(e) => setEditForm((f) => ({ ...f, no_surat: e.target.value }))}
                  disabled={pendingAction === "edit"}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-no-nota">Nomor Pembelian</Label>
                <Input
                  id="edit-no-nota"
                  placeholder="Opsional"
                  value={editForm.no_nota}
                  onChange={(e) => setEditForm((f) => ({ ...f, no_nota: e.target.value }))}
                  disabled={pendingAction === "edit"}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-ket">Keterangan</Label>
              <textarea
                id="edit-ket"
                rows={3}
                placeholder="Opsional"
                value={editForm.keterangan}
                onChange={(e) => setEditForm((f) => ({ ...f, keterangan: e.target.value }))}
                disabled={pendingAction === "edit"}
                className="flex w-full rounded-[6px] border border-input bg-background px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:pointer-events-none disabled:opacity-50"
              />
            </div>
            {error && (
              <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg p-3">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {error}
              </div>
            )}
          </div>
          <DialogFooter className="gap-3 pt-2 [&_button]:h-12 [&_button]:px-8 [&_button]:text-base">
            <Button
              variant="outline"
              className="rounded-full bg-background"
              disabled={pendingAction === "edit"}
              onClick={() => setEditTarget(null)}
            >
              Batal
            </Button>
            <Button
              className="rounded-full"
              disabled={
                pendingAction === "edit" ||
                !editForm.tgl_masuk ||
                !editForm.id_produk ||
                !editForm.supplied_qty ||
                !editForm.supplied_unit
              }
              onClick={handleConfirmEdit}
            >
              {pendingAction === "edit" && (
                <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              )}
              Simpan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Void Modal */}
      <Dialog open={voidTarget !== null} onOpenChange={(open) => { if (!open) setVoidTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Ban className="h-5 w-5 text-destructive" />
              Batalkan Barang Masuk
            </DialogTitle>
            <DialogDescription>
              Apakah Anda yakin membatalkan barang masuk ini? Stok &amp; AVCO akan dikembalikan.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {voidTarget && (
              <div className="bg-muted/30 rounded-xl p-4 border border-border/50 space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Produk</span>
                  <span className="font-medium text-right">{voidTarget.produk?.nama_produk || "Produk dihapus"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Tanggal</span>
                  <span>{formatDate(voidTarget.tgl_masuk)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Total</span>
                  <span className="font-semibold tabular-nums">{formatIDR(voidTarget.total_cost ?? voidTarget.total)}</span>
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="void-alasan">
                Alasan Pembatalan <span className="text-destructive">*</span>
              </Label>
              <textarea
                ref={voidReasonRef}
                id="void-alasan"
                rows={3}
                placeholder="Wajib diisi"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                disabled={pendingAction === "void"}
                className="flex w-full rounded-[6px] border border-input bg-background px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 disabled:pointer-events-none disabled:opacity-50"
              />
              <p className="text-[11px] text-muted-foreground">
                Contoh: salah jumlah, atau stok terlanjur dimasukkan ganda.
              </p>
            </div>
            {error && (
              <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-lg p-3">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {error}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              className="rounded-full px-6 bg-background"
              disabled={pendingAction === "void"}
              onClick={() => setVoidTarget(null)}
            >
              Batal
            </Button>
            <Button
              variant="destructive"
              className="rounded-full px-6"
              disabled={pendingAction === "void"}
              onClick={handleConfirmVoid}
            >
              {pendingAction === "void" && (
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