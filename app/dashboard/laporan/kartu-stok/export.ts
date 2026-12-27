import type { KartuStokResult } from "@/lib/kartu-stok";
import { exportToCSV, exportToExcel, yieldToPaint } from "@/lib/export-utils";

export const KARTU_STOK_HEADERS = [
  "No",
  "Nota",
  "Tanggal",
  "Jenis",
  "Keterangan",
  "Pelanggan/Supplier",
  "Jml",
  "Gudang",
  "Display",
  "HPP Sebelum",
  "HPP Sesudah",
  "Saldo",
];

function fileBase(data: KartuStokResult) {
  const sku = data.produk.sku?.trim() || String(data.produk.id);
  return `Kartu-Stok-${sku.replace(/[^A-Za-z0-9._-]+/g, "-")}-${data.periode.start}-${data.periode.end}`;
}

export function formatTanggal(d: string): string {
  if (!d) return "-";
  const [y, m, day] = d.split("-");
  return `${day}-${m}-${y}`;
}

export function formatQty(n: number): string {
  return new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(Number(n || 0));
}

export function formatQtySigned(qty: number, arah: "MASUK" | "KELUAR" | "PINDAH"): string {
  const teks = formatQty(Math.abs(qty));
  if (arah === "MASUK") return `+${teks}`;
  if (arah === "KELUAR") return `−${teks}`;
  return teks;
}

export function formatHpp(n: number | null | undefined): string {
  if (n == null) return "—";
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(n);
}

function barisExport(data: KartuStokResult) {
  return data.baris.map((b) => [
    b.no,
    b.no_dokumen,
    b.tanggal,
    b.jenis,
    b.keterangan,
    b.pelanggan_supplier ?? "",
    b.qty,
    b.saldo_gudang,
    b.saldo_display,
    b.hpp_sebelum ?? "",
    b.hpp_sesudah ?? "",
    b.saldo_total,
  ]);
}

export async function exportKartuStokCSV(data: KartuStokResult) {
  await exportToCSV(fileBase(data), KARTU_STOK_HEADERS, barisExport(data));
}

export async function exportKartuStokExcel(data: KartuStokResult) {
  const nama = data.produk.sku ? `${data.produk.sku} - ${data.produk.nama}` : data.produk.nama;
  await exportToExcel(
    fileBase(data),
    KARTU_STOK_HEADERS,
    barisExport(data),
    `Kartu Stok ${nama}`.slice(0, 31)
  );
}

export async function exportKartuStokPDF(
  data: KartuStokResult,
  storeName: string
) {
  await yieldToPaint();
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);

  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();
  const mx = 10;

  // Kop laporan
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(20, 20, 20);
  doc.text("LAPORAN KARTU STOCK", mx, 12);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(storeName || "CV. PUTRA LOGAM KENCANA", mx, 17);
  doc.text(
    `Periode : ${formatTanggal(data.periode.start)} s/d ${formatTanggal(data.periode.end)}`,
    mx,
    21.5
  );

  // Judul produk
  const judulProduk = `${data.produk.sku ? `${data.produk.sku} - ` : ""}${data.produk.nama}`;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text(judulProduk, mx, 28);
  if (data.produk.satuan) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text(`Satuan: ${data.produk.satuan}`, pw - mx, 28, { align: "right" });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any[] = data.baris.map((b) => {
    const hpp =
      b.hpp_sebelum == null && b.hpp_sesudah == null
        ? "—"
        : b.hpp_sesudah == null || b.hpp_sesudah === b.hpp_sebelum
          ? formatHpp(b.hpp_sebelum)
          : `${formatHpp(b.hpp_sebelum)}\n${formatHpp(b.hpp_sesudah)}`;
    const saldo = (n: number) => (n < 0 ? "—" : formatQty(n));
    return [
      String(b.no),
      `${b.no_dokumen}\n${formatTanggal(b.tanggal)}`,
      `${b.jenis}\n${b.keterangan}${b.pelanggan_supplier ? " ->" : ""}`,
      formatQtySigned(b.qty, b.arah),
      saldo(b.saldo_gudang),
      saldo(b.saldo_display),
      hpp,
    ];
  });

  // Baris penutup
  body.push([
    { content: "Total Mutasi", colSpan: 3, styles: { halign: "right", fontStyle: "bold" } },
    { content: `+${formatQty(data.total_masuk)} / −${formatQty(data.total_keluar)} = ${formatQty(data.total_bersih)}`, colSpan: 1, styles: { halign: "center", fontStyle: "bold" } },
    { content: `Saldo Akhir: Gudang ${formatQty(data.saldo_akhir.gudang)} | Display ${formatQty(data.saldo_akhir.display)} | Total ${formatQty(data.saldo_akhir.total)}`, colSpan: 3, styles: { halign: "right", fontStyle: "bold" } },
  ]);

  autoTable(doc, {
    head: [
      [
        { content: "No", rowSpan: 2 },
        { content: "Nota/Tgl", rowSpan: 2 },
        { content: "Keterangan", rowSpan: 2 },
        { content: "Quantity", colSpan: 3, styles: { halign: "center" } },
        { content: "Hpp", rowSpan: 2 },
      ],
      ["Jml", "Gudang", "Display"],
    ],
    body,
    startY: 31,
    margin: { left: mx, right: mx, top: 31, bottom: 12 },
    theme: "grid",
    showHead: "everyPage",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: { top: 1.5, bottom: 1.5, left: 1.8, right: 1.8 },
      valign: "middle",
      textColor: [30, 30, 30],
      lineColor: [180, 185, 190],
      lineWidth: 0.15,
    },
    headStyles: {
      fillColor: [240, 242, 245],
      textColor: [20, 20, 20],
      fontStyle: "bold",
      fontSize: 7.5,
      halign: "center",
    },
    columnStyles: {
      0: { cellWidth: 9, halign: "center" },
      1: { cellWidth: 40 },
      2: { cellWidth: 82 },
      3: { cellWidth: 22, halign: "right" },
      4: { cellWidth: 24, halign: "right" },
      5: { cellWidth: 24, halign: "right" },
      6: { cellWidth: 24, halign: "right" },
    },
  });

  // Catatan kaki
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let y = ((doc as any).lastAutoTable?.finalY ?? 40) + 6;
  if (data.catatan.length > 0) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7);
    doc.setTextColor(90, 90, 95);
    for (const c of data.catatan) {
      const lines = doc.splitTextToSize(`- ${c}`, pw - mx * 2);
      if (y + lines.length * 3.5 > ph - 12) {
        doc.addPage();
        y = 14;
      }
      doc.text(lines, mx, y);
      y += lines.length * 3.5 + 1;
    }
  }

  // Nomor halaman
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(110, 110, 115);
    doc.text(`Hal ${page} dari ${totalPages}`, pw - mx, ph - 6, { align: "right" });
  }

  doc.save(`${fileBase(data)}.pdf`);
}
