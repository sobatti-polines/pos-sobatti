import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isAttendanceOnlyRole } from "@/lib/roles";

export async function POST(request: Request) {
  const supabase = await createClient();

  const {
    items,
    id_pelanggan,
    id_metode_bayar,
    diskon_persen,
    bayar,
    tgl_transaksi,
  } = await request.json();

  if (!items || items.length === 0) {
    return NextResponse.json({ error: "Keranjang kosong. Tambahkan produk terlebih dahulu." }, { status: 400 });
  }

  // Tanggal transaksi opsional (untuk input susulan). Tidak dikirim = pakai
  // waktu server sekarang. Masa depan ditolak dengan toleransi 5 menit.
  let tglTransaksi: string | null = null;
  if (tgl_transaksi !== undefined && tgl_transaksi !== null && tgl_transaksi !== "") {
    if (typeof tgl_transaksi !== "string" || Number.isNaN(new Date(tgl_transaksi).getTime())) {
      return NextResponse.json({ error: "Tanggal transaksi tidak valid" }, { status: 400 });
    }
    if (new Date(tgl_transaksi).getTime() > Date.now() + 5 * 60 * 1000) {
      return NextResponse.json({ error: "Tanggal transaksi tidak boleh di masa depan" }, { status: 400 });
    }
    tglTransaksi = tgl_transaksi;
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Tidak terautentikasi" }, { status: 401 });
  }

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level")
    .eq("username", user.email?.split("@")[0])
    .maybeSingle();

  if (!pengguna) {
    return NextResponse.json(
      { error: "Profil pegawai tidak ditemukan. Tidak dapat memproses transaksi." },
      { status: 403 }
    );
  }

  if (isAttendanceOnlyRole(pengguna.level)) {
    return NextResponse.json(
      { error: "Anda tidak memiliki izin untuk melakukan transaksi" },
      { status: 403 }
    );
  }

  const id_kasir = pengguna.id;

  // Fetch tax rate & point settings
  const { data: pengaturan } = await supabase
    .from("pengaturan")
    .select("pajak_persen, poin_min_pembelian")
    .eq("id", 1)
    .single();

  const pajak_persen = pengaturan?.pajak_persen || 0;
  const poinMinPembelian = pengaturan?.poin_min_pembelian || 100000;

  // Determine if payment method is DP
  const { data: mBayar } = await supabase
    .from("metode_bayar")
    .select("nama")
    .eq("id", id_metode_bayar)
    .single();

  const isDP = mBayar?.nama?.toUpperCase() === "DP";

  // Map cart items to the shape expected by the stored procedure
  const itemsForRpc = items.map((i: {
    id_produk: number;
    qty: number;
    qty_satuan?: number;
    satuan_jual?: string | null;
    diskon_item?: number;
    tipe_harga?: string;
    harga_jual_custom?: number;
  }) => ({
    id_produk: i.id_produk,
    qty: i.qty,
    qty_satuan: i.qty_satuan ?? i.qty,
    satuan_jual: i.satuan_jual ?? null,
    diskon_item: i.diskon_item || 0,
    type_harga_jual: i.tipe_harga ? i.tipe_harga.toUpperCase() : "SATUAN",
    harga_jual_custom: i.harga_jual_custom,
  }));

  /**
   * Delegate the entire checkout (no_transaksi generation + insert header +
   * insert details + stock deduction) to a single Postgres function so the
   * operation is fully atomic and race-free.
   */
  const { data, error } = await supabase.rpc("process_checkout", {
    p_items: itemsForRpc,
    p_id_kasir: id_kasir,
    p_id_pelanggan: id_pelanggan || null,
    p_id_metode_bayar: id_metode_bayar,
    p_diskon_persen: diskon_persen || 0,
    p_bayar: bayar ?? 0,
    p_pajak_persen: pajak_persen,
    p_is_dp: isDP,
    // Hanya kirim saat diisi, agar transaksi normal tetap kompatibel
    // dengan RPC lama sebelum migration diterapkan.
    ...(tglTransaksi ? { p_tgl_transaksi: tglTransaksi } : {}),
  });

  if (error) {
    console.error("Checkout RPC error:", error);

    // Error domain dari RPC (RAISE EXCEPTION) — tampilkan pesan asli ke kasir
    const msg = error.message ?? "";
    const domainErrors = [
      "Stok tidak mencukupi",
      "Pelanggan harus dipilih",
      "Jumlah bayar kurang",
      "tidak ditemukan",
      "Qty tidak valid",
      "Tanggal transaksi",
    ];
    if (domainErrors.some((d) => msg.includes(d))) {
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    return NextResponse.json({ error: "Gagal memproses checkout" }, { status: 500 });
  }

  let poin_ditambahkan = 0;

  if (data && data.total && id_pelanggan) {
    poin_ditambahkan = Math.floor(Number(data.total) / poinMinPembelian);
    if (poin_ditambahkan > 0) {
      const { error: pointError } = await supabase.rpc("increment_point", {
        row_id: id_pelanggan,
        points: poin_ditambahkan,
      });

      if (pointError) {
        console.error("Failed to update member points:", pointError);
      }
    }
  }

  // Penjualan mengurangi stok: purge cache list produk 10 detik agar
  // angka stok di inventory langsung segar.
  revalidateTag("inventory-products", "max");
  return NextResponse.json({ ...data, poin_ditambahkan });
}
