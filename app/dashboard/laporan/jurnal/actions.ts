"use server";

import { createClient } from "@/lib/supabase/server";
import { canViewFinancials } from "@/lib/roles";
import { getBukuJurnal } from "@/lib/buku-jurnal";
import { getUjiSilang } from "@/lib/uji-silang";

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

export async function fetchBukuJurnal(start: string, end: string) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }

  if (!canViewFinancials(user.user_metadata?.role)) {
    return { error: "Anda tidak memiliki akses untuk melihat Buku Jurnal." };
  }

  if (!POLA_TANGGAL.test(start) || !POLA_TANGGAL.test(end)) {
    return { error: "Tanggal tidak valid." };
  }
  if (start > end) {
    return { error: "Tanggal mulai tidak boleh lebih besar dari tanggal akhir." };
  }

  try {
    const data = await getBukuJurnal(supabase, start, end);
    return { data };
  } catch (err: unknown) {
    console.error("fetchBukuJurnal error:", err);
    return { error: "Gagal memuat Buku Jurnal. Silakan coba lagi." };
  }
}

export async function fetchUjiSilang(tanggal: string) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }

  if (!canViewFinancials(user.user_metadata?.role)) {
    return { error: "Anda tidak memiliki akses untuk melihat uji silang." };
  }

  if (!POLA_TANGGAL.test(tanggal)) {
    return { error: "Tanggal uji silang tidak valid." };
  }

  try {
    const data = await getUjiSilang(supabase, tanggal);
    return { data };
  } catch (err: unknown) {
    console.error("fetchUjiSilang error:", err);
    return { error: "Gagal menjalankan uji silang. Silakan coba lagi." };
  }
}
