const { sql, poolPromise } = require("../../../core/config/db");
const { badReq } = require("../../../core/utils/http-error");

/* ============================================================
 * Upah kru stick per Label ST (ST_h, migrasi V6). Satu label = satu bundle.
 *   - Bundle PANJANG bila batang ber-panjang >= 4 ft mencapai >= 10% dari total
 *     batang ber-panjang < 4 ft, selain itu PENDEK. Batang = JmlhBatang (ST_d),
 *     hanya bila satuan panjang label feet.
 *   - Tarif dari MstTarifUpahStick: jenis kayu label, tebal (mm) sama persis,
 *     BerlakuMulai terbaru <= tanggal label (DateCreate).
 *   - Upah = tarif x JumlahTingkat (diisi user di form Label ST).
 * Hasil disimpan sebagai snapshot di ST_h; bila tidak bisa dihitung,
 * alasannya disimpan di KeteranganUpahStick. Label tanpa jumlah tingkat
 * tidak mendapat upah (semua kolom hasil NULL).
 * ==========================================================*/

const UOM_FEET = 4;
const UOM_INCH = 3;
const BATAS_PANJANG_FT = 4; // kayu >= 4 ft dihitung panjang
const BATAS_PERSEN_PANJANG = 10; // >= 10% batang panjang vs batang pendek -> Bundle Panjang
const MAX_TINGKAT = 999;

const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const fmt = (n) => String(round(n, 2));
const pad = (n) => String(n).padStart(2, "0");

/** DateCreate dari mssql datang sebagai Date, dari form sebagai string YYYY-MM-DD. */
function tanggalIso(v) {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const utcMidnight =
      v.getUTCHours() === 0 &&
      v.getUTCMinutes() === 0 &&
      v.getUTCSeconds() === 0 &&
      v.getUTCMilliseconds() === 0;
    const y = utcMidnight ? v.getUTCFullYear() : v.getFullYear();
    const m = utcMidnight ? v.getUTCMonth() : v.getMonth();
    const d = utcMidnight ? v.getUTCDate() : v.getDate();
    return `${y}-${pad(m + 1)}-${pad(d)}`;
  }
  const s = String(v ?? "").trim();
  const iso = s.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return tanggalIso(new Date(s));
}

/** jumlahTingkat dari client: undefined = tidak dikirim (biarkan), null = dikosongkan. */
function parseJumlahTingkat(data) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, "jumlahTingkat")) return undefined;
  const v = data.jumlahTingkat;
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).trim());
  if (!Number.isInteger(n) || n < 0 || n > MAX_TINGKAT) {
    throw badReq(`Jumlah tingkat harus bilangan bulat 0-${MAX_TINGKAT}`);
  }
  return n;
}

/**
 * Daftar kru stick dari client (migrasi V13, satu label bisa beberapa kru):
 *   upahKru: [{ idStickBy, jumlahTingkat }]  -> dipakai apa adanya ([] = kosongkan)
 *   tanpa upahKru tapi ada jumlahTingkat (tablet lama) -> satu kru = idStickBy label
 *   keduanya tidak dikirim -> undefined (biarkan data kru yang ada)
 */
function parseUpahKru(data) {
  if (data && Object.prototype.hasOwnProperty.call(data, "upahKru")) {
    const list = data.upahKru;
    if (list === null) return [];
    if (!Array.isArray(list)) throw badReq("Daftar kru stick tidak valid");
    const seen = new Set();
    return list.map((row, i) => {
      const idStickBy = Number(row?.idStickBy);
      if (!Number.isInteger(idStickBy) || idStickBy <= 0) {
        throw badReq(`Kru stick baris ${i + 1}: Stick By wajib dipilih`);
      }
      if (seen.has(idStickBy)) throw badReq(`Kru stick baris ${i + 1}: Stick By tidak boleh dobel`);
      seen.add(idStickBy);
      const jumlahTingkat = parseJumlahTingkat({ jumlahTingkat: row?.jumlahTingkat });
      if (jumlahTingkat === null || jumlahTingkat === undefined) {
        throw badReq(`Kru stick baris ${i + 1}: Jumlah tingkat wajib diisi`);
      }
      return { idStickBy, jumlahTingkat };
    });
  }
  const tingkat = parseJumlahTingkat(data);
  if (tingkat === undefined) return undefined;
  if (tingkat === null) return [];
  const idStickBy = Number(data.idStickBy);
  if (!Number.isInteger(idStickBy) || idStickBy <= 0) {
    throw badReq("Pilih Stick By untuk Jumlah Tingkat");
  }
  return [{ idStickBy, jumlahTingkat: tingkat }];
}

/** Total tingkat semua kru; null bila tidak ada kru. */
function totalTingkat(kru) {
  if (!Array.isArray(kru) || !kru.length) return null;
  return kru.reduce((t, k) => t + (Number(k.jumlahTingkat) || 0), 0);
}

/**
 * Jenis bundle & tebal tunggal dari detail label.
 * rows: { Tebal, Panjang, JmlhBatang }; satuan dari header label.
 */
function analisaDetail(rows, idUOMTebal, idUOMPanjang) {
  const feet = Number(idUOMPanjang) === UOM_FEET;
  const field = (row, ...names) => {
    for (const name of names) {
      if (row[name] !== undefined && row[name] !== null) return Number(row[name]) || 0;
    }
    return 0;
  };
  let panjangPcs = 0;
  let pendekPcs = 0;
  const tebal = new Set();
  for (const r of rows || []) {
    const pcs = field(r, "JmlhBatang", "jmlhBatang");
    const p = field(r, "Panjang", "panjang");
    if (feet && p > 0 && pcs > 0) {
      if (p >= BATAS_PANJANG_FT) panjangPcs += pcs;
      else pendekPcs += pcs;
    }
    const t = field(r, "Tebal", "tebal");
    if (t > 0 && pcs > 0) tebal.add(round(Number(idUOMTebal) === UOM_INCH ? t * 25.4 : t, 2));
  }

  // Persen dibulatkan 6 desimal agar tepat 10% tidak meleset karena float.
  const persen = pendekPcs > 0 ? round((panjangPcs / pendekPcs) * 100, 6) : null;
  const out = {
    panjangPcs,
    pendekPcs,
    persenPanjang: persen == null ? null : round(persen, 2),
    jenisBundle: null,
    tebalMm: null,
    keterangan: null,
  };
  if (panjangPcs > 0 || pendekPcs > 0) {
    out.jenisBundle = persen == null || persen >= BATAS_PERSEN_PANJANG ? "PANJANG" : "PENDEK";
  }

  const daftarTebal = [...tebal].sort((a, b) => a - b);
  if (daftarTebal.length === 1) out.tebalMm = daftarTebal[0];

  if (!feet) out.keterangan = "Satuan panjang label bukan feet";
  else if (!out.jenisBundle) out.keterangan = "Detail label belum diisi";
  else if (daftarTebal.length === 0) out.keterangan = "Tebal belum diisi";
  else if (daftarTebal.length > 1) out.keterangan = `Tebal lebih dari satu (${daftarTebal.map(fmt).join(", ")} mm)`;
  return out;
}

/** Gabungkan analisa, tarif, dan jumlah tingkat menjadi nilai yang disimpan. */
function hitungUpah(analisa, tarifRow, jumlahTingkat, konteks = {}) {
  const kosong = { jenisBundle: null, tarif: null, upah: null, keterangan: null };
  if (!jumlahTingkat) return kosong;
  const res = { ...kosong, jenisBundle: analisa.jenisBundle, keterangan: analisa.keterangan };
  if (res.keterangan) return res;
  if (!tarifRow) {
    const id = konteks.idJenisKayu != null ? `, IdJenisKayu ${konteks.idJenisKayu}` : "";
    const tgl = konteks.tanggal ? `, tgl ${tanggalIso(konteks.tanggal)}` : "";
    res.keterangan = `Tarif belum diatur untuk tebal ${fmt(analisa.tebalMm)} mm${id}${tgl}`;
    return res;
  }
  res.tarif = Number(analisa.jenisBundle === "PENDEK" ? tarifRow.TarifBundlePendek : tarifRow.TarifBundlePanjang);
  res.upah = round(res.tarif * jumlahTingkat, 2);
  return res;
}

/** Pesan pelanggaran batas tingkat; null bila masih diizinkan. */
function cekMaxTingkat(tarifRow, jumlahTingkat) {
  const max = Number(tarifRow?.MaxTingkat);
  if (jumlahTingkat == null || !Number.isInteger(max) || max < 1 ||
      jumlahTingkat <= max) {
    return null;
  }
  return `Jumlah Tingkat tidak boleh melebihi ${max}`;
}

function assertMaxTingkatRow(tarifRow, jumlahTingkat) {
  const pesan = cekMaxTingkat(tarifRow, jumlahTingkat);
  if (pesan) throw badReq(pesan);
}

/** Dipakai controller ubah label sebelum header dan detail ditulis. */
async function assertMaxTingkat(data, jumlahTingkat) {
  if (jumlahTingkat == null) return;
  const pool = await poolPromise;
  if (!(await siap(pool.request()))) return;
  let sumber = data || {};
  // Form simpan label mengirim satuan tebal sebagai idUOMTebal; preview
  // memakai idUOMTblLebar. Terima keduanya agar label inch tidak dihitung mm.
  let analisa = analisaDetail(
    sumber.details,
    sumber.idUOMTblLebar ?? sumber.idUOMTebal,
    sumber.idUOMPanjang,
  );
  if (!sumber.dateCreate || !Number(sumber.idJenisKayu) || !analisa.tebalMm) {
    const noST = String(sumber.noST || "").trim();
    if (!noST) return;
    const h = await pool.request()
      .input("no", sql.VarChar(50), noST)
      .query(`SELECT DateCreate, IdJenisKayu, IdUOMTblLebar, IdUOMPanjang
              FROM ST_h WHERE NoST = @no`);
    const head = h.recordset[0];
    if (!head) return;
    const d = await pool.request()
      .input("no", sql.VarChar(50), noST)
      .query(`SELECT Tebal, Panjang, JmlhBatang FROM ST_d WHERE NoST = @no`);
    analisa = analisaDetail(d.recordset, head.IdUOMTblLebar, head.IdUOMPanjang);
    sumber = { idJenisKayu: head.IdJenisKayu, dateCreate: head.DateCreate };
  }
  const tarifRow = await cariTarif(
    pool.request(),
    Number(sumber.idJenisKayu),
    analisa,
    sumber.dateCreate,
  );
  assertMaxTingkatRow(tarifRow, jumlahTingkat);
}

// Tabel kru (V13) belum tentu ada di semua DB; hasil positif di-cache.
let kruSiap = false;
async function siapKru(request) {
  if (kruSiap) return true;
  const r = await request.query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.ST_UpahStickKru', N'U') IS NOT NULL THEN 1 ELSE 0 END AS ok
  `);
  kruSiap = r.recordset[0]?.ok === 1;
  return kruSiap;
}

// Skema V6 belum tentu sudah dimigrasi di semua DB; hasil positif di-cache.
let skemaSiap = false;
async function siap(request) {
  if (skemaSiap) return true;
  const r = await request.query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.MstTarifUpahStick', N'U') IS NOT NULL
                 AND COL_LENGTH(N'dbo.ST_h', N'UpahStick') IS NOT NULL
                 AND COL_LENGTH(N'dbo.ST_h', N'JumlahTingkat') IS NOT NULL
                THEN 1 ELSE 0 END AS ok
  `);
  skemaSiap = r.recordset[0]?.ok === 1;
  return skemaSiap;
}

/** Tarif berlaku terbaru untuk jenis kayu, tebal mm, dan tanggal label. */
async function cariTarif(request, idJenisKayu, analisa, tanggal) {
  if (!idJenisKayu || !analisa.tebalMm || analisa.keterangan) return null;
  const tgl = tanggalIso(tanggal);
  if (!tgl) return null;
  const t = await request
    .input("j", sql.Int, idJenisKayu)
    .input("tebal", sql.Decimal(10, 2), analisa.tebalMm)
    .input("tgl", sql.Date, tgl)
    .query(`
      SELECT TOP 1 CAST(TarifBundlePendek AS FLOAT) AS TarifBundlePendek,
                   CAST(TarifBundlePanjang AS FLOAT) AS TarifBundlePanjang,
                   MaxTingkat
      FROM dbo.MstTarifUpahStick
      WHERE IdJenisKayu = @j AND [Enable] = 1
        AND Tebal = @tebal
        AND BerlakuMulai <= @tgl
      ORDER BY BerlakuMulai DESC, IdTarifUpahStick DESC
    `);
  return t.recordset[0] || null;
}

/**
 * Simpan daftar kru (bila dikirim) lalu hitung ulang upah stick label, di
 * dalam `transaction`. Tarif & jenis bundle PER LABEL; upah tiap kru =
 * tarif x tingkat kru; ST_h menyimpan total tingkat & total upah.
 *   kru === undefined -> pakai kru yang tersimpan (hitung ulang saja)
 *   kru === []        -> label tanpa upah stick (kru dihapus)
 * Dilewati bila skema V6 belum ada, kecuali client mengirim kru.
 * Tanpa tabel kru (V13): hanya satu kru yang bisa disimpan (ke ST_h).
 */
async function simpanUpahStick(transaction, noST, kru) {
  const req = () => new sql.Request(transaction);
  if (!(await siap(req()))) {
    if (kru && kru.length) {
      throw badReq("Fitur jumlah tingkat belum aktif di database (migrasi V6 belum dijalankan)");
    }
    return null;
  }
  const pakaiTabelKru = await siapKru(req());
  if (kru && kru.length > 1 && !pakaiTabelKru) {
    throw badReq("Lebih dari satu kru stick belum aktif di database (migrasi V13 belum dijalankan)");
  }

  const h = await req().input("no", sql.VarChar(50), noST).query(`
    SELECT DateCreate, JumlahTingkat, IdJenisKayu, IdUOMTblLebar, IdUOMPanjang, IdStickBy
    FROM ST_h WHERE NoST = @no
  `);
  const head = h.recordset[0];
  if (!head) return null;

  const d = await req().input("no", sql.VarChar(50), noST).query(`
    SELECT Tebal, Panjang, JmlhBatang FROM ST_d WHERE NoST = @no
  `);
  const analisa = analisaDetail(d.recordset, head.IdUOMTblLebar, head.IdUOMPanjang);

  // Kru yang berlaku: kiriman client, atau yang tersimpan.
  let daftar = kru;
  if (daftar === undefined) {
    if (pakaiTabelKru) {
      const r = await req().input("no", sql.VarChar(50), noST).query(`
        SELECT IdStickBy AS idStickBy, JumlahTingkat AS jumlahTingkat
        FROM dbo.ST_UpahStickKru WHERE NoST = @no ORDER BY NoUrut
      `);
      daftar = r.recordset;
    }
    // Label lama tanpa baris kru: satu kru dari ST_h.
    if ((!daftar || !daftar.length) && head.JumlahTingkat != null) {
      daftar = [{ idStickBy: head.IdStickBy, jumlahTingkat: head.JumlahTingkat }];
    }
  }
  const total = totalTingkat(daftar);

  const tarifRow = total
    ? await cariTarif(req(), head.IdJenisKayu, analisa, head.DateCreate || new Date())
    : null;
  // Batas tingkat berlaku untuk TOTAL semua kru, dan hanya saat kru diubah.
  if (kru !== undefined) assertMaxTingkatRow(tarifRow, total);

  if (kru !== undefined) {
    if (pakaiTabelKru) {
      await req().input("no", sql.VarChar(50), noST)
        .query(`DELETE FROM dbo.ST_UpahStickKru WHERE NoST = @no`);
      for (let i = 0; i < kru.length; i++) {
        await req()
          .input("no", sql.VarChar(50), noST)
          .input("urut", sql.Int, i + 1)
          .input("kru", sql.Int, kru[i].idStickBy)
          .input("t", sql.Int, kru[i].jumlahTingkat)
          .query(`
            INSERT INTO dbo.ST_UpahStickKru (NoST, NoUrut, IdStickBy, JumlahTingkat)
            VALUES (@no, @urut, @kru, @t)
          `);
      }
    }
    await req()
      .input("no", sql.VarChar(50), noST)
      .input("t", sql.Int, total)
      .query(`UPDATE ST_h SET JumlahTingkat = @t WHERE NoST = @no`);
  }

  const hasil = hitungUpah(analisa, tarifRow, total, {
    idJenisKayu: head.IdJenisKayu,
    tanggal: head.DateCreate,
  });
  if (pakaiTabelKru) {
    // Upah tiap kru = tarif label x tingkat kru (NULL bila tarif belum ada).
    await req()
      .input("no", sql.VarChar(50), noST)
      .input("tarif", sql.Decimal(18, 2), hasil.tarif)
      .query(`
        UPDATE dbo.ST_UpahStickKru
        SET UpahStick = CASE WHEN @tarif IS NULL THEN NULL
                             ELSE CAST(@tarif * JumlahTingkat AS DECIMAL(18, 2)) END
        WHERE NoST = @no
      `);
  }
  await req()
    .input("no", sql.VarChar(50), noST)
    .input("jenis", sql.VarChar(10), hasil.jenisBundle)
    .input("tarif", sql.Decimal(18, 2), hasil.tarif)
    .input("upah", sql.Decimal(18, 2), hasil.upah)
    .input("ket", sql.VarChar(150), hasil.keterangan ? hasil.keterangan.slice(0, 150) : null)
    .query(`
      UPDATE ST_h SET
        JenisBundleStick = @jenis, TarifUpahStick = @tarif,
        UpahStick = @upah, KeteranganUpahStick = @ket
      WHERE NoST = @no
    `);
  return {
    ...hasil,
    jumlahTingkat: total,
    kru: (daftar || []).map((k) => ({
      idStickBy: k.idStickBy,
      jumlahTingkat: k.jumlahTingkat,
      upah: hasil.tarif == null ? null : round(hasil.tarif * k.jumlahTingkat, 2),
    })),
    persenPanjang: analisa.persenPanjang,
  };
}

/** Hitung ulang dalam transaksi sendiri (alur ubah label yang menyimpan per bagian). */
async function hitungUlangUpahStick(noST, kru) {
  const pool = await poolPromise;
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const out = await simpanUpahStick(transaction, noST, kru);
    await transaction.commit();
    return out;
  } catch (err) {
    try { await transaction.rollback(); } catch { /* ignore */ }
    throw err;
  }
}

/** Hitung upah untuk form buat/ubah label tanpa menyimpan apa pun. */
async function previewUpah(data) {
  // Preview tidak menulis apa pun: tablet lama boleh mengirim jumlahTingkat
  // tanpa Stick By (Stick By baru diwajibkan saat simpan).
  let kru;
  if (data && Object.prototype.hasOwnProperty.call(data, "upahKru")) {
    kru = parseUpahKru(data);
  } else {
    const t = parseJumlahTingkat(data);
    kru = t === null || t === undefined
      ? []
      : [{ idStickBy: Number(data.idStickBy) || null, jumlahTingkat: t }];
  }
  const total = totalTingkat(kru);
  const analisa = analisaDetail(
    data?.details,
    data?.idUOMTblLebar ?? data?.idUOMTebal,
    data?.idUOMPanjang,
  );
  const dasar = {
    tingkat: total,
    maxTingkat: null,
    persenPanjang: analisa.persenPanjang,
    jenisBundle: analisa.jenisBundle,
    kru: kru.map((k) => ({ ...k, upah: null })),
  };
  if (!total) {
    return {
      ...dasar,
      tarif: null,
      upah: null,
      keterangan: total === 0
        ? "Jumlah tingkat 0 - tanpa upah"
        : analisa.keterangan || "Kru stick belum diisi",
    };
  }
  const idJenisKayu = Number(data.idJenisKayu);
  if (!Number.isInteger(idJenisKayu) || idJenisKayu <= 0) {
    throw badReq("Jenis kayu wajib dipilih.");
  }
  const pool = await poolPromise;
  if (!(await siap(pool.request()))) {
    return {
      ...dasar,
      tarif: null,
      upah: null,
      keterangan: "Fitur upah stick belum aktif di database",
    };
  }
  const tarifRow = await cariTarif(pool.request(), idJenisKayu, analisa, data.dateCreate);
  const hasil = hitungUpah(analisa, tarifRow, total, {
    idJenisKayu: idJenisKayu,
    tanggal: data.dateCreate,
  });
  return {
    ...dasar,
    ...hasil,
    kru: kru.map((k) => ({
      ...k,
      upah: hasil.tarif == null ? null : round(hasil.tarif * k.jumlahTingkat, 2),
    })),
    maxTingkat: Number(tarifRow?.MaxTingkat) || null,
  };
}

/** Kolom upah stick + daftar kru untuk detail label; {} bila skema V6 belum ada. */
async function bacaUpahStick(noST) {
  const pool = await poolPromise;
  if (!(await siap(pool.request()))) return {};
  const r = await pool.request().input("no", sql.VarChar(50), noST).query(`
    SELECT JumlahTingkat, JenisBundleStick,
           CAST(TarifUpahStick AS FLOAT) AS TarifUpahStick,
           CAST(UpahStick AS FLOAT) AS UpahStick,
           KeteranganUpahStick
    FROM ST_h WHERE NoST = @no
  `);
  const out = r.recordset[0] || {};
  if (await siapKru(pool.request())) {
    const k = await pool.request().input("no", sql.VarChar(50), noST).query(`
      SELECT k.NoUrut, k.IdStickBy, s.NamaStickBy, k.JumlahTingkat,
             CAST(k.UpahStick AS FLOAT) AS UpahStick
      FROM dbo.ST_UpahStickKru k
      LEFT JOIN MstStickBy s ON s.IdStickBy = k.IdStickBy
      WHERE k.NoST = @no
      ORDER BY k.NoUrut
    `);
    out.UpahKru = k.recordset;
  }
  return out;
}

module.exports = {
  parseJumlahTingkat,
  parseUpahKru,
  totalTingkat,
  tanggalIso,
  analisaDetail,
  hitungUpah,
  cekMaxTingkat,
  assertMaxTingkatRow,
  assertMaxTingkat,
  simpanUpahStick,
  hitungUlangUpahStick,
  previewUpah,
  bacaUpahStick,
};
