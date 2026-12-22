export interface ProdukRow {
  id: number;
  nama_produk: string;
  sku: string | null;
  barcode: string | null;
  hitung_stok: boolean;
  stok: number | null;
  stok_gudang: number | null;
  jual_satuan: string | null;
  conversion_ratio: number | null;
}

export interface PenggunaRow {
  id: number;
  nama: string | null;
  username: string;
  level: string;
}

export interface RiwayatRow {
  id_dokumen: number;
  id_baris: number;
  nomor_do: string;
  tgl_perpindahan: string;
  arah: "GUDANG_KE_DISPLAY" | "DISPLAY_KE_GUDANG";
  status: string;
  alasan_void: string | null;
  keterangan: string | null;
  created_at: string;
  nama_produk: string;
  qty_input: number;
  satuan_input: string;
  qty_base: number;
  pelaksana: string;
  admin: string;
}
