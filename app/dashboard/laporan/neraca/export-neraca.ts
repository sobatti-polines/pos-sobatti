import type { NeracaReport } from "@/lib/neraca";
import {
  exportToCSV,
  exportToExcel,
  exportToPDF,
} from "@/lib/export-utils";
import { format } from "date-fns";
import { id as localeId } from "date-fns/locale";

export const NERACA_HEADERS = ["Keterangan", "Jumlah (Rp)"];

export type NeracaRowKind = "group" | "item" | "subtotal" | "total";

export interface NeracaExportRow {
  keterangan: string;
  jumlah: number;
  kind: NeracaRowKind;
}

export function buildRowsNeraca(data: NeracaReport): NeracaExportRow[] {
  const rows: NeracaExportRow[] = [];
  const push = (keterangan: string, jumlah: number, kind: NeracaRowKind) =>
    rows.push({ keterangan, jumlah, kind });

  push("AKTIVA", 0, "group");
  push("Aktiva Lancar", 0, "group");
  for (const b of data.aset.lancar.baris) push(b.label, b.jumlah, "item");
  push("Jumlah Aktiva Lancar", data.aset.lancar.total, "subtotal");

  push("Aktiva Tetap", 0, "group");
  for (const b of data.aset.tetap.baris) push(b.label, b.jumlah, "item");
  push("Jumlah Aktiva Tetap", data.aset.tetap.total, "subtotal");
  push("JUMLAH AKTIVA", data.aset.total_aset, "total");

  push("PASIVA", 0, "group");
  push("Hutang Lancar", 0, "group");
  for (const b of data.kewajiban.lancar.baris) push(b.label, b.jumlah, "item");
  push("Jumlah Hutang Lancar", data.kewajiban.lancar.total, "subtotal");

  push("Hutang Jangka Panjang", 0, "group");
  for (const b of data.kewajiban.jangka_panjang.baris) {
    push(b.label, b.jumlah, "item");
  }
  push(
    "Jumlah Hutang Jangka Panjang",
    data.kewajiban.jangka_panjang.total,
    "subtotal"
  );

  push("Modal", 0, "group");
  for (const b of data.modal.baris) push(b.label, b.jumlah, "item");
  push("Jumlah Modal", data.modal.total, "subtotal");
  push("JUMLAH PASIVA", data.total_pasiva, "total");
  push("Selisih (harus Rp 0)", data.selisih, "total");

  if (data.diagnosa.penyebab.length > 0 || !data.seimbang) {
    push("DIAGNOSA SELISIH", 0, "group");
    for (const p of data.diagnosa.penyebab) {
      push(p.label, p.jumlah, "item");
    }
    push(
      "Belum teridentifikasi",
      data.diagnosa.belum_teridentifikasi,
      "subtotal"
    );
  }

  return rows;
}

function formatIDR(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(n);
}

function tanggalLabel(tanggal: string) {
  return format(new Date(`${tanggal}T00:00:00`), "dd MMMM yyyy", {
    locale: localeId,
  });
}

function fileBase(data: NeracaReport) {
  return `neraca-${data.tanggal}`;
}

export async function exportNeracaCSV(data: NeracaReport) {
  const rows = buildRowsNeraca(data).map((r) => [
    r.keterangan,
    r.kind === "group" ? "" : r.jumlah,
  ]);
  await exportToCSV(fileBase(data), NERACA_HEADERS, rows);
}

export async function exportNeracaExcel(data: NeracaReport) {
  const rows = buildRowsNeraca(data).map((r) => [
    r.keterangan,
    r.kind === "group" ? "" : r.jumlah,
  ]);
  await exportToExcel(
    fileBase(data),
    NERACA_HEADERS,
    rows,
    `Neraca ${tanggalLabel(data.tanggal)}`
  );
}

export async function exportNeracaPDF(data: NeracaReport, storeName: string) {
  const rows = buildRowsNeraca(data).map((r) => [
    r.keterangan,
    r.kind === "group" ? "" : formatIDR(r.jumlah),
  ]);
  await exportToPDF(
    fileBase(data),
    `Neraca - ${storeName || "Putra Logam Kencana"}`,
    NERACA_HEADERS,
    rows,
    {
      subtitle: `Per Tanggal: ${tanggalLabel(data.tanggal)}`,
      footer: `Dicetak dari POS ${storeName || "Putra Logam Kencana"}`,
    }
  );
}
