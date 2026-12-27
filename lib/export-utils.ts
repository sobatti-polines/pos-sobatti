// PENTING — jangan pernah mengembalikan ke static import di file ini.
//
// Modul ini adalah SATU modul bersama yang dipakai ±24 client component di
// dashboard. Saat `jspdf`, `jspdf-autotable`, dan `xlsx` diimpor secara statis,
// webpack menaruh ketiganya di chunk bersama yang ikut diunduh SETIAP KALI
// halaman dibuka — termasuk halaman yang hanya perlu ekspor CSV. Terukur di
// build: ±804 KB (474 KB xlsx + 330 KB jspdf) dimuat di 25 route dashboard.
//
// Karena itu tiap library dimuat dinamis di dalam fungsi yang memakainya, dan
// semua fungsi export menjadi async. Tanda tangan fungsi tidak berubah selain
// mengembalikan Promise.

/**
 * Beri browser kesempatan mengecat ulang (paint) sebelum pekerjaan sinkron
 * berat berjalan — mis. menyusun ribuan baris lalu jsPDF yang memblokir main
 * thread. Tanpa jeda ini spinner "sedang mengekspor" tidak akan pernah
 * terlihat, karena thread sudah diblokir sebelum React sempat menggambar ulang.
 */
export const yieldToPaint = (ms = 30): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const exportToCSV = async (filename: string, headers: string[], data: any[][]) => {
  const { default: Papa } = await import("papaparse");
  const csvData = [headers, ...data];
  const csv = Papa.unparse(csvData);
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.setAttribute("href", url);
  link.setAttribute("download", `${filename}.csv`);
  link.style.visibility = "hidden";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const downloadCSVTemplate = async (filename: string, headers: string[], sampleRows: any[][]) => {
  await exportToCSV(filename, headers, sampleRows);
};

export interface TemplateColumnGuide {
  /** Nama kolom seperti di header sheet data */
  kolom: string;
  /** true = wajib diisi, false = opsional (default) */
  wajib?: boolean;
  /** Penjelasan cara mengisi, dalam Bahasa Indonesia */
  penjelasan: string;
  /** Contoh pengisian (opsional) */
  contoh?: string;
}

export interface ExcelTemplateOptions {
  /** Nama sheet berisi data (default: "Data") */
  sheetName?: string;
  /** Catatan umum pengisian yang ditampilkan di atas tabel penjelasan kolom */
  instructions?: string[];
  /** Tabel penjelasan per kolom di sheet "Petunjuk" */
  columnGuide?: TemplateColumnGuide[];
}

/**
 * Generate & unduh template Excel (.xlsx) dengan header + contoh baris.
 * Kolom otomatis dilebarkan sesuai panjang header, dan (opsional) sheet
 * "Petunjuk" ditambahkan berisi panduan pengisian.
 */
export const downloadExcelTemplate = async (
  filename: string,
  headers: string[],
  sampleRows: (string | number | null)[][],
  options?: ExcelTemplateOptions
) => {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();

  // Sheet data
  const ws = XLSX.utils.aoa_to_sheet([headers, ...sampleRows]);
  ws["!cols"] = headers.map((h) => ({
    wch: Math.max(12, Math.min(30, h.length + 8)),
  }));

  XLSX.utils.book_append_sheet(wb, ws, options?.sheetName ?? "Data");

  // Sheet petunjuk (opsional): catatan umum + tabel penjelasan per kolom
  const hasInstructions = !!(options?.instructions && options.instructions.length > 0);
  const hasGuide = !!(options?.columnGuide && options.columnGuide.length > 0);
  if (hasInstructions || hasGuide) {
    const insRows: (string | number)[][] = [["PANDUAN PENGISIAN TEMPLATE"], []];

    if (hasInstructions) {
      options!.instructions!.forEach((line) => insRows.push([line]));
    }

    if (hasGuide) {
      if (hasInstructions) insRows.push([]);
      insRows.push(["TABEL PENJELASAN KOLOM"]);
      insRows.push(["No", "Kolom", "Wajib?", "Penjelasan", "Contoh Pengisian"]);
      options!.columnGuide!.forEach((g, i) => {
        insRows.push([
          i + 1,
          g.kolom,
          g.wajib ? "WAJIB" : "Opsional",
          g.penjelasan,
          g.contoh ?? "",
        ]);
      });
    }

    const insWs = XLSX.utils.aoa_to_sheet(insRows);
    insWs["!cols"] = [{ wch: 5 }, { wch: 30 }, { wch: 10 }, { wch: 95 }, { wch: 32 }];
    XLSX.utils.book_append_sheet(wb, insWs, "Petunjuk");
  }

  XLSX.writeFile(wb, `${filename}.xlsx`);
};

/**
 * Baca file Excel (.xlsx/.xls) menjadi array of rows (object key = header kolom).
 * Nilai sel dikonversi ke string dan di-trim; sel kosong menjadi string kosong.
 */
export const parseExcelToRows = async (file: File): Promise<Record<string, string>[]> => {
  const XLSX = await import("xlsx");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const wb = XLSX.read(data, { type: "array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
          defval: "",
        });
        const rows = json.map((row) => {
          const cleaned: Record<string, string> = {};
          for (const [k, v] of Object.entries(row)) {
            cleaned[k.trim()] = v == null ? "" : String(v).trim();
          }
          return cleaned;
        });
        resolve(rows);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = (e) => reject(e.target?.error ?? new Error("Gagal membaca file"));
    reader.readAsArrayBuffer(file);
  });
};

export interface PDFExportOptions {
  /** Subtitle baris kedua (default: "Generated on: <date> <time>") */
  subtitle?: string;
  /** Footer text di bawah tabel */
  footer?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const exportToPDF = async (filename: string, title: string, headers: string[], data: any[][], options?: PDFExportOptions) => {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF();
  
  doc.setFontSize(14);
  doc.text(title, 14, 15);
  doc.setFontSize(10);
  const subtitle = options?.subtitle ?? `Generated on: ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}`;
  doc.text(subtitle, 14, 22);

  autoTable(doc, {
    head: [headers],
    body: data,
    startY: 28,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [41, 128, 185] },
    didDrawPage() {
      if (options?.footer) {
        const pageHeight = doc.internal.pageSize.getHeight();
        doc.setFontSize(8);
        doc.setTextColor(100, 100, 100);
        doc.text(options.footer, 14, pageHeight - 10);
      }
    },
  });

  doc.save(`${filename}.pdf`);
};

export interface GroupedPDFGroup {
  /** Judul grup, mis. nama supplier */
  title: string;
  /** Baris data grup */
  rows: string[][];
  /** Label ringkasan, mis. "Total Supplier A" */
  summaryLabel: string;
  /** Nilai ringkasan (sudah diformat) */
  summaryTotal: string;
}

export interface GroupedPDFExportOptions extends PDFExportOptions {
  /** Label total keseluruhan di akhir semua grup */
  grandTotalLabel?: string;
  /** Nilai total keseluruhan (sudah diformat) */
  grandTotal?: string;
  /** Nama kolom yang menerima nilai total (default: "Total Biaya") */
  totalColumnHeader?: string;
  /** Posisi teks judul grup (default: "left") */
  groupHeaderAlign?: "left" | "center";
  /** Lebar kolom per index (mm), sisanya auto */
  columnWidths?: Record<number, number>;
  /** Perataan kolom per index */
  columnAlign?: Record<number, "left" | "center" | "right">;
  /** Orientasi halaman (default: landscape) */
  orientation?: "portrait" | "landscape";
}

/**
 * Export PDF laporan bergaya buku besar: dikelompokkan per grup (mis. supplier),
 * tiap grup punya banner gelap, baris data belang, sub-total, dan total keseluruhan.
 * Default A4 landscape dengan huruf besar dan garis tegas agar mudah dibaca.
 */
export const exportGroupedToPDF = async (
  filename: string,
  title: string,
  headers: string[],
  groups: GroupedPDFGroup[],
  options?: GroupedPDFExportOptions
) => {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const orientation = options?.orientation ?? "landscape";
  const doc = new jsPDF({ orientation, unit: "mm", format: "a4" });
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();
  const mx = 10;

  // Kop laporan
  doc.setFont("helvetica", "bold");
  doc.setFontSize(17);
  doc.setTextColor(20, 42, 74);
  doc.text(title.toUpperCase(), mx, 15);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(65, 70, 80);
  const subtitle = options?.subtitle ?? `Dicetak: ${new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric" })} ${new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}`;
  doc.text(subtitle, pw - mx, 15, { align: "right" });

  doc.setDrawColor(20, 42, 74);
  doc.setLineWidth(0.8);
  doc.line(mx, 20, pw - mx, 20);

  const totalCol = Math.max(0, headers.indexOf(options?.totalColumnHeader ?? "Total Biaya"));
  const colCount = headers.length;
  const align = options?.columnAlign ?? {};

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any[] = [];

  const summaryRow = (label: string, total: string, grand = false) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cells: any[] = [];
    const summaryFill = grand ? [20, 42, 74] : [219, 228, 240];
    const summaryText = grand ? [255, 255, 255] : [18, 30, 48];
    const labelStyle = {
      halign: "right" as const,
      fontStyle: "bold" as const,
      fillColor: summaryFill,
      textColor: summaryText,
      fontSize: grand ? 10.5 : 9.5,
      cellPadding: { top: 2.6, bottom: 2.6, left: 2.5, right: 2.5 },
    };
    const totalStyle = { ...labelStyle };

    if (totalCol > 0) {
      cells.push({ content: label, colSpan: totalCol, styles: labelStyle });
    } else {
      cells.push({ content: label, styles: labelStyle });
    }
    cells.push({ content: total, styles: totalStyle });
    for (let i = totalCol + 1; i < colCount; i++) {
      cells.push({ content: "", styles: { fillColor: summaryFill } });
    }
    return cells;
  };

  groups.forEach((group, groupIdx) => {
    // Jarak kosong antar supplier agar batas kelompok langsung terlihat.
    if (groupIdx > 0) {
      body.push([{
        content: "",
        colSpan: colCount,
        styles: { fillColor: [255, 255, 255], cellPadding: 0, minCellHeight: 3.5, lineWidth: 0 },
      }]);
    }
    body.push([{
      content: group.title.toUpperCase(),
      colSpan: colCount,
      styles: {
        fillColor: [24, 52, 92],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 11,
        halign: options?.groupHeaderAlign ?? "left",
        cellPadding: { top: 3, bottom: 3, left: 3, right: 3 },
        lineColor: [14, 32, 60],
        lineWidth: { top: 0.6, right: 0.2, bottom: 0.2, left: 0.2 },
      },
    }]);
    group.rows.forEach((row, rowIdx) => {
      const rowFill = rowIdx % 2 === 1 ? [240, 244, 249] : [255, 255, 255];
      body.push(row.map((cell, idx) => ({
        content: cell,
        styles: {
          fillColor: rowFill,
          ...(align[idx] ? { halign: align[idx] } : {}),
        },
      })));
    });
    body.push(summaryRow(group.summaryLabel, group.summaryTotal));
  });
  if (options?.grandTotal != null) {
    body.push(summaryRow(options.grandTotalLabel ?? "Total Keseluruhan", options.grandTotal, true));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const columnStyles: Record<number, any> = {};
  for (let i = 0; i < colCount; i++) {
    const w = options?.columnWidths?.[i];
    if (w != null) columnStyles[i] = { cellWidth: w };
  }

  autoTable(doc, {
    head: [headers],
    body,
    startY: 26.5,
    margin: { left: mx, right: mx, top: 26.5, bottom: 15 },
    theme: "grid",
    showHead: "everyPage",
    styles: {
      font: "helvetica",
      fontSize: 9.5,
      cellPadding: { top: 2.2, bottom: 2.2, left: 2.2, right: 2.2 },
      minCellHeight: 7.5,
      valign: "middle",
      textColor: [25, 25, 30],
      overflow: "linebreak",
      lineColor: [178, 186, 196],
      lineWidth: { top: 0.12, right: 0.12, bottom: 0.12, left: 0.12 },
    },
    headStyles: {
      fillColor: [30, 58, 98],
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 9.5,
      minCellHeight: 9,
      lineColor: [18, 38, 68],
      lineWidth: { top: 0.3, right: 0.15, bottom: 0.4, left: 0.15 },
      cellPadding: { top: 2.4, bottom: 2.4, left: 2.2, right: 2.2 },
    },
    columnStyles,
    didDrawPage() {
      // garis atas tabel di tiap halaman
      doc.setDrawColor(20, 42, 74);
      doc.setLineWidth(0.4);
      doc.line(mx, 23.5, pw - mx, 23.5);
    },
  });

  // Footer: teks opsional + nomor halaman
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(75, 80, 90);
    if (options?.footer) doc.text(options.footer, mx, ph - 9);
    doc.text(`Halaman ${page} dari ${totalPages}`, pw - mx, ph - 9, { align: "right" });
  }

  doc.save(`${filename}.pdf`);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const exportToExcel = async (filename: string, headers: string[], data: any[][], sheetName = "Data") => {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...data]);
  ws["!cols"] = headers.map((h) => ({
    wch: Math.max(12, Math.min(30, h.length + 8)),
  }));
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, `${filename}.xlsx`);
};

/* ------------------------------------------------------------------ */
/*  Template PDF Stok Opname — cetak untuk penghitungan fisik          */
/*  A4 Portrait (vertical) — 1 PDF, area dipisah per halaman           */
/* ------------------------------------------------------------------ */

export interface OpnameProduct {
  id: number;
  nama_produk: string;
  stok: number;
  stok_gudang: number;
  barcode?: string | null;
  lokasi?: string | null;
}

export type OpnameGroupBy = "area" | "kategori" | "merk";

const OPNAME_GROUP_LABEL: Record<OpnameGroupBy, { full: string; short: string }> = {
  area: { full: "Area / Lokasi", short: "Area" },
  kategori: { full: "Kategori", short: "Kategori" },
  merk: { full: "Merk", short: "Merk" },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PDFDoc = any;

/**
 * Gambar header formulir (judul + info area) tanpa kop toko.
 * Mengembalikan Y position setelah header selesai (untuk memulai tabel).
 */
function drawKop(
  doc: PDFDoc,
  pw: number,
  mx: number,
  startY: number,
  area: string | null,
  tglOpname: string,
  noSesi: string | undefined,
  areaIndex: number,
  totalAreas: number,
  groupBy: OpnameGroupBy,
  grandTotal?: number
): number {
  const y = startY;
  const contentW = pw - 2 * mx;
  const groupLabel = OPNAME_GROUP_LABEL[groupBy];

  // Judul form
  doc.setFontSize(13);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(30, 30, 30);
  doc.text("FORMULIR STOK OPNAME", mx, y + 5);

  if (totalAreas > 1) {
    doc.setFontSize(8);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(110, 110, 120);
    doc.text(
      `${groupLabel.short} ${areaIndex + 1} dari ${totalAreas}`,
      pw - mx,
      y + 5,
      { align: "right" }
    );
  }

  // Garis pemisah
  const lineY = y + 8;
  doc.setDrawColor(83, 58, 253);
  doc.setLineWidth(0.5);
  doc.line(mx, lineY, mx + contentW, lineY);

  // Info dua kolom
  doc.setFontSize(8.5);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(60, 60, 60);
  const rightX = mx + 105;
  const infoRow1 = lineY + 6;
  const infoRow2 = lineY + 11;
  doc.text(`Tanggal: ${tglOpname}`, mx, infoRow1);
  if (noSesi) doc.text(`No Sesi: ${noSesi}`, mx, infoRow2);
  if (area) {
    const areaLines = doc.splitTextToSize(`${groupLabel.full}: ${area}`, contentW - 105) as string[];
    doc.text(areaLines[0] ?? "", rightX, infoRow1);
    if (areaLines[1]) doc.text(areaLines[1], rightX, infoRow2);
  }

  // Total semua grup: pembaca bisa memverifikasi jumlah footer per grup
  // sama dengan total PDF (footer per grup sering disalahartikan sebagai total).
  if (grandTotal != null) {
    doc.text(`Total keseluruhan: ${grandTotal} produk`, mx, infoRow2 + 5);
    return infoRow2 + 11;
  }

  return infoRow2 + 6;
}

/**
 * Gambar footer (ringkasan + petunjuk + tanda tangan) di akhir tabel.
 */
function drawFooter(
  doc: PDFDoc,
  pw: number,
  mx: number,
  tableEndY: number,
  totalItems: number
) {
  const contentW = pw - 2 * mx;
  const footerY = tableEndY + 4;

  // Garis ringkasan
  doc.setDrawColor(83, 58, 253);
  doc.setLineWidth(0.3);
  doc.line(mx, footerY, mx + contentW, footerY);

  doc.setFontSize(8);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(60, 60, 60);
  doc.text(`Total: ${totalItems} produk`, mx, footerY + 5);
  doc.text(
    `Dicetak: ${new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}`,
    pw - mx,
    footerY + 5,
    { align: "right" }
  );

  // Petunjuk pengisian rapi (poin bernomor)
  const guideTop = footerY + 11;
  doc.setFontSize(7.5);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(60, 60, 70);
  doc.text("Petunjuk Pengisian:", mx, guideTop);

  const guideLines = [
    '1. Isi kolom "Stok Fisik Gudang" dan "Stok Fisik Display" sesuai hasil hitung.',
    '2. Tulis "+" jika stok lebih, "-" jika kurang, dan kosongkan jika sesuai.',
    "3. Tulis keterangan bila ada selisih.",
  ];
  doc.setFontSize(7.2);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(90, 90, 100);
  let guideY = guideTop + 4;
  for (const line of guideLines) {
    const wrapped = doc.splitTextToSize(line, contentW) as string[];
    doc.text(wrapped, mx, guideY);
    guideY += wrapped.length * 3.5 + 1;
  }

  // Tanda tangan (2 kolom, lebar sama)
  const sigW = 55;
  const sigRightX = pw - mx - sigW;
  const sigY = guideY + 2;
  doc.setFontSize(8);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(30, 30, 30);
  doc.text("Dihitung oleh:", mx, sigY);
  doc.text("Diperiksa oleh:", sigRightX, sigY);
  doc.setDrawColor(120, 120, 130);
  doc.setLineWidth(0.25);
  doc.line(mx, sigY + 15, mx + sigW, sigY + 15);
  doc.line(sigRightX, sigY + 15, sigRightX + sigW, sigY + 15);
  doc.setFontSize(7);
  doc.setTextColor(150, 150, 150);
  doc.text("(Nama & Tanda Tangan)", mx, sigY + 19);
  doc.text("(Nama & Tanda Tangan)", sigRightX, sigY + 19);
}

/**
 * Generate & unduh template PDF stok opname — A4 Portrait.
 *
 * - 1 PDF untuk semua area (area berbeda = halaman baru)
 * - Kolom "Stok Fisik" dikosongkan untuk diisi manual
 * - Status: + (lebih), - (kurang), \u2713 (pas)
 * - Menggunakan autoTable untuk text wrap otomatis
 *
 * @param areaProducts  Array of { area, products } — sudah dikelompok per area
 * @param tglOpname     Tanggal opname (format: "24 Agustus 2026")
 * @param noSesi        Nomor sesi opname (opsional)
 */
export async function generateOpnameTemplate(
  areaProducts: { area: string; products: OpnameProduct[] }[],
  tglOpname: string,
  noSesi?: string,
  options?: { groupBy?: OpnameGroupBy }
) {
  if (areaProducts.length === 0) return;
  const groupBy = options?.groupBy ?? "area";

  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pw = doc.internal.pageSize.getWidth();   // 210
  const ph = doc.internal.pageSize.getHeight();   // 297
  const mx = 12;   // margin kiri/kanan
  const mb = 12;   // margin bawah
  const grandTotal = areaProducts.reduce((sum, g) => sum + g.products.length, 0);

  for (let areaIdx = 0; areaIdx < areaProducts.length; areaIdx++) {
    const { area, products } = areaProducts[areaIdx];

    // Halaman baru kecuali halaman pertama
    if (areaIdx > 0) {
      doc.addPage();
    }

    // Header formulir (tanpa kop toko)
    const tableStartY = drawKop(
      doc, pw, mx, 12,
      area, tglOpname, noSesi,
      areaIdx, areaProducts.length,
      groupBy,
      grandTotal
    );

    // AutoTable — text wrap otomatis, row height fleksibel
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tableBody: any[][] = products.map((p, i) => [
      String(i + 1),
      p.nama_produk,
      p.barcode || "-",
      String(p.stok_gudang ?? 0),
      "",  // Fisik Gudang — kosong
      String(p.stok ?? 0),
      "",  // Fisik Display — kosong
      "",  // Status — kosong
      "",  // Keterangan — kosong
    ]);

    autoTable(doc, {
      startY: tableStartY,
      margin: { left: mx, right: mx },
      head: [[
        "No",
        "Nama Produk",
        "Barcode",
        "Stok\nSistem\nGudang",
        "Stok\nFisik\nGudang",
        "Stok\nSistem\nDisplay",
        "Stok\nFisik\nDisplay",
        "Status\n(+ / -)",
        "Keterangan",
      ]],
      body: tableBody,
      theme: "grid",
      styles: {
        fontSize: 8,
        cellPadding: 2,
        minCellHeight: 8,
        valign: "middle",
        overflow: "linebreak",
        font: "helvetica",
        textColor: [30, 30, 30],
        lineColor: [200, 200, 215],
        lineWidth: 0.2,
      },
      headStyles: {
        fillColor: [240, 240, 255],
        textColor: [40, 40, 60],
        fontStyle: "bold",
        fontSize: 7,
        halign: "center",
        valign: "middle",
        cellPadding: 2,
        minCellHeight: 13,
        lineColor: [83, 58, 253],
        lineWidth: 0.4,
      },
      columnStyles: {
        0:  {
          halign: "center",
          cellWidth: 8,
          fontSize: 6,
          cellPadding: { top: 2, bottom: 2, left: 0.5, right: 0.5 },
        },                                           // No
        1:  { halign: "left",   cellWidth: 50 },     // Nama Produk
        2:  { halign: "left",   cellWidth: 19 },     // Barcode
        3:  { halign: "center", cellWidth: 16 },     // Stok Sistem Gudang
        4:  { halign: "center", cellWidth: 16 },     // Stok Fisik Gudang
        5:  { halign: "center", cellWidth: 16 },     // Stok Sistem Display
        6:  { halign: "center", cellWidth: 16 },     // Stok Fisik Display
        7:  { halign: "center", cellWidth: 18 },     // Status
        8:  { halign: "left",   cellWidth: 27 },     // Keterangan
      },
      didParseCell(data) {
        // Baris ganjil warna beda
        if (data.section === "body" && data.row.index % 2 === 0) {
          data.cell.styles.fillColor = [248, 248, 255];
        }
      },
    });

    // Draw footer setelah tabel; pindah halaman jika tidak cukup ruang
    const tableEndY = (doc as PDFDoc).lastAutoTable?.finalY ?? tableStartY + 50;
    let footerBaseY = tableEndY;
    if (footerBaseY + 56 > ph - mb) {
      doc.addPage();
      footerBaseY = 8;
    }
    drawFooter(doc, pw, mx, footerBaseY, products.length);
  }

  // Download 1 file
  const filename = noSesi
    ? `Template_Stok_Opname_${noSesi}.pdf`
    : `Template_Stok_Opname_${new Date().toISOString().split("T")[0]}.pdf`;
  doc.save(filename);
}
