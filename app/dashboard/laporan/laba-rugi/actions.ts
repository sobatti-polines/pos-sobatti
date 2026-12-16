"use server";

import { createClient } from "@/lib/supabase/server";
import { generateLabaRugi } from "@/lib/laporan-keuangan";
import { canViewFinancials } from "@/lib/roles";

export async function fetchLabaRugi(bulan: number, tahun: number) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }

  const role = user.user_metadata?.role;
  if (!canViewFinancials(role)) {
    return { error: "Anda tidak memiliki akses untuk melihat laporan laba rugi." };
  }

  if (
    !Number.isInteger(bulan) ||
    bulan < 1 ||
    bulan > 12 ||
    !Number.isInteger(tahun) ||
    tahun < 2000 ||
    tahun > 2100
  ) {
    return { error: "Periode laporan tidak valid." };
  }

  const bulanStr = String(bulan).padStart(2, "0");
  const lastDay = new Date(tahun, bulan, 0).getDate();
  const startDate = `${tahun}-${bulanStr}-01`;
  const endDate = `${tahun}-${bulanStr}-${String(lastDay).padStart(2, "0")}`;

  try {
    const data = await generateLabaRugi(supabase, startDate, endDate);
    return { data };
  } catch (err) {
    console.error("fetchLabaRugi error:", err);
    if (
      err instanceof Error &&
      err.message === "Terjadi kesalahan saat mengambil data penjualan"
    ) {
      return {
        error: "Gagal mengambil data penjualan. Silakan coba lagi.",
      };
    }
    return {
      error: "Gagal menghasilkan laporan Laba Rugi. Silakan coba lagi.",
    };
  }
}
