"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity-log";
import { canViewFinancials } from "@/lib/roles";

export interface SaldoAwalRow {
  id: string;
  tanggal: string;
  kode_akun: string;
  nama_akun: string | null;
  kelompok: string;
  saldo: number;
  catatan: string | null;
}

export interface AsetTetapRow {
  id: string;
  nama_aset: string;
  kategori: string;
  tanggal_perolehan: string | null;
  nilai_perolehan: number;
  umur_ekonomis_tahun: number | null;
  nilai_residu: number;
  akumulasi_penyusutan: number;
  catatan: string | null;
}

export interface KewajibanRow {
  id: string;
  nama: string;
  jenis: string;
  kelompok: string;
  tanggal: string | null;
  saldo: number;
  jatuh_tempo: string | null;
  catatan: string | null;
}

export interface SaldoAwalData {
  saldo_awal: SaldoAwalRow[];
  aset_tetap: AsetTetapRow[];
  kewajiban: KewajibanRow[];
  migrasi_belum_ada: boolean;
}

const AKUN_MANUAL: Record<
  string,
  { nama: string; kelompok: string }
> = {
  PIUTANG_LAIN: { nama: "Piutang Lain-Lain", kelompok: "ASET_LANCAR" },
  PAJAK_DIBAYAR_DIMUKA: {
    nama: "Pajak Dibayar Dimuka",
    kelompok: "ASET_LANCAR",
  },
  BIAYA_DIBAYAR_DIMUKA: {
    nama: "Biaya Dibayar Dimuka",
    kelompok: "ASET_LANCAR",
  },
};

const KATEGORI_ASET = ["TANAH", "BANGUNAN", "PERLENGKAPAN", "KENDARAAN"];
const JENIS_KEWAJIBAN = ["BANK", "USAHA", "PAJAK", "LAINNYA"];
const KELOMPOK_KEWAJIBAN = ["LANCAR", "JANGKA_PANJANG"];

function polaTanggal(v: string | null | undefined) {
  if (!v) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

function pesanErrorMigrasi(message: string) {
  if (
    message.includes("Could not find the table") ||
    message.includes("does not exist") ||
    message.includes("schema cache")
  ) {
    return "Tabel Saldo Awal belum tersedia. Jalankan migration 20261224090100_neraca_saldo_awal.sql terlebih dahulu.";
  }
  return null;
}

async function getKeuanganUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { supabase, pengguna: null, error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level")
    .eq("username", user.email?.split("@")[0])
    .single();

  if (!pengguna || !canViewFinancials(pengguna.level)) {
    return { supabase, pengguna: null, error: "Akses ditolak — hanya Admin Keuangan/OWNER" };
  }
  return { supabase, pengguna, error: null };
}

function revalidateKeuangan() {
  revalidatePath("/dashboard/settings/keuangan");
  revalidatePath("/dashboard/settings/keuangan/saldo-awal");
  revalidatePath("/dashboard/laporan/neraca");
}

export async function loadSaldoAwalData(): Promise<
  { data: SaldoAwalData } | { error: string }
> {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const [saldoRes, asetRes, kewajibanRes] = await Promise.all([
    supabase
      .from("saldo_awal_akun")
      .select("id, tanggal, kode_akun, nama_akun, kelompok, saldo, catatan")
      .order("kode_akun", { ascending: true }),
    supabase
      .from("aset_tetap")
      .select(
        "id, nama_aset, kategori, tanggal_perolehan, nilai_perolehan, umur_ekonomis_tahun, nilai_residu, akumulasi_penyusutan, catatan"
      )
      .order("kategori", { ascending: true })
      .order("nama_aset", { ascending: true }),
    supabase
      .from("kewajiban")
      .select("id, nama, jenis, kelompok, tanggal, saldo, jatuh_tempo, catatan")
      .order("kelompok", { ascending: true })
      .order("nama", { ascending: true }),
  ]);

  const errors = [saldoRes.error, asetRes.error, kewajibanRes.error].filter(Boolean);
  const migrasiBelumAda = errors.some((e) => {
    const msg = `${e?.message || ""} ${e?.code || ""}`;
    return (
      msg.includes("Could not find the table") ||
      msg.includes("does not exist") ||
      msg.includes("schema cache") ||
      e?.code === "PGRST205"
    );
  });
  if (errors.length > 0 && !migrasiBelumAda) {
    console.error("loadSaldoAwalData error:", errors);
    return { error: "Gagal memuat data Saldo Awal." };
  }

  return {
    data: {
      saldo_awal: (saldoRes.data ?? []) as SaldoAwalRow[],
      aset_tetap: (asetRes.data ?? []) as AsetTetapRow[],
      kewajiban: (kewajibanRes.data ?? []) as KewajibanRow[],
      migrasi_belum_ada: migrasiBelumAda,
    },
  };
}

export async function saveSaldoAwalAkun(params: {
  kode_akun: string;
  tanggal: string;
  saldo: number;
  catatan?: string;
}) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const akun = AKUN_MANUAL[params.kode_akun];
  if (!akun) return { error: "Akun saldo awal tidak dikenal." };
  const tanggal = polaTanggal(params.tanggal);
  if (!tanggal) return { error: "Tanggal saldo awal tidak valid." };
  if (!Number.isFinite(params.saldo) || params.saldo < 0) {
    return { error: "Saldo awal harus berupa angka 0 atau lebih." };
  }

  const payload = {
    tanggal,
    kode_akun: params.kode_akun,
    nama_akun: akun.nama,
    kelompok: akun.kelompok,
    saldo: params.saldo,
    catatan: params.catatan?.trim() || null,
    updated_at: new Date().toISOString(),
  };

  const { data: existing } = await supabase
    .from("saldo_awal_akun")
    .select("id")
    .eq("kode_akun", params.kode_akun)
    .maybeSingle();

  if (existing) {
    const { error: updateError } = await supabase
      .from("saldo_awal_akun")
      .update(payload)
      .eq("id", existing.id);
    if (updateError) {
      console.error("saveSaldoAwalAkun update error:", updateError);
      return {
        error:
          pesanErrorMigrasi(updateError.message) ||
          "Gagal menyimpan saldo awal.",
      };
    }
  } else {
    const { error: insertError } = await supabase
      .from("saldo_awal_akun")
      .insert(payload);
    if (insertError) {
      console.error("saveSaldoAwalAkun insert error:", insertError);
      return {
        error:
          pesanErrorMigrasi(insertError.message) ||
          "Gagal menyimpan saldo awal.",
      };
    }
  }

  await logActivity(supabase, {
    aksi: existing ? "UPDATE" : "CREATE",
    entitas: "saldo_awal_akun",
    deskripsi: `${existing ? "Ubah" : "Tambah"} saldo awal ${akun.nama}`,
    data_baru: payload,
  });

  revalidateKeuangan();
  return { success: true };
}

export async function deleteSaldoAwalAkun(id: string) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };
  if (!id) return { error: "Data tidak valid." };

  const { error: deleteError } = await supabase
    .from("saldo_awal_akun")
    .delete()
    .eq("id", id);
  if (deleteError) {
    console.error("deleteSaldoAwalAkun error:", deleteError);
    return { error: "Gagal menghapus saldo awal." };
  }
  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "saldo_awal_akun",
    deskripsi: "Hapus saldo awal akun",
  });
  revalidateKeuangan();
  return { success: true };
}

export async function saveAsetTetap(params: {
  id?: string | null;
  nama_aset: string;
  kategori: string;
  tanggal_perolehan?: string | null;
  nilai_perolehan: number;
  umur_ekonomis_tahun?: number | null;
  nilai_residu?: number;
  akumulasi_penyusutan?: number;
  catatan?: string;
}) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const nama = params.nama_aset.trim();
  if (!nama) return { error: "Nama aset wajib diisi." };
  if (nama.length > 150) return { error: "Nama aset maksimal 150 karakter." };
  if (!KATEGORI_ASET.includes(params.kategori)) {
    return { error: "Kategori aset tidak valid." };
  }
  if (!Number.isFinite(params.nilai_perolehan) || params.nilai_perolehan < 0) {
    return { error: "Nilai perolehan harus berupa angka 0 atau lebih." };
  }
  const nilaiResidu = Number(params.nilai_residu || 0);
  if (!Number.isFinite(nilaiResidu) || nilaiResidu < 0) {
    return { error: "Nilai residu harus berupa angka 0 atau lebih." };
  }
  const akumulasi = Number(params.akumulasi_penyusutan || 0);
  if (!Number.isFinite(akumulasi) || akumulasi < 0) {
    return { error: "Akumulasi penyusutan harus berupa angka 0 atau lebih." };
  }
  const umur =
    params.umur_ekonomis_tahun == null || Number.isNaN(params.umur_ekonomis_tahun)
      ? null
      : Number(params.umur_ekonomis_tahun);
  if (umur != null && (!Number.isInteger(umur) || umur < 0)) {
    return { error: "Umur ekonomis harus berupa angka bulat 0 atau lebih." };
  }
  if (params.tanggal_perolehan && !polaTanggal(params.tanggal_perolehan)) {
    return { error: "Tanggal perolehan tidak valid." };
  }

  const payload = {
    nama_aset: nama,
    kategori: params.kategori,
    tanggal_perolehan: polaTanggal(params.tanggal_perolehan),
    nilai_perolehan: params.nilai_perolehan,
    umur_ekonomis_tahun: umur,
    nilai_residu: nilaiResidu,
    akumulasi_penyusutan: akumulasi,
    catatan: params.catatan?.trim() || null,
    updated_at: new Date().toISOString(),
  };

  if (params.id) {
    const { error: updateError } = await supabase
      .from("aset_tetap")
      .update(payload)
      .eq("id", params.id);
    if (updateError) {
      console.error("saveAsetTetap update error:", updateError);
      return {
        error:
          pesanErrorMigrasi(updateError.message) ||
          "Gagal menyimpan aset tetap.",
      };
    }
  } else {
    const { error: insertError } = await supabase
      .from("aset_tetap")
      .insert(payload);
    if (insertError) {
      console.error("saveAsetTetap insert error:", insertError);
      return {
        error:
          pesanErrorMigrasi(insertError.message) ||
          "Gagal menyimpan aset tetap.",
      };
    }
  }

  await logActivity(supabase, {
    aksi: params.id ? "UPDATE" : "CREATE",
    entitas: "aset_tetap",
    deskripsi: `${params.id ? "Ubah" : "Tambah"} aset tetap ${nama}`,
    data_baru: payload,
  });

  revalidateKeuangan();
  return { success: true };
}

export async function deleteAsetTetap(id: string) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };
  if (!id) return { error: "Data tidak valid." };

  const { error: deleteError } = await supabase
    .from("aset_tetap")
    .delete()
    .eq("id", id);
  if (deleteError) {
    console.error("deleteAsetTetap error:", deleteError);
    return { error: "Gagal menghapus aset tetap." };
  }
  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "aset_tetap",
    deskripsi: "Hapus aset tetap",
  });
  revalidateKeuangan();
  return { success: true };
}

export async function saveKewajiban(params: {
  id?: string | null;
  nama: string;
  jenis: string;
  kelompok: string;
  tanggal?: string | null;
  saldo: number;
  jatuh_tempo?: string | null;
  catatan?: string;
}) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };

  const nama = params.nama.trim();
  if (!nama) return { error: "Nama kewajiban wajib diisi." };
  if (nama.length > 150) {
    return { error: "Nama kewajiban maksimal 150 karakter." };
  }
  if (!JENIS_KEWAJIBAN.includes(params.jenis)) {
    return { error: "Jenis kewajiban tidak valid." };
  }
  if (!KELOMPOK_KEWAJIBAN.includes(params.kelompok)) {
    return { error: "Kelompok kewajiban tidak valid." };
  }
  if (!Number.isFinite(params.saldo) || params.saldo < 0) {
    return { error: "Saldo kewajiban harus berupa angka 0 atau lebih." };
  }
  if (params.tanggal && !polaTanggal(params.tanggal)) {
    return { error: "Tanggal kewajiban tidak valid." };
  }
  if (params.jatuh_tempo && !polaTanggal(params.jatuh_tempo)) {
    return { error: "Tanggal jatuh tempo tidak valid." };
  }

  const payload = {
    nama,
    jenis: params.jenis,
    kelompok: params.kelompok,
    tanggal: polaTanggal(params.tanggal),
    saldo: params.saldo,
    jatuh_tempo: polaTanggal(params.jatuh_tempo),
    catatan: params.catatan?.trim() || null,
    updated_at: new Date().toISOString(),
  };

  if (params.id) {
    const { error: updateError } = await supabase
      .from("kewajiban")
      .update(payload)
      .eq("id", params.id);
    if (updateError) {
      console.error("saveKewajiban update error:", updateError);
      return {
        error:
          pesanErrorMigrasi(updateError.message) ||
          "Gagal menyimpan kewajiban.",
      };
    }
  } else {
    const { error: insertError } = await supabase
      .from("kewajiban")
      .insert(payload);
    if (insertError) {
      console.error("saveKewajiban insert error:", insertError);
      return {
        error:
          pesanErrorMigrasi(insertError.message) ||
          "Gagal menyimpan kewajiban.",
      };
    }
  }

  await logActivity(supabase, {
    aksi: params.id ? "UPDATE" : "CREATE",
    entitas: "kewajiban",
    deskripsi: `${params.id ? "Ubah" : "Tambah"} kewajiban ${nama}`,
    data_baru: payload,
  });

  revalidateKeuangan();
  return { success: true };
}

export async function deleteKewajiban(id: string) {
  const { supabase, pengguna, error } = await getKeuanganUser();
  if (!pengguna) return { error: error || "Akses ditolak" };
  if (!id) return { error: "Data tidak valid." };

  const { error: deleteError } = await supabase
    .from("kewajiban")
    .delete()
    .eq("id", id);
  if (deleteError) {
    console.error("deleteKewajiban error:", deleteError);
    return { error: "Gagal menghapus kewajiban." };
  }
  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "kewajiban",
    deskripsi: "Hapus kewajiban",
  });
  revalidateKeuangan();
  return { success: true };
}
