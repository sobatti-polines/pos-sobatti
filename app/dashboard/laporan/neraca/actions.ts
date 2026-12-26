"use server";

import { createClient } from "@/lib/supabase/server";
import { generateNeraca, getNeracaDetail } from "@/lib/neraca";
import { canViewFinancials } from "@/lib/roles";

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

export async function fetchNeraca(date: string) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };

  const role = user.user_metadata?.role;
  if (!canViewFinancials(role)) {
    return { error: "Anda tidak memiliki akses untuk melihat laporan neraca." };
  }

  if (!POLA_TANGGAL.test(date)) {
    return { error: "Tanggal laporan tidak valid." };
  }

  try {
    const data = await generateNeraca(supabase, date);
    return { data };
  } catch (err: unknown) {
    console.error("fetchNeraca error:", err);
    return { error: "Gagal menghasilkan laporan Neraca. Silakan coba lagi." };
  }
}

export async function fetchNeracaDetail(kode: string, date: string) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };

  const role = user.user_metadata?.role;
  if (!canViewFinancials(role)) {
    return { error: "Anda tidak memiliki akses untuk melihat rincian neraca." };
  }

  if (!POLA_TANGGAL.test(date) || !kode || kode.length > 80) {
    return { error: "Permintaan rincian tidak valid." };
  }

  try {
    const data = await getNeracaDetail(supabase, kode, date);
    if (!data) return { error: "Rincian akun tidak ditemukan." };
    return { data };
  } catch (err: unknown) {
    console.error("fetchNeracaDetail error:", err);
    return { error: "Gagal memuat rincian akun. Silakan coba lagi." };
  }
}
