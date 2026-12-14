const { sql, poolPromise } = require("../../core/config/db");
const minio = require("../../core/utils/minio-client");
const cfg = require("./stick-patah-config");

/* ============================================================
 * SO Stick Patah (migrasi V15): hitung fisik stick patah/pendek per divisi
 * x warna, plus foto dokumentasi per divisi di MinIO.
 * Satu SO per tanggal. Nomor: SP.000001.
 * Update memakai perbandingan per divisi (hanya baris yang berubah ditulis).
 * ==========================================================*/

const PREFIX = "SP.";
const COLS = cfg.WARNA.map((w) => w.kolom);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function toDate(v) {
  const s = String(v ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

const text = (v, max) => {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
};

/** Baris divisi dari body: { kodeDivisi, hijau, biru, hitam, merah, kuning, keterangan }. */
function parseRows(rows) {
  if (!Array.isArray(rows)) throw httpError(400, "Data divisi harus berupa daftar.");
  const out = new Map();
  for (const r of rows) {
    const kode = String(r?.kodeDivisi ?? "").trim().toUpperCase();
    const divisi = cfg.divisiByKode.get(kode);
    if (!divisi) throw httpError(400, `Divisi ${kode || "(kosong)"} tidak dikenal.`);
    if (out.has(kode)) throw httpError(400, `Divisi ${divisi.nama} terisi dua kali.`);
    const row = { kodeDivisi: kode, keterangan: text(r.keterangan, 100) };
    for (const w of cfg.WARNA) {
      const raw = r[w.kolom.toLowerCase()] ?? r[w.kolom] ?? 0;
      const n = raw === "" || raw === null ? 0 : Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 999999) {
        throw httpError(400, `Jumlah ${w.nama} di ${divisi.nama} harus bilangan bulat 0 atau lebih.`);
      }
      row[w.kolom] = n;
    }
    out.set(kode, row);
  }
  return out;
}

/** Baris kosong (semua 0, tanpa keterangan) tidak disimpan. */
const isEmptyRow = (r) => COLS.every((c) => !r[c]) && !r.keterangan;

function validate(data) {
  const tanggal = toDate(data.tanggal);
  if (!tanggal) throw httpError(400, "Tanggal SO harus diisi.");
  const rows = parseRows(data.rows ?? []);
  for (const [k, r] of rows) if (isEmptyRow(r)) rows.delete(k);
  return { tanggal, catatan: text(data.catatan, 255), rows };
}

async function withTx(fn) {
  const pool = await poolPromise;
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const out = await fn(tx);
    await tx.commit();
    return out;
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      /* ignore */
    }
    throw err;
  }
}

async function nextNo(tx) {
  const r = await new sql.Request(tx).query(`
    SELECT MAX(CAST(SUBSTRING(NoStickPatah, ${PREFIX.length + 1}, 20) AS INT)) AS n
    FROM dbo.StickPatah_h WITH (UPDLOCK, HOLDLOCK)
    WHERE NoStickPatah LIKE '${PREFIX}%'`);
  const n = (r.recordset[0].n || 0) + 1;
  return `${PREFIX}${String(n).padStart(6, "0")}`;
}

async function assertTanggalBebas(tx, tanggal, exceptNo) {
  const r = await new sql.Request(tx)
    .input("tgl", sql.Date, tanggal)
    .input("no", sql.VarChar(15), exceptNo || "")
    .query(`SELECT NoStickPatah FROM dbo.StickPatah_h WITH (UPDLOCK, HOLDLOCK)
            WHERE Tanggal = @tgl AND NoStickPatah <> @no`);
  if (r.recordset.length) {
    throw httpError(409, `SO Stick Patah tanggal ${tanggal} sudah ada (${r.recordset[0].NoStickPatah}).`);
  }
}

function bindRow(req, no, r) {
  req.input("no", sql.VarChar(15), no).input("div", sql.VarChar(20), r.kodeDivisi).input("ket", sql.VarChar(100), r.keterangan);
  for (const c of COLS) req.input(c, sql.Int, r[c]);
  return req;
}

const insertRow = (tx, no, r) =>
  bindRow(new sql.Request(tx), no, r).query(`
    INSERT INTO dbo.StickPatah_d (NoStickPatah, KodeDivisi, ${COLS.join(", ")}, Keterangan)
    VALUES (@no, @div, ${COLS.map((c) => `@${c}`).join(", ")}, @ket)`);

const updateRow = (tx, no, r) =>
  bindRow(new sql.Request(tx), no, r).query(`
    UPDATE dbo.StickPatah_d SET ${COLS.map((c) => `${c} = @${c}`).join(", ")}, Keterangan = @ket
    WHERE NoStickPatah = @no AND KodeDivisi = @div`);

const sameRow = (a, b) => COLS.every((c) => Number(a[c]) === Number(b[c])) && (a.keterangan || null) === (b.keterangan || null);

async function readRows(runner, no) {
  const r = await runner.input("no", sql.VarChar(15), no).query(`
    SELECT KodeDivisi, ${COLS.join(", ")}, Keterangan FROM dbo.StickPatah_d WHERE NoStickPatah = @no`);
  return new Map(
    r.recordset.map((x) => [
      x.KodeDivisi,
      { kodeDivisi: x.KodeDivisi, keterangan: x.Keterangan || null, ...Object.fromEntries(COLS.map((c) => [c, x[c] || 0])) },
    ]),
  );
}

/* ---------------- baca ---------------- */

function config() {
  return {
    warna: cfg.WARNA.map(({ kode, nama, kolom, hex }) => ({ kode, nama, kolom, hex })),
    divisi: cfg.DIVISI,
    pilihanKeterangan: cfg.PILIHAN_KETERANGAN,
    keteranganWarna: cfg.KETERANGAN_WARNA,
    maxFotoPerDivisi: cfg.MAX_FOTO_PER_DIVISI,
  };
}

async function list({ tahun } = {}) {
  const pool = await poolPromise;
  const req = pool.request();
  let where = "";
  if (tahun !== undefined && tahun !== null && String(tahun).trim() !== "") {
    const y = Number(tahun);
    if (!Number.isInteger(y) || y < 2000 || y > 2100) throw httpError(400, "Tahun tidak valid.");
    req.input("y", sql.Int, y);
    where = "WHERE YEAR(H.Tanggal) = @y";
  }
  const r = await req.query(`
    SELECT H.NoStickPatah, CONVERT(VARCHAR(10), H.Tanggal, 23) AS Tanggal, H.Catatan,
           H.CreatedBy, H.UpdatedBy,
           ${COLS.map((c) => `ISNULL(D.${c}, 0) AS ${c}`).join(", ")},
           ISNULL(F.JumlahFoto, 0) AS JumlahFoto
    FROM dbo.StickPatah_h H
    OUTER APPLY (SELECT ${COLS.map((c) => `SUM(${c}) AS ${c}`).join(", ")}
                 FROM dbo.StickPatah_d WHERE NoStickPatah = H.NoStickPatah) D
    OUTER APPLY (SELECT COUNT(*) AS JumlahFoto FROM dbo.StickPatah_Foto WHERE NoStickPatah = H.NoStickPatah) F
    ${where}
    ORDER BY H.Tanggal DESC, H.NoStickPatah DESC`);
  return r.recordset.map((x) => ({
    noStickPatah: x.NoStickPatah,
    tanggal: x.Tanggal,
    catatan: x.Catatan || "",
    total: Object.fromEntries(COLS.map((c) => [c.toLowerCase(), x[c]])),
    totalSemua: COLS.reduce((s, c) => s + x[c], 0),
    jumlahFoto: x.JumlahFoto,
    createdBy: x.CreatedBy || "",
    updatedBy: x.UpdatedBy || "",
  }));
}

/** Header + semua divisi (aktif, atau yang sudah berisi data) + foto per divisi. */
async function get(no, { withUrls = true } = {}) {
  const pool = await poolPromise;
  const h = await pool
    .request()
    .input("no", sql.VarChar(15), no)
    .query(`SELECT NoStickPatah, CONVERT(VARCHAR(10), Tanggal, 23) AS Tanggal, Catatan, CreatedBy, CreatedAt, UpdatedBy, UpdatedAt
            FROM dbo.StickPatah_h WHERE NoStickPatah = @no`);
  if (!h.recordset.length) throw httpError(404, `SO Stick Patah ${no} tidak ditemukan.`);
  const head = h.recordset[0];
  const rows = await readRows(pool.request(), no);
  const f = await pool
    .request()
    .input("no", sql.VarChar(15), no)
    .query(`SELECT IdFoto, KodeDivisi, ObjectKey FROM dbo.StickPatah_Foto WHERE NoStickPatah = @no ORDER BY IdFoto`);
  const fotos = await Promise.all(
    f.recordset.map(async (x) => ({
      idFoto: x.IdFoto,
      kodeDivisi: x.KodeDivisi,
      objectKey: x.ObjectKey,
      url: withUrls ? await minio.presignedUrl(x.ObjectKey) : null,
    })),
  );
  const divisi = cfg.DIVISI.filter((d) => d.aktif || rows.has(d.kode) || fotos.some((x) => x.kodeDivisi === d.kode));
  return {
    noStickPatah: head.NoStickPatah,
    tanggal: head.Tanggal,
    catatan: head.Catatan || "",
    createdBy: head.CreatedBy || "",
    updatedBy: head.UpdatedBy || "",
    rows: divisi.map((d) => {
      const r = rows.get(d.kode);
      return {
        kodeDivisi: d.kode,
        nama: d.nama,
        ...Object.fromEntries(COLS.map((c) => [c.toLowerCase(), r ? r[c] : 0])),
        keterangan: r?.keterangan || "",
        foto: fotos.filter((x) => x.kodeDivisi === d.kode),
      };
    }),
  };
}

/* ---------------- tulis ---------------- */

async function create(data, user) {
  const v = validate(data);
  return withTx(async (tx) => {
    await assertTanggalBebas(tx, v.tanggal);
    const no = await nextNo(tx);
    await new sql.Request(tx)
      .input("no", sql.VarChar(15), no)
      .input("tgl", sql.Date, v.tanggal)
      .input("cat", sql.VarChar(255), v.catatan)
      .input("by", sql.VarChar(50), user || null)
      .query(`INSERT INTO dbo.StickPatah_h (NoStickPatah, Tanggal, Catatan, CreatedBy) VALUES (@no, @tgl, @cat, @by)`);
    for (const r of v.rows.values()) await insertRow(tx, no, r);
    return { noStickPatah: no };
  });
}

async function update(no, data, user) {
  const v = validate(data);
  return withTx(async (tx) => {
    const h = await new sql.Request(tx)
      .input("no", sql.VarChar(15), no)
      .query(`SELECT CONVERT(VARCHAR(10), Tanggal, 23) AS Tanggal, Catatan
              FROM dbo.StickPatah_h WITH (UPDLOCK, HOLDLOCK) WHERE NoStickPatah = @no`);
    if (!h.recordset.length) throw httpError(404, `SO Stick Patah ${no} tidak ditemukan.`);
    const old = h.recordset[0];
    const existing = await readRows(new sql.Request(tx), no);

    let changed = false;
    if (old.Tanggal !== v.tanggal || (old.Catatan || null) !== v.catatan) {
      if (old.Tanggal !== v.tanggal) await assertTanggalBebas(tx, v.tanggal, no);
      await new sql.Request(tx)
        .input("no", sql.VarChar(15), no)
        .input("tgl", sql.Date, v.tanggal)
        .input("cat", sql.VarChar(255), v.catatan)
        .query(`UPDATE dbo.StickPatah_h SET Tanggal = @tgl, Catatan = @cat WHERE NoStickPatah = @no`);
      changed = true;
    }
    for (const [kode, r] of v.rows) {
      const cur = existing.get(kode);
      if (!cur) {
        await insertRow(tx, no, r);
        changed = true;
      } else if (!sameRow(cur, r)) {
        await updateRow(tx, no, r);
        changed = true;
      }
    }
    for (const kode of existing.keys()) {
      if (!v.rows.has(kode)) {
        await new sql.Request(tx)
          .input("no", sql.VarChar(15), no)
          .input("div", sql.VarChar(20), kode)
          .query(`DELETE FROM dbo.StickPatah_d WHERE NoStickPatah = @no AND KodeDivisi = @div`);
        changed = true;
      }
    }
    if (changed) {
      await new sql.Request(tx)
        .input("no", sql.VarChar(15), no)
        .input("by", sql.VarChar(50), user || null)
        .query(`UPDATE dbo.StickPatah_h SET UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE NoStickPatah = @no`);
    }
    return { noStickPatah: no, changed };
  });
}

async function remove(no) {
  const keys = await withTx(async (tx) => {
    const f = await new sql.Request(tx)
      .input("no", sql.VarChar(15), no)
      .query(`SELECT ObjectKey FROM dbo.StickPatah_Foto WHERE NoStickPatah = @no`);
    const r = await new sql.Request(tx).input("no", sql.VarChar(15), no).query(`
      DELETE FROM dbo.StickPatah_Foto WHERE NoStickPatah = @no;
      DELETE FROM dbo.StickPatah_d WHERE NoStickPatah = @no;
      DELETE FROM dbo.StickPatah_h WHERE NoStickPatah = @no;
      SELECT @@ROWCOUNT AS n;`);
    if (!r.recordset[0]?.n) throw httpError(404, `SO Stick Patah ${no} tidak ditemukan.`);
    return f.recordset.map((x) => x.ObjectKey);
  });
  // File di MinIO dihapus setelah commit; gagal hapus file tidak membatalkan.
  await Promise.all(keys.map((k) => minio.removeObject(k)));
  return { noStickPatah: no };
}

/** Kode divisi valid + SO ada + kuota foto belum penuh. Dipanggil sebelum upload. */
async function checkFotoSlot(no, kodeDivisi, count) {
  const kode = String(kodeDivisi || "").toUpperCase();
  const divisi = cfg.divisiByKode.get(kode);
  if (!divisi) throw httpError(400, `Divisi ${kodeDivisi} tidak dikenal.`);
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("no", sql.VarChar(15), no)
    .input("div", sql.VarChar(20), kode)
    .query(`SELECT (SELECT COUNT(*) FROM dbo.StickPatah_h WHERE NoStickPatah = @no) AS ada,
                   (SELECT COUNT(*) FROM dbo.StickPatah_Foto WHERE NoStickPatah = @no AND KodeDivisi = @div) AS n`);
  if (!r.recordset[0].ada) throw httpError(404, `SO Stick Patah ${no} tidak ditemukan.`);
  if (r.recordset[0].n + count > cfg.MAX_FOTO_PER_DIVISI) {
    throw httpError(400, `Foto ${divisi.nama} maksimal ${cfg.MAX_FOTO_PER_DIVISI}.`);
  }
  return { kode, divisi };
}

async function addFotos(no, kodeDivisi, objectKeys, user) {
  return withTx(async (tx) => {
    const ids = [];
    for (const key of objectKeys) {
      const r = await new sql.Request(tx)
        .input("no", sql.VarChar(15), no)
        .input("div", sql.VarChar(20), kodeDivisi)
        .input("key", sql.VarChar(300), key)
        .input("by", sql.VarChar(50), user || null)
        // Bukan OUTPUT: tabel bertrigger audit menolak OUTPUT tanpa INTO.
        .query(`INSERT INTO dbo.StickPatah_Foto (NoStickPatah, KodeDivisi, ObjectKey, CreatedBy)
                VALUES (@no, @div, @key, @by);
                SELECT CAST(SCOPE_IDENTITY() AS INT) AS IdFoto;`);
      ids.push(r.recordset[0].IdFoto);
    }
    return { idFoto: ids };
  });
}

async function removeFoto(no, idFoto) {
  const id = Number(idFoto);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, "Foto tidak valid.");
  const key = await withTx(async (tx) => {
    const r = await new sql.Request(tx)
      .input("no", sql.VarChar(15), no)
      .input("id", sql.Int, id)
      .query(`SELECT ObjectKey FROM dbo.StickPatah_Foto WITH (UPDLOCK, HOLDLOCK)
              WHERE NoStickPatah = @no AND IdFoto = @id;
              DELETE FROM dbo.StickPatah_Foto WHERE NoStickPatah = @no AND IdFoto = @id;`);
    if (!r.recordset.length) throw httpError(404, "Foto tidak ditemukan.");
    return r.recordset[0].ObjectKey;
  });
  await minio.removeObject(key);
  return { idFoto: id };
}

/* ---------------- data laporan ---------------- */

/** SO pada tanggal tertentu, atau SO terakhir sebelum/pada tanggal itu. */
async function findNoByTanggal(tanggal) {
  const tgl = toDate(tanggal);
  if (!tgl) throw httpError(400, "Tanggal laporan harus diisi.");
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("tgl", sql.Date, tgl)
    .query(`SELECT TOP 1 NoStickPatah FROM dbo.StickPatah_h WHERE Tanggal <= @tgl ORDER BY Tanggal DESC`);
  if (!r.recordset.length) throw httpError(404, `Belum ada SO Stick Patah sampai tanggal ${tgl}.`);
  return r.recordset[0].NoStickPatah;
}

/** Jumlah per bulan x divisi x warna untuk satu tahun. */
async function rangkuman(tahun) {
  const y = Number(tahun);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw httpError(400, "Tahun tidak valid.");
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("y", sql.Int, y)
    .query(`
      SELECT MONTH(H.Tanggal) AS Bulan, D.KodeDivisi, ${COLS.map((c) => `SUM(D.${c}) AS ${c}`).join(", ")}
      FROM dbo.StickPatah_h H
      INNER JOIN dbo.StickPatah_d D ON D.NoStickPatah = H.NoStickPatah
      WHERE YEAR(H.Tanggal) = @y
      GROUP BY MONTH(H.Tanggal), D.KodeDivisi`);
  return r.recordset;
}

/** Isi foto (buffer) untuk disematkan di PDF. Null bila gagal dibaca. */
async function readFoto(key) {
  try {
    const client = await minio.getClient();
    const stream = await client.getObject(minio.BUCKET, key);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
  } catch (e) {
    console.error("Stick patah foto gagal dibaca:", e.message);
    return null;
  }
}

module.exports = {
  config,
  list,
  get,
  create,
  update,
  remove,
  checkFotoSlot,
  addFotos,
  removeFoto,
  findNoByTanggal,
  rangkuman,
  readFoto,
  _test: { validate, parseRows, nextNo },
};
