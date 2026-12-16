# Checkpoint sebelum implementasi PLAN-LABA-RUGI

Dibuat: 2026-12-16 (UTC)
Commit git: 005021af3f5408e1ed52d1c3b68f7ed30f6ccf8b
Tag git: checkpoint-pre-laba-rugi-20261216
Status working tree saat checkpoint: hanya `.tmp/` untracked.

## Isi
- `project.tar.gz` — arsip seluruh file project (tanpa node_modules, .next, .git, .venv, .tmp, .checkpoints).
- `git-all.bundle` — seluruh riwayat git semua branch/tag.
- `local-db.dump` — dump custom pg_dump database lokal Supabase (`supabase_db_app`, db `postgres`).
- `local-roles.sql` — role database lokal.
- `remote-public-schema.sql` — skema schema public dari Supabase cloud.
- `remote-public-data.sql` — data schema public dari Supabase cloud.
- `HEAD.txt`, `git-branch.txt`, `git-status.txt` — penanda git.

## Cara rollback

### 1. Kode project
```bash
git status
git reset --hard checkpoint-pre-laba-rugi-20261216   # hapus semua perubahan tracked
git clean -fd                                         # hapus file baru untracked (cek dulu daftarnya!)
```
Atau ekstrak `project.tar.gz` ke folder lain untuk mengambil file tertentu (termasuk .env).

### 2. Database lokal
```bash
docker cp .checkpoints/20261216-pre-laba-rugi/local-db.dump supabase_db_app:/tmp/local-db.dump
docker exec supabase_db_app pg_restore -U postgres -d postgres --clean --if-exists --no-owner /tmp/local-db.dump
```
Jika restore gagal karena objek system, buat database baru lalu restore ke sana:
```bash
docker exec supabase_db_app createdb -U postgres postgres_restore
docker exec supabase_db_app pg_restore -U postgres -d postgres_restore --no-owner /tmp/local-db.dump
```
Dump berisi schema public, auth, storage, dan data lokal saat checkpoint.

### 3. Supabase cloud (schema public)
File `remote-public-schema.sql` dan `remote-public-data.sql` adalah cadangan pembanding.
Jangan restore data cloud tanpa backup fresh; jalankan lewat SQL editor hanya jika perlu.
