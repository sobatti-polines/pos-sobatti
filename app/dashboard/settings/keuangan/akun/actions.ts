"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity-log";
import { canViewFinancials } from "@/lib/roles";
import {
  DAFTAR_AKUN,
  type KelompokAkun,
  type SaldoNormal,
} from "@/lib/akun";

export interface AkunMasterRow {
  kode: string;
  nama: string;
  kelompok: KelompokAkun;
  saldo_normal: SaldoNormal;
  urutan: number;
  keterangan: string | null;
  aktif: boolean;
}

export interface AkunMasterData {
  items: AkunMasterRow[];
  migrasi_belum_ada: boolean;
}

const KELOMPOK_VALID: KelompokAkun[] = [
  "ASET_LANCAR",
  "ASET_TETAP",
  "KEWAJIBAN_LANCAR",
  "KEWAJIBAN_JANGKA_PANJANG",
  "EKUITAS",
  "PENDAPATAN",
  "HPP",
  "BEBAN",
  "LAINNYA",
];

/** Kode akun tidak bisa diubah saat edit karena dipakai sebagai identitas akun. */

function pesanErrorMigrasi(message: string) {
  if (
    message.includes("Could not find the table") ||
    message.includes("does not exist") ||
    message.includes("schema cache")
  ) {
    return "Tabel akun belum tersedia. Jalankan migration 20261225090000_akun_coa.sql terlebih dahulu.";
  }
  return null;
}

async function getKeuanganUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      supabase,
      pengguna: null,
      error: "Sesi Anda telah berakhir. Silakan masuk kembali.",
    };
  }

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level")
    .eq("username", user.email?.split("@")[0])
    .single();

  if (!pengguna || !canViewFinancials(pengguna.level)) {
    return {
      supabase,
      pengguna: null,
      error: "Akses ditolak — hanya Admin Keuangan/OWNER",
    };
  }
  return { supabase, pengguna, error: null };
}

function revalidateAkun() {
  revalidatePath("/dashboard/settings/keuangan/akun");
  revalidatePath("/dashboard/settings/keuangan");
  revalidatePath("/dashboard/laporan/jurnal");
}

export async function loadAkunList(): Promise<
  { data: AkunMasterData } | { error: string }
> {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const { data, error: loadError } = await supabase
    .from("akun")
    .select("kode, nama, kelompok, saldo_normal, urutan, keterangan, aktif")
    .order("urutan", { ascending: true })
    .order("kode", { ascending: true });

  if (loadError) {
    const msg = `${loadError.message || ""} ${loadError.code || ""}`;
    if (pesanErrorMigrasi(msg)) {
      return {
        data: {
          items: DAFTAR_AKUN.map((a) => ({
            ...a,
            keterangan: a.keterangan ?? null,
            aktif: true,
          })),
          migrasi_belum_ada: true,
        },
      };
    }
    console.error("loadAkunList error:", loadError);
    return { error: "Gagal memuat Daftar Akun." };
  }

  return {
    data: {
      items: (data ?? []) as AkunMasterRow[],
      migrasi_belum_ada: false,
    },
  };
}

export async function saveAkun(params: {
  kode_lama?: string | null;
  kode: string;
  nama: string;
  kelompok: string;
  saldo_normal: string;
  keterangan?: string;
}) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const kode = String(params.kode || "").trim().toUpperCase();
  const nama = String(params.nama || "").trim();
  const kelompok = String(params.kelompok || "").trim() as KelompokAkun;
  const saldoNormal = String(params.saldo_normal || "").trim() as SaldoNormal;
  const keterangan = params.keterangan?.trim() || null;
  const kodeLama = params.kode_lama ? params.kode_lama.trim().toUpperCase() : null;

  if (!/^[0-9A-Z]{3,10}$/.test(kode)) {
    return { error: "Kode akun harus 3-10 karakter, hanya angka dan huruf." };
  }
  if (!nama) return { error: "Nama akun wajib diisi." };
  if (nama.length > 120) return { error: "Nama akun maksimal 120 karakter." };
  if (!KELOMPOK_VALID.includes(kelompok)) {
    return { error: "Kelompok akun tidak valid." };
  }
  if (saldoNormal !== "DEBIT" && saldoNormal !== "KREDIT") {
    return { error: "Saldo normal harus Debit atau Kredit." };
  }

  if (kodeLama) {
    // ── Ubah akun ──────────────────────────────────────────────────────────
    const { data: existing, error: existingError } = await supabase
      .from("akun")
      .select("kode, nama, kelompok, saldo_normal")
      .eq("kode", kodeLama)
      .maybeSingle();

    if (existingError) {
      return {
        error:
          pesanErrorMigrasi(existingError.message) ||
          "Gagal memuat data akun.",
      };
    }
    if (!existing) return { error: "Akun tidak ditemukan." };

    const payload = {
      nama,
      kelompok,
      saldo_normal: saldoNormal,
      keterangan,
      updated_at: new Date().toISOString(),
    };

    const { error: updateError } = await supabase
      .from("akun")
      .update(payload)
      .eq("kode", kodeLama);

    if (updateError) {
      console.error("saveAkun update error:", updateError);
      return {
        error:
          pesanErrorMigrasi(updateError.message) || "Gagal menyimpan akun.",
      };
    }

    await logActivity(supabase, {
      aksi: "UPDATE",
      entitas: "akun",
      deskripsi: `Ubah akun ${kodeLama} - ${nama}`,
      data_baru: { kode: kodeLama, ...payload },
    });

    revalidateAkun();
    return { success: true };
  }

  // ── Tambah akun baru ───────────────────────────────────────────────────────
  const { data: duplikat, error: cekError } = await supabase
    .from("akun")
    .select("kode")
    .eq("kode", kode)
    .maybeSingle();

  if (cekError) {
    return {
      error:
        pesanErrorMigrasi(cekError.message) || "Gagal memeriksa kode akun.",
    };
  }
  if (duplikat) {
    return { error: `Kode akun ${kode} sudah dipakai. Gunakan kode lain.` };
  }

  const { data: terakhir } = await supabase
    .from("akun")
    .select("urutan")
    .order("urutan", { ascending: false })
    .limit(1)
    .maybeSingle();
  const urutanBaru = Number(terakhir?.urutan || 0) + 10;

  const payload = {
    kode,
    nama,
    kelompok,
    saldo_normal: saldoNormal,
    urutan: urutanBaru,
    keterangan,
    aktif: true,
  };

  const { error: insertError } = await supabase.from("akun").insert(payload);
  if (insertError) {
    console.error("saveAkun insert error:", insertError);
    return {
      error: pesanErrorMigrasi(insertError.message) || "Gagal menyimpan akun.",
    };
  }

  await logActivity(supabase, {
    aksi: "CREATE",
    entitas: "akun",
    deskripsi: `Tambah akun ${kode} - ${nama}`,
    data_baru: payload,
  });

  revalidateAkun();
  return { success: true };
}

export async function deleteAkun(kodeInput: string) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const kode = String(kodeInput || "").trim().toUpperCase();
  if (!kode) return { error: "Kode akun tidak valid." };

  const { data: existing } = await supabase
    .from("akun")
    .select("kode, nama")
    .eq("kode", kode)
    .maybeSingle();
  if (!existing) return { error: "Akun tidak ditemukan." };

  const { error: deleteError } = await supabase
    .from("akun")
    .delete()
    .eq("kode", kode);

  if (deleteError) {
    console.error("deleteAkun error:", deleteError);
    return {
      error:
        pesanErrorMigrasi(deleteError.message) || "Gagal menghapus akun.",
    };
  }

  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "akun",
    deskripsi: `Hapus akun ${kode} - ${existing.nama}`,
  });

  revalidateAkun();
  return { success: true };
}
