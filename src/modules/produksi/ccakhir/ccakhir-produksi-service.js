const { sql, poolPromise } = require("../../../core/config/db");
const { assertPeriodeTerbuka } = require("../../../core/utils/periode-lock");
const {
  currentJamWib,
  currentTanggalWib,
} = require("../../../core/utils/format-utils");
const { findUsage } = require("../../../core/utils/label-usage-trace");

/** Tanggal produksi (CCAkhirProduksi_h.Tanggal) — dasar cek kunci periode. */
async function getTanggalProduksi(noProduksi) {
  if (!noProduksi) return null;
  const pool = await poolPromise;
  const r = await pool
    .request()
    .input("np", sql.VarChar(20), noProduksi)
    .query("SELECT Tanggal FROM CCAkhirProduksi_h WHERE NoProduksi = @np");
  return r.recordset[0]?.Tanggal ?? null;
}

async function getMesinList() {
  const pool = await poolPromise;
  const result = await pool
    .request()
    .input("tgl", sql.Date, currentTanggalWib())
    .query(`
    SELECT
      M.IdMesin,
      M.NamaMesin,
      CASE WHEN P.NoProduksi IS NULL THEN 0 ELSE 1 END AS IsJalanHariIni,
      ISNULL(P.Shift, '') AS Shift,
      ISNULL(P.NoProduksi, '') AS NoProduksi,
      ISNULL(CAST(P.JamKerja AS varchar(10)), '') AS JamKerja,
      ISNULL(P.JmlhAnggota, 0) AS JmlhAnggota,
      ISNULL(C.NamaOperator, '') AS OperatorName,
      M.DefaultOprator,
      ISNULL(D.NamaOperator, '') AS DefaultOperatorName
    FROM MstMesin M
    OUTER APPLY (
      SELECT TOP 1 H.NoProduksi, H.Shift, H.JamKerja, H.JmlhAnggota, H.IdOperator
      FROM CCAkhirProduksi_h H
      WHERE H.IdMesin = M.IdMesin
        AND H.Tanggal = @tgl
      ORDER BY H.NoProduksi DESC
    ) P
    LEFT JOIN MstOperator C ON C.IdOperator = P.IdOperator
    LEFT JOIN MstOperator D ON D.IdOperator = M.DefaultOprator
    WHERE M.Enable = 1
      AND M.IdBagian = 5
    ORDER BY CASE WHEN P.NoProduksi IS NULL THEN 1 ELSE 0 END, M.NamaMesin
  `);
  return result.recordset;
}

async function getHistory({ page = 1, pageSize = 50, idMesin = null, tanggal = null, shift = null } = {}) {
  const pool = await poolPromise;
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(200, Math.max(1, Number(pageSize) || 50));
  const offset = (p - 1) * ps;

  const filters = [];
  if (idMesin != null && idMesin !== "") {
    filters.push({
      sql: "A.IdMesin = @idm",
      input: (r) => r.input("idm", sql.Int, Number(idMesin)),
    });
  }
  if (tanggal != null && tanggal !== "") {
    filters.push({
      sql: "A.Tanggal = @tgl",
      input: (r) => r.input("tgl", sql.VarChar(10), String(tanggal).slice(0, 10)),
    });
  }
  if (shift != null && shift !== "") {
    filters.push({
      sql: "A.Shift = @shf",
      input: (r) => r.input("shf", sql.VarChar(5), String(shift)),
    });
  }
  const where = filters.length ? `WHERE ${filters.map((f) => f.sql).join(" AND ")}` : "";

  const countReq = pool.request();
  filters.forEach((f) => f.input(countReq));
  const countRes = await countReq.query(
    `SELECT COUNT(*) AS Total FROM CCAkhirProduksi_h A ${where}`
  );
  const total = countRes.recordset[0] ? countRes.recordset[0].Total : 0;
  const totalPages = Math.max(1, Math.ceil(total / ps));

  const req = pool.request();
  filters.forEach((f) => f.input(req));
  req.input("off", sql.Int, offset);
  req.input("ps", sql.Int, ps);

  const headers = await req.query(`
    SELECT
      A.NoProduksi, A.Tanggal, A.Shift,
      A.IdMesin,
      ISNULL(B.NamaMesin, '-') AS NamaMesin,
      A.JamKerja, A.JmlhAnggota, A.HourMeter, A.JamLembur,
      A.IdOperator,
      ISNULL(C.NamaOperator, '-') AS OperatorName
    FROM CCAkhirProduksi_h A
    LEFT JOIN MstMesin B ON B.IdMesin = A.IdMesin
    LEFT JOIN MstOperator C ON C.IdOperator = A.IdOperator
    ${where}
    ORDER BY A.Tanggal DESC, A.NoProduksi DESC
    OFFSET @off ROWS FETCH NEXT @ps ROWS ONLY
  `);

  const rows = headers.recordset;
  if (!rows.length) return { items: [], page: p, pageSize: ps, total, totalPages };

  // Output hanya untuk NoProduksi di halaman ini (maks 200 parameter, aman dari
  // limit 2100 parameter SQL Server).
  const outReq = pool.request();
  const inList = rows
    .map((r, i) => {
      outReq.input("NP" + i, sql.VarChar(20), r.NoProduksi);
      return "@NP" + i;
    })
    .join(", ");
  const outputs = await outReq.query(`
    SELECT NoProduksi, Jenis FROM (
      SELECT O.NoProduksi, J.Jenis
      FROM CCAkhirProduksiOutput O
      INNER JOIN CCAkhir_h H ON H.NoCCAkhir = O.NoCCAkhir
      INNER JOIN MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
      INNER JOIN CCAkhirProduksi_h P ON P.NoProduksi = O.NoProduksi
      WHERE P.NoProduksi IN (${inList})
      UNION ALL
      SELECT O.NoProduksi, J.Jenis
      FROM CCAkhirProduksiOutputS4S O
      INNER JOIN S4S_h H ON H.NoS4S = O.NoS4S
      INNER JOIN MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
      INNER JOIN CCAkhirProduksi_h P ON P.NoProduksi = O.NoProduksi
      WHERE P.NoProduksi IN (${inList})
    ) U
    GROUP BY NoProduksi, Jenis
    ORDER BY NoProduksi, Jenis
  `);

  const outputMap = new Map();
  for (const row of outputs.recordset) {
    const key = String(row.NoProduksi).toUpperCase();
    if (!outputMap.has(key)) outputMap.set(key, []);
    const list = outputMap.get(key);
    if (list.length < 2) list.push(row.Jenis);
  }

  return {
    items: rows.map((r) => ({
      ...r,
      JenisOutput: (outputMap.get(String(r.NoProduksi).toUpperCase()) || []).join(", "),
    })),
    page: p,
    pageSize: ps,
    total,
    totalPages,
  };
}

// ── Meta input: tabel riwayat, master label, detail ukuran + flag per tipe ──
// 7 tipe input Cross Cut Akhir (WIP dikecualikan). Semua tabel input punya
// kolom DateTimeSaved. BarangJadi_h tanpa kolom grade/UOM → grade:false & uom
// null (faktor skala m³ selalu 1). Reproses_h tanpa IsRepair/IsReject.
const INPUT_TABLES = {
  BARANGJADI: "CCAkhirProduksiInputBarangJadi",
  CCAKHIR: "CCAkhirProduksiInputCCAkhir",
  FJ: "CCAkhirProduksiInputFJ",
  LAMINATING: "CCAkhirProduksiInputLaminating",
  MOULDING: "CCAkhirProduksiInputMoulding",
  REPROSES: "CCAkhirProduksiInputReproses",
  SANDING: "CCAkhirProduksiInputSanding",
};

const MASTER_BY_KEY = {
  BARANGJADI: { master: "BarangJadi_h", col: "NoBJ", grade: false, repair: true, reject: true, lembur: true, warna: false, uomLebar: null, uomPanjang: null },
  CCAKHIR: { master: "CCAkhir_h", col: "NoCCAkhir", grade: true, repair: true, reject: true, lembur: true, warna: false, uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  FJ: { master: "FJ_h", col: "NoFJ", grade: true, repair: true, reject: true, lembur: true, warna: false, uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  LAMINATING: { master: "Laminating_h", col: "NoLaminating", grade: true, repair: true, reject: true, lembur: true, warna: false, uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  MOULDING: { master: "Moulding_h", col: "NoMoulding", grade: true, repair: true, reject: true, lembur: true, warna: false, uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  REPROSES: { master: "Reproses_h", col: "NoReproses", grade: true, repair: false, reject: false, lembur: true, warna: false, uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  SANDING: { master: "Sanding_h", col: "NoSanding", grade: true, repair: true, reject: true, lembur: true, warna: false, uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
};

function INPUT_META() {
  return Object.fromEntries(
    Object.keys(INPUT_TABLES).map((tipe) => {
      const m = MASTER_BY_KEY[tipe];
      return [tipe, {
        input: INPUT_TABLES[tipe],
        master: m.master,
        key: m.col,
        detail: m.master.replace(/_h$/, "_d"),
        grade: m.grade,
        repair: m.repair,
        reject: m.reject,
        lembur: m.lembur,
        warna: m.warna,
        uomLebar: m.uomLebar,
        uomPanjang: m.uomPanjang,
      }];
    }),
  );
}

/** Kategori output: CCA → label V (CCAkhir_h), S4S → label R (S4S_h). */
function normalizeKategori(value) {
  return normalizeType(value) === "S4S" ? "S4S" : "CCA";
}

const OUTPUT_TABLES = {
  CCA: { table: "CCAkhirProduksiOutput", labelCol: "NoCCAkhir", master: "CCAkhir_h", detail: "CCAkhir_d", prefix: "V" },
  S4S: { table: "CCAkhirProduksiOutputS4S", labelCol: "NoS4S", master: "S4S_h", detail: "S4S_d", prefix: "R" },
};

/**
 * Rumus M3 mengikuti modules/proses/s4s getLabels:
 * Tebal × Lebar × Panjang × JmlhBatang / 1e9, diskalakan UOM lebar (3 → 645.16)
 * dan UOM panjang (4 → 304.8), dibulatkan 4 desimal. Kolom UOM null → faktor 1.
 */
const M3_AGG = (rowAlias, headAlias, lebarCol = "IdUOMTblLebar", panjangCol = "IdUOMPanjang") => `
    ROUND(
      SUM(
        COALESCE(TRY_CONVERT(DECIMAL(18,4), ${rowAlias}.Tebal), 0) *
        COALESCE(TRY_CONVERT(DECIMAL(18,4), ${rowAlias}.Lebar), 0) *
        COALESCE(TRY_CONVERT(DECIMAL(18,4), ${rowAlias}.Panjang), 0) *
        COALESCE(TRY_CONVERT(DECIMAL(18,4), ${rowAlias}.JmlhBatang), 0) / 1000000000.0
      ) *
      ${lebarCol ? `CASE WHEN ${headAlias}.${lebarCol} = 3 THEN 645.16 ELSE 1 END *` : ""} 
      ${panjangCol ? `CASE WHEN ${headAlias}.${panjangCol} = 4 THEN 304.8 ELSE 1 END` : "1"}, 4, 1)`;

const DIMS_AGG = (detailTable, keyCol, keyExpr, headAlias, lebarCol, panjangCol) => `
    OUTER APPLY (
      SELECT
        ${M3_AGG("D2", headAlias, lebarCol, panjangCol)} AS M3,
        SUM(COALESCE(TRY_CONVERT(DECIMAL(18,4), D2.JmlhBatang), 0)) AS JmlhBatang,
        COUNT(D2.NoUrut) AS JmlhUkuran
      FROM ${detailTable} D2
      WHERE D2.${keyCol} = ${keyExpr}
    ) AGG`;

async function getDetail(noProduksi) {
  const pool = await poolPromise;
  const req = pool.request();
  req.input("np", sql.VarChar(20), noProduksi);

  const headerRes = await req.query(`
    SELECT
      A.NoProduksi, A.Tanggal, A.Shift, A.JamKerja, A.JmlhAnggota, A.HourMeter, A.JamLembur,
      A.IdMesin, ISNULL(B.NamaMesin, '-') AS NamaMesin,
      A.IdOperator, ISNULL(C.NamaOperator, '-') AS OperatorName
    FROM CCAkhirProduksi_h A
    LEFT JOIN MstMesin B ON B.IdMesin = A.IdMesin
    LEFT JOIN MstOperator C ON C.IdOperator = A.IdOperator
    WHERE A.NoProduksi = @np
  `);

  if (!headerRes.recordset.length) {
    const err = new Error(`Produksi '${noProduksi}' tidak ditemukan`);
    err.status = 404;
    throw err;
  }

  const inputBranches = Object.entries(INPUT_META()).map(([tipe, m]) => `
    SELECT '${tipe}' AS Tipe, A.${m.key} AS NoLabel, A.DateTimeSaved,
      D.Tebal, D.Lebar, D.Panjang,
      COALESCE(AGG.JmlhBatang, 0) AS JmlhBatang,
      AGG.M3,
      COALESCE(AGG.JmlhUkuran, 0) AS JmlhUkuran,
      ISNULL(J.Jenis, '') AS Jenis,
      ${m.grade ? "ISNULL(G.NamaGrade, '') AS NamaGrade" : "'' AS NamaGrade"},
      ${m.repair ? "ISNULL(H.IsRepair, 0)" : "0"} AS IsRepair,
      ${m.repair ? "ISNULL(H.IsReproses, 0)" : "0"} AS IsReproses,
      ${m.repair ? "ISNULL(H.HasilDariReproses, 0)" : "0"} AS HasilDariReproses,
      ${m.reject ? "ISNULL(H.IsReject, 0)" : "0"} AS IsReject,
      ${m.lembur ? "ISNULL(H.IsLembur, 0)" : "0"} AS IsLembur,
      NULL AS NamaWarna,
      CASE WHEN H.${m.key} IS NOT NULL AND H.DateUsage IS NULL THEN 1 ELSE 0 END AS IsTemporary
    FROM ${m.input} A
    LEFT JOIN ${m.master} H ON H.${m.key} = A.${m.key}
    LEFT JOIN MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
    ${m.grade ? "LEFT JOIN MstGrade G ON G.IdGrade = H.IdGrade" : ""}
    OUTER APPLY (
      SELECT TOP 1 Tebal, Lebar, Panjang
      FROM ${m.detail}
      WHERE ${m.key} = A.${m.key}
      ORDER BY NoUrut
    ) D
    ${DIMS_AGG(m.detail, m.key, `A.${m.key}`, "H", m.uomLebar, m.uomPanjang)}
    WHERE A.NoProduksi = @np`);

  const inputsRes = await req.query(`
    ${inputBranches.join("\n    UNION ALL\n")}
    ORDER BY DateTimeSaved DESC
  `);

  // Output dua kategori: CCA (V) + S4S (R, tampil NamaWarna).
  const outputsRes = await req.query(`
    SELECT * FROM (
      SELECT
        'CCA' AS Kategori,
        O.NoCCAkhir AS NoLabel,
        ISNULL(J.Jenis, '') AS Jenis,
        ISNULL(G.NamaGrade, '') AS NamaGrade,
        D.Tebal, D.Lebar, D.Panjang,
        COALESCE(AGG.JmlhBatang, 0) AS JmlhBatang,
        AGG.M3,
        COALESCE(AGG.JmlhUkuran, 0) AS JmlhUkuran,
        ISNULL(H.IsRepair, 0) AS IsRepair,
        ISNULL(H.IsReproses, 0) AS IsReproses,
        ISNULL(H.HasilDariReproses, 0) AS HasilDariReproses,
        ISNULL(H.IsReject, 0) AS IsReject,
        ISNULL(H.IsLembur, 0) AS IsLembur,
        ISNULL(H.HasBeenPrinted, 0) AS HasBeenPrinted,
        CAST(NULL AS varchar(100)) AS NamaWarna
      FROM CCAkhirProduksiOutput O
      LEFT JOIN CCAkhir_h H ON H.NoCCAkhir = O.NoCCAkhir
      LEFT JOIN MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
      LEFT JOIN MstGrade G ON G.IdGrade = H.IdGrade
      OUTER APPLY (
        SELECT TOP 1 Tebal, Lebar, Panjang
        FROM CCAkhir_d
        WHERE NoCCAkhir = O.NoCCAkhir
        ORDER BY NoUrut
      ) D
      ${DIMS_AGG("CCAkhir_d", "NoCCAkhir", "O.NoCCAkhir", "H", "IdUOMTblLebar", "IdUOMPanjang")}
      WHERE O.NoProduksi = @np

      UNION ALL

      SELECT
        'S4S' AS Kategori,
        O.NoS4S AS NoLabel,
        ISNULL(J.Jenis, '') AS Jenis,
        ISNULL(G.NamaGrade, '') AS NamaGrade,
        D.Tebal, D.Lebar, D.Panjang,
        COALESCE(AGG.JmlhBatang, 0) AS JmlhBatang,
        AGG.M3,
        COALESCE(AGG.JmlhUkuran, 0) AS JmlhUkuran,
        ISNULL(H.IsRepair, 0) AS IsRepair,
        ISNULL(H.IsReproses, 0) AS IsReproses,
        ISNULL(H.HasilDariReproses, 0) AS HasilDariReproses,
        ISNULL(H.IsReject, 0) AS IsReject,
        ISNULL(H.IsLembur, 0) AS IsLembur,
        ISNULL(H.HasBeenPrinted, 0) AS HasBeenPrinted,
        ISNULL(W.NamaWarna, '') AS NamaWarna
      FROM CCAkhirProduksiOutputS4S O
      LEFT JOIN S4S_h H ON H.NoS4S = O.NoS4S
      LEFT JOIN MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
      LEFT JOIN MstGrade G ON G.IdGrade = H.IdGrade
      LEFT JOIN MstWarna W ON W.IdWarna = H.IdWarna
      OUTER APPLY (
        SELECT TOP 1 Tebal, Lebar, Panjang
        FROM S4S_d
        WHERE NoS4S = O.NoS4S
        ORDER BY NoUrut
      ) D
      ${DIMS_AGG("S4S_d", "NoS4S", "O.NoS4S", "H", "IdUOMTblLebar", "IdUOMPanjang")}
      WHERE O.NoProduksi = @np
    ) X
    ORDER BY Kategori, NoLabel
  `);

  const rejectsRes = await req.query(`
    SELECT R.Tebal, R.Lebar, R.Panjang, R.JmlhBatang, R.M3, R.IdUOMTblLebar, R.IdUOMPanjang,
      R.IdJenisKayu, J.Jenis, R.IdGrade, G.NamaGrade, R.NoSPK
    FROM CCAkhirProduksi_Reject R
    LEFT JOIN MstJenisKayu J ON J.IdJenisKayu = R.IdJenisKayu
    LEFT JOIN MstGrade G ON G.IdGrade = R.IdGrade
    WHERE R.NoProduksi = @np
    ORDER BY J.Jenis, G.NamaGrade, R.Tebal, R.Lebar, R.Panjang
  `);

  return {
    header: headerRes.recordset[0],
    inputs: inputsRes.recordset,
    outputs: outputsRes.recordset,
    rejects: rejectsRes.recordset,
  };
}

async function getNextNoProduksi() {
  const pool = await poolPromise;
  const result = await pool.request().query(`
    SELECT 'VA.' + FORMAT(RIGHT(ISNULL(MAX(NoProduksi), 'VA.000000'), 6) + 1, '000000') AS NoProduksi
    FROM CCAkhirProduksi_h
  `);
  return result.recordset[0] ? result.recordset[0].NoProduksi : "VA.000001";
}

async function getNextNoLabel(kategori = "CCA") {
  const cat = normalizeKategori(kategori);
  const out = OUTPUT_TABLES[cat];
  const pool = await poolPromise;
  const result = await pool.request().query(`
    SELECT ISNULL('${out.prefix}.' + FORMAT(RIGHT(MAX(${out.labelCol}), 6) + 1, '000000'), '${out.prefix}.000001') AS NoLabel
    FROM ${out.master}
  `);
  return result.recordset[0] ? result.recordset[0].NoLabel : `${out.prefix}.000001`;
}

async function getMasterOptions(kategori = "CCA") {
  const cat = normalizeKategori(kategori);
  const pool = await poolPromise;
  const [jenisKayu, grade, spk, warna] = await Promise.all([
    pool.request().query(`
      SELECT Jenis, IdJenisKayu
      FROM MstJenisKayu
      WHERE [Enable] = 1 AND IsInternal = 1 AND IsNonST = 1
      ORDER BY Jenis
    `),
    // Grade per jenis kayu terikat kategori (CCAKHIR / S4S) — dipakai dialog
    // Buat Label (grade terfilter jenis kayu).
    pool.request().query(`
      SELECT DISTINCT a.IdJenisKayu, c.IdGrade, c.NamaGrade
      FROM MstJenisKayu a
      INNER JOIN MstGrade_d b ON b.IdJenisKayu = a.IdJenisKayu AND b.Category = '${cat === "S4S" ? "S4S" : "CCAKHIR"}'
      INNER JOIN MstGrade c ON c.IdGrade = b.IdGrade
      WHERE a.[Enable] = 1 AND c.[Enable] = 1
      ORDER BY IdJenisKayu, NamaGrade
    `),
    pool.request().query(`
      SELECT NoSPK FROM MstSPK_h WHERE [Enable] = 1 ORDER BY NoSPK
    `),
    pool.request().query(`
      SELECT IdWarna, NamaWarna FROM MstWarna ORDER BY IdWarna
    `),
  ]);

  return {
    kategori: cat,
    jenisKayu: jenisKayu.recordset,
    grade: grade.recordset,
    spk: spk.recordset,
    warna: warna.recordset,
  };
}

async function getOperators() {
  const pool = await poolPromise;
  const result = await pool.request().query(`
    SELECT IdOperator, NamaOperator
    FROM MstOperator
    ORDER BY NamaOperator
  `);
  return result.recordset;
}

function numOrNull(v) {
  return v == null || v === "" ? null : Number(v);
}

function numOr(v, fallback) {
  return v == null || v === "" ? fallback : Number(v);
}

async function saveHeader({
  shift, tanggal, idMesin, idOperator, jamKerja, jmlhAnggota, hourMeter, jamLembur,
}) {
  await assertPeriodeTerbuka(tanggal || new Date());
  const pool = await poolPromise;
  const req = pool.request();
  req.input("sh", sql.Int, numOr(shift, 1));
  req.input("tgl", sql.Date, tanggal || new Date());
  req.input("idm", sql.Int, idMesin);
  req.input("ido", sql.Int, idOperator);
  req.input("jk", sql.Int, numOrNull(jamKerja));
  req.input("ja", sql.Int, numOr(jmlhAnggota, 0));
  req.input("hm", sql.Float, numOrNull(hourMeter));
  req.input("jl", sql.Int, numOrNull(jamLembur));

  const result = await req.query(`
    DECLARE @np VARCHAR(20);
    SELECT @np = 'VA.' + FORMAT(RIGHT(ISNULL(MAX(NoProduksi), 'VA.000000'), 6) + 1, '000000')
    FROM CCAkhirProduksi_h;
    INSERT INTO CCAkhirProduksi_h (NoProduksi, [Shift], Tanggal, IdMesin, IdOperator, JamKerja, JmlhAnggota, HourMeter, JamLembur)
    VALUES (@np, @sh, @tgl, @idm, @ido, @jk, @ja, @hm, @jl);
    SELECT @np AS NoProduksi;
  `);

  return result.recordset[0] ? result.recordset[0].NoProduksi : null;
}

async function getHeader(noProduksi) {
  const pool = await poolPromise;
  const result = await pool.request()
    .input("np", sql.VarChar(20), noProduksi)
    .query(`
      SELECT TOP 1
        h.NoProduksi,
        h.Shift,
        h.Tanggal,
        h.IdMesin,
        h.IdOperator,
        ISNULL(CAST(h.JamKerja AS varchar(10)), '') AS JamKerja,
        ISNULL(h.JmlhAnggota, 0) AS JmlhAnggota,
        ISNULL(CAST(h.HourMeter AS varchar(20)), '') AS HourMeter,
        ISNULL(h.JamLembur, 0) AS JamLembur,
        ISNULL(m.NamaMesin, '-') AS NamaMesin,
        ISNULL(o.NamaOperator, '-') AS NamaOperator
      FROM CCAkhirProduksi_h h
      LEFT JOIN MstMesin m ON m.IdMesin = h.IdMesin
      LEFT JOIN MstOperator o ON o.IdOperator = h.IdOperator
      WHERE h.NoProduksi = @np
    `);
  return result.recordset[0] || null;
}

async function updateHeader(noProduksi, {
  shift, tanggal, idMesin, idOperator, jamKerja, jmlhAnggota, hourMeter, jamLembur,
}) {
  const pool = await poolPromise;
  const exists = await pool
    .request()
    .input("np", sql.VarChar(20), noProduksi)
    .query("SELECT Tanggal FROM CCAkhirProduksi_h WHERE NoProduksi = @np");
  if (!exists.recordset.length) {
    const err = new Error(`Produksi '${noProduksi}' tidak ditemukan`);
    err.status = 404;
    throw err;
  }
  // Tanggal lama & tanggal baru sama-sama harus terbuka.
  await assertPeriodeTerbuka(exists.recordset[0].Tanggal);
  await assertPeriodeTerbuka(tanggal || exists.recordset[0].Tanggal);

  const req = pool.request();
  req.input("np", sql.VarChar(20), noProduksi);
  req.input("sh", sql.Int, numOr(shift, 1));
  req.input("tgl", sql.Date, tanggal || exists.recordset[0].Tanggal);
  req.input("idm", sql.Int, idMesin);
  req.input("ido", sql.Int, idOperator);
  req.input("jk", sql.Int, numOrNull(jamKerja));
  req.input("ja", sql.Int, numOr(jmlhAnggota, 0));
  req.input("hm", sql.Float, numOrNull(hourMeter));
  req.input("jl", sql.Int, numOrNull(jamLembur));
  await req.query(`
    UPDATE CCAkhirProduksi_h
    SET [Shift] = @sh, Tanggal = @tgl, IdMesin = @idm, IdOperator = @ido,
        JamKerja = @jk, JmlhAnggota = @ja, HourMeter = @hm, JamLembur = @jl
    WHERE NoProduksi = @np
  `);
  return { noProduksi };
}

/**
 * Ganti produksi: selalu membuat NoProduksi VA baru — header baru dengan
 * input & output kosong. Nomor lama beserta seluruh data input/output-nya
 * TETAP tersimpan (tidak dipindah, tidak dihapus).
 * Return { noProduksi, createdNew: true } — noProduksi = nomor baru untuk UI.
 */
async function gantiHeader(noProduksi, {
  shift, tanggal, idMesin, idOperator, jamKerja, jmlhAnggota, hourMeter, jamLembur,
}) {
  const pool = await poolPromise;
  const curRes = await pool
    .request()
    .input("np", sql.VarChar(20), noProduksi)
    .query("SELECT Tanggal, IdMesin, IdOperator FROM CCAkhirProduksi_h WHERE NoProduksi = @np");
  if (!curRes.recordset.length) {
    const err = new Error(`Produksi '${noProduksi}' tidak ditemukan`);
    err.status = 404;
    throw err;
  }
  const cur = curRes.recordset[0];
  // Hanya tanggal nomor BARU yang harus terbuka — nomor lama tidak disentuh.
  await assertPeriodeTerbuka(tanggal || cur.Tanggal);

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const genReq = new sql.Request(tx);
    genReq.input("sh", sql.Int, numOr(shift, 1));
    genReq.input("tgl", sql.Date, tanggal || cur.Tanggal);
    genReq.input("idm", sql.Int, idMesin ?? cur.IdMesin);
    genReq.input("ido", sql.Int, idOperator ?? cur.IdOperator);
    genReq.input("jk", sql.Int, numOrNull(jamKerja));
    genReq.input("ja", sql.Int, numOr(jmlhAnggota, 0));
    genReq.input("hm", sql.Float, numOrNull(hourMeter));
    genReq.input("jl", sql.Int, numOrNull(jamLembur));
    const genRes = await genReq.query(`
      DECLARE @np VARCHAR(20);
      SELECT @np = 'VA.' + FORMAT(RIGHT(ISNULL(MAX(NoProduksi), 'VA.000000'), 6) + 1, '000000')
      FROM CCAkhirProduksi_h WITH (UPDLOCK, HOLDLOCK);
      INSERT INTO CCAkhirProduksi_h (NoProduksi, [Shift], Tanggal, IdMesin, IdOperator, JamKerja, JmlhAnggota, HourMeter, JamLembur)
      VALUES (@np, @sh, @tgl, @idm, @ido, @jk, @ja, @hm, @jl);
      SELECT @np AS NoProduksi;
    `);
    const newNo = genRes.recordset[0].NoProduksi;
    await tx.commit();
    return { noProduksi: newNo, createdNew: true };
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

async function deleteHeader(noProduksi) {
  const pool = await poolPromise;
  const check = await pool
    .request()
    .input("np", sql.VarChar(20), noProduksi)
    .query("SELECT Tanggal FROM CCAkhirProduksi_h WHERE NoProduksi = @np");
  if (!check.recordset.length) {
    const err = new Error(`Produksi '${noProduksi}' tidak ditemukan`);
    err.status = 404;
    throw err;
  }
  await assertPeriodeTerbuka(check.recordset[0].Tanggal);

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    for (const type of Object.keys(INPUT_TABLES)) {
      const inputTable = INPUT_TABLES[type];
      const mapping = MASTER_BY_KEY[type];
      const r = new sql.Request(tx);
      r.input("np", sql.VarChar(20), noProduksi);
      await r.query(`
        UPDATE ${mapping.master}
        SET DateUsage = NULL
        WHERE ${mapping.col} IN (SELECT ${mapping.col} FROM ${inputTable} WHERE NoProduksi = @np);
        DELETE FROM ${inputTable} WHERE NoProduksi = @np;
      `);
    }
    const r = new sql.Request(tx);
    r.input("np", sql.VarChar(20), noProduksi);
    for (const out of Object.values(OUTPUT_TABLES)) {
      await r.query(`DELETE FROM ${out.table} WHERE NoProduksi = @np`);
    }
    await r.query(`DELETE FROM CCAkhirProduksi_Reject WHERE NoProduksi = @np`);
    await r.query(`DELETE FROM CCAkhirProduksi_h WHERE NoProduksi = @np`);
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
  return { noProduksi };
}

/**
 * Buat label output (V.xxxxxx untuk kategori CCA, R.xxxxxx untuk S4S). Daftar
 * ukuran — satu label boleh punya > 1 baris *_d. Kategori S4S mendukung warna
 * (S4S_h.IdWarna). IdOrgTelly dari user login; label yang dibuat dari halaman
 * produksi ikut tercatat sebagai output produksi tsb.
 */
async function createLabel({
  kategori = "CCA",
  idJenisKayu, idGrade, noSPKAsal, noSPK, ukuran,
  tebal, lebar, panjang, jmlhBatang, idLokasi,
  isRepair, isReject, isLembur, isReproses, hasilDariReproses, idWarna, noProduksi,
  noBongkarSusun, dateCreate, tanggal, rawDate, jam,
  idUOMTblLebar, idUOMPanjang,
  idUsername,
}) {
  const productionDate = noProduksi ? await getTanggalProduksi(noProduksi) : null;
  const effectiveDate = productionDate || dateCreate || tanggal || rawDate || new Date();
  await assertPeriodeTerbuka(effectiveDate);
  const cat = normalizeKategori(kategori);
  const out = OUTPUT_TABLES[cat];

  const raw = Array.isArray(ukuran) && ukuran.length
    ? ukuran
    : [{ tebal, lebar, panjang, jmlhBatang }];
  const rows = raw
    .map((r) => ({
      tebal: String(r?.tebal ?? "").trim(),
      lebar: String(r?.lebar ?? "").trim(),
      panjang: String(r?.panjang ?? "").trim(),
      jmlhBatang: String(r?.jmlhBatang ?? "").trim(),
    }))
    .filter((r) => r.tebal || r.lebar || r.panjang || r.jmlhBatang);

  if (!rows.length) {
    const err = new Error("Minimal satu ukuran wajib diisi (tebal, lebar, panjang, jumlah batang)");
    err.status = 400;
    throw err;
  }
  if (rows.some((r) => !r.tebal || !r.lebar || !r.panjang || !r.jmlhBatang)) {
    const err = new Error("Setiap ukuran harus lengkap: tebal, lebar, panjang, dan jumlah batang");
    err.status = 400;
    throw err;
  }

  // NoSPK/NoSPKAsal varchar(20); IdLokasi varchar(5) — tolak agar tidak
  // memicu error truncation yang tertutupi error lain dalam satu batch.
  if (String(noSPK || "").length > 20 || String(noSPKAsal || "").length > 20) {
    const err = new Error("No SPK / No SPK Asal maksimal 20 karakter");
    err.status = 400;
    throw err;
  }
  const lokasi = idLokasi == null || idLokasi === "" ? null : String(idLokasi);
  if (lokasi && lokasi.length > 5) {
    const err = new Error("Lokasi tidak valid");
    err.status = 400;
    throw err;
  }

  const pool = await poolPromise;
  const req = pool.request();

  // IdOrgTelly dari user login: MstUsername → MstOrgTelly (FName = NamaOrgTelly).
  let idOrgTelly = null;
  if (idUsername != null && idUsername !== "") {
    const telly = await pool.request().input("idu", sql.Int, Number(idUsername)).query(`
      SELECT b.IdOrgTelly
      FROM MstUsername a
      LEFT JOIN MstOrgTelly b ON b.NamaOrgTelly = a.FName
      WHERE a.IdUsername = @idu
    `);
    idOrgTelly = telly.recordset[0]?.IdOrgTelly ?? null;
  }

  req.input("jk", sql.Int, idJenisKayu);
  req.input("gr", sql.Int, idGrade);
  req.input("stasal", sql.VarChar(50), noSPKAsal || "");
  req.input("nospk", sql.VarChar(50), noSPK || "");
  req.input("lok", sql.VarChar(5), lokasi);
  req.input("otel", sql.Int, idOrgTelly);
  req.input("isrep", sql.Bit, isRepair ? 1 : 0);
  req.input("isrej", sql.Bit, isReject ? 1 : 0);
  req.input("isleb", sql.Bit, isLembur ? 1 : 0);
  req.input("isrepros", sql.Bit, isReproses ? 1 : 0);
  req.input("hasildari", sql.Bit, hasilDariReproses ? 1 : 0);
  req.input("wrn", sql.Int, idWarna ? Number(idWarna) : null);
  req.input("date", sql.Date, effectiveDate);
  req.input("jam", sql.VarChar(8), jam || currentJamWib());
  req.input("uomLebar", sql.Int, Number(idUOMTblLebar) || 1);
  req.input("uomPanjang", sql.Int, Number(idUOMPanjang) || 1);
  req.input("bongkar", sql.VarChar(20), noBongkarSusun || null);

  const dimTuples = rows.map((r, i) => {
    req.input(`t${i}`, sql.VarChar(20), r.tebal);
    req.input(`l${i}`, sql.VarChar(20), r.lebar);
    req.input(`p${i}`, sql.VarChar(20), r.panjang);
    req.input(`b${i}`, sql.VarChar(20), r.jmlhBatang);
    return `(@ns, ${i + 1}, @t${i}, @l${i}, @p${i}, @b${i})`;
  }).join(",\n      ");

  // TRY/CATCH: tanpa ini, kegagalan INSERT header (statement-level) tetap
  // dilanjuti INSERT detail sehingga error aslinya tertutupi FK detail.
  const insertHead = cat === "S4S"
    ? `INSERT INTO S4S_h (NoS4S, IdJenisKayu, IdGrade, IdOrgTelly, DateCreate, DateUsage, NoSTAsal, IdUOMTblLebar, IdUOMPanjang, NoSPK, Jam, IsReject, IsLembur, IdWarehouse, IdFisik, NoSPKAsal, IdLokasi, HasBeenPrinted, IsRepair, IsReproses, HasilDariReproses, IdWarna)
       VALUES (@ns, @jk, @gr, @otel, @date, NULL, NULL, @uomLebar, @uomPanjang, NULLIF(@nospk, ''), @jam, @isrej, @isleb, 4, 4, NULLIF(@stasal, ''), @lok, 0, @isrep, @isrepros, @hasildari, @wrn);`
    : `INSERT INTO CCAkhir_h (NoCCAkhir, IdJenisKayu, IdGrade, IdOrgTelly, DateCreate, DateUsage, IdUOMTblLebar, IdUOMPanjang, NoSPK, Jam, IsReject, NoLaminatingAsal, NoFJAsal, IdWarehouse, IdFJProfile, IsLembur, IdFisik, NoSPKAsal, IsRepair, IsReproses, HasilDariReproses, IdLokasi)
        VALUES (@ns, @jk, @gr, @otel, @date, NULL, @uomLebar, @uomPanjang, NULLIF(@nospk, ''), @jam, @isrej, NULL, NULL, 8, NULL, @isleb, 8, NULLIF(@stasal, ''), @isrep, @isrepros, @hasildari, @lok);`;

  const result = await req.query(`
    SET XACT_ABORT ON;
    BEGIN TRY
      BEGIN TRANSACTION;
      IF @bongkar IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM BongkarSusun_h WITH (HOLDLOCK)
        WHERE NoBongkarSusun = @bongkar AND CONVERT(date, Tanggal) = @date
      ) THROW 50001, 'Nomor Bongkar Susun tidak sesuai tanggal label.', 1;
      DECLARE @ns VARCHAR(20);
      SELECT @ns = ISNULL('${out.prefix}.' + FORMAT(RIGHT(MAX(${out.labelCol}), 6) + 1, '000000'), '${out.prefix}.000001')
      FROM ${out.master} WITH (UPDLOCK, HOLDLOCK);
      ${insertHead}
      INSERT INTO ${out.detail} (${out.labelCol}, NoUrut, Tebal, Lebar, Panjang, JmlhBatang)
      VALUES
        ${dimTuples};
      IF @bongkar IS NOT NULL
        INSERT INTO ${cat === 'S4S' ? 'BongkarSusunOutputS4S' : 'BongkarSusunOutputCCAkhir'} (NoBongkarSusun, ${out.labelCol}) VALUES (@bongkar, @ns);
      COMMIT TRANSACTION;
      SELECT @ns AS NoLabel;
    END TRY
    BEGIN CATCH
      IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
      THROW;
    END CATCH
  `);

  const noLabel = result.recordset[0] ? result.recordset[0].NoLabel : null;

  if (noLabel && noProduksi) {
    const attachReq = pool.request();
    attachReq.input("np", sql.VarChar(20), noProduksi);
    attachReq.input("ns", sql.VarChar(20), noLabel);
    await attachReq.query(`
      IF NOT EXISTS (SELECT 1 FROM ${out.table} WHERE NoProduksi = @np AND ${out.labelCol} = @ns)
        INSERT INTO ${out.table} (NoProduksi, ${out.labelCol}) VALUES (@np, @ns)
    `);
  }

  if (noLabel && noBongkarSusun && cat === "CCA") {
    const attachReq = pool.request();
    attachReq.input("nbs", sql.VarChar(20), noBongkarSusun);
    attachReq.input("nl", sql.VarChar(20), noLabel);
    await attachReq.query(`
      IF NOT EXISTS (SELECT 1 FROM BongkarSusunOutputCCAkhir WHERE NoCCAkhir = @nl AND NoBongkarSusun = @nbs)
        INSERT INTO BongkarSusunOutputCCAkhir (NoCCAkhir, NoBongkarSusun) VALUES (@nl, @nbs)
    `);
  }

  return noLabel;
}

function normalizeType(value) {
  return String(value || "").trim().toUpperCase();
}

/**
 * IdOrgTelly milik user login: MstUsername → MstOrgTelly (join b.NamaOrgTelly
 * = a.FName). Return null bila user tidak terhubung ke telly mana pun.
 */
async function getOrgTelly(idUsername) {
  if (idUsername == null || idUsername === "") return null;
  const pool = await poolPromise;
  const r = await pool.request().input("idu", sql.Int, Number(idUsername)).query(`
    SELECT a.IdUsername, a.Username, a.FName, b.IdOrgTelly, b.NamaOrgTelly
    FROM MstUsername a
    LEFT JOIN MstOrgTelly b ON b.NamaOrgTelly = a.FName
    WHERE a.IdUsername = @idu
  `);
  return r.recordset[0] || null;
}

async function addInput({ tipe, noProduksi, noLabel }) {
  const type = normalizeType(tipe);
  const inputTable = INPUT_TABLES[type];
  const mapping = MASTER_BY_KEY[type];
  if (!inputTable || !mapping) {
    const err = new Error("Tipe input tidak valid");
    err.status = 400;
    throw err;
  }
  await assertPeriodeTerbuka(await getTanggalProduksi(noProduksi));

  const pool = await poolPromise;
  const req = pool.request();
  req.input("lbl", sql.VarChar(50), noLabel);
  req.input("np", sql.VarChar(20), noProduksi);

  const exists = await req.query(
    `SELECT COUNT(*) AS Cnt FROM ${mapping.master} WHERE ${mapping.col} = @lbl`
  );
  if (!exists.recordset[0] || exists.recordset[0].Cnt === 0) {
    const err = new Error(`Label '${noLabel}' tidak terdaftar di ${mapping.master}`);
    err.status = 400;
    throw err;
  }

  const used = await req.query(
    `SELECT COUNT(*) AS Cnt FROM ${mapping.master} WHERE ${mapping.col} = @lbl AND DateUsage IS NOT NULL`
  );
  if (used.recordset[0].Cnt > 0) {
    // Telusuri proses/no transaksi pemakai supaya operator tahu label dipakai di mana.
    const trace = await findUsage(type, noLabel);
    const err = new Error(
      trace || `Label '${noLabel}' sudah pernah dipakai (DateUsage terisi)`,
    );
    err.status = 400;
    throw err;
  }

  // Temporary: label yang discan belum mengesahkan pemakaian (DateUsage masih
  // NULL) sehingga bisa dibatalkan. Karena itu cek dup harus lintas produksi.
  const duplicated = await req.query(
    `SELECT COUNT(*) AS Cnt FROM ${inputTable} WHERE ${mapping.col} = @lbl`
  );
  if (duplicated.recordset[0].Cnt > 0) {
    const err = new Error(`Label '${noLabel}' sudah ditambahkan ke input produksi`);
    err.status = 400;
    throw err;
  }

  await req.query(`
    INSERT INTO ${inputTable} (${mapping.col}, NoProduksi, DateTimeSaved)
    VALUES (@lbl, @np, GETDATE());
  `);

  return { noProduksi, noLabel, tipe: type };
}

async function removeInput({ tipe, noProduksi, noLabel }) {
  const type = normalizeType(tipe);
  const inputTable = INPUT_TABLES[type];
  const mapping = MASTER_BY_KEY[type];
  if (!inputTable || !mapping) {
    const err = new Error("Tipe input tidak valid");
    err.status = 400;
    throw err;
  }
  await assertPeriodeTerbuka(await getTanggalProduksi(noProduksi));

  const pool = await poolPromise;
  const req = pool.request();
  req.input("lbl", sql.VarChar(50), noLabel);
  req.input("np", sql.VarChar(20), noProduksi);

  await req.query(`
    DELETE FROM ${inputTable} WHERE NoProduksi = @np AND ${mapping.col} = @lbl;
    UPDATE ${mapping.master} SET DateUsage = NULL WHERE ${mapping.col} = @lbl;
  `);

  return { noProduksi, noLabel, tipe: type };
}

/**
 * Sahkan seluruh input temporary milik satu produksi. DateUsage = tanggal
 * CCAkhirProduksi_h.Tanggal (bukan GETDATE()) supaya produksi backdate
 * mencantumkan tanggal produksinya sendiri. Dipanggil dari "Simpan Input".
 */
async function simpanInput({ noProduksi }) {
  if (!noProduksi) {
    const err = new Error("noProduksi wajib diisi");
    err.status = 400;
    throw err;
  }
  const tglProduksi = await getTanggalProduksi(noProduksi);
  await assertPeriodeTerbuka(tglProduksi);
  const pool = await poolPromise;
  let saved = 0;
  for (const [type, inputTable] of Object.entries(INPUT_TABLES)) {
    const mapping = MASTER_BY_KEY[type];
    if (!mapping) continue;
    const req = pool.request();
    req.input("np", sql.VarChar(20), noProduksi);
    req.input("tgl", sql.Date, tglProduksi);
    const r = await req.query(`
      UPDATE H
      SET H.DateUsage = @tgl
      FROM ${mapping.master} H
      INNER JOIN ${inputTable} I ON I.${mapping.col} = H.${mapping.col}
      WHERE I.NoProduksi = @np AND H.DateUsage IS NULL
    `);
    saved += r.rowsAffected?.[0] ?? 0;
  }
  return { noProduksi, saved };
}

/**
 * Batalkan (hapus) seluruh input temporary milik satu produksi — baris input
 * yang masternya belum punya DateUsage. Dipanggil dari tombol "Batal".
 */
async function batalInput({ noProduksi }) {
  if (!noProduksi) {
    const err = new Error("noProduksi wajib diisi");
    err.status = 400;
    throw err;
  }
  await assertPeriodeTerbuka(await getTanggalProduksi(noProduksi));
  const pool = await poolPromise;
  let batal = 0;
  for (const [type, inputTable] of Object.entries(INPUT_TABLES)) {
    const mapping = MASTER_BY_KEY[type];
    if (!mapping) continue;
    const req = pool.request();
    req.input("np", sql.VarChar(20), noProduksi);
    const r = await req.query(`
      DELETE I
      FROM ${inputTable} I
      INNER JOIN ${mapping.master} H ON H.${mapping.col} = I.${mapping.col}
      WHERE I.NoProduksi = @np AND H.DateUsage IS NULL
    `);
    batal += r.rowsAffected?.[0] ?? 0;
  }
  return { noProduksi, batal };
}

/**
 * Tautkan output: label harus sudah terdaftar; kalau belum dan data dasar
 * (jenis+grade) dikirim, buat label satu ukuran dulu (kompat API lama), lalu
 * catat sebagai output produksi.
 */
async function addOutput({
  noProduksi, kategori = "CCA", noLabel,
  idJenisKayu, idGrade, noSPKAsal, noSPK,
  tebal, lebar, panjang, jmlhBatang,
}) {
  await assertPeriodeTerbuka(await getTanggalProduksi(noProduksi));
  const cat = normalizeKategori(kategori);
  const out = OUTPUT_TABLES[cat];
  const pool = await poolPromise;
  const req = pool.request();
  req.input("np", sql.VarChar(20), noProduksi);
  req.input("ns", sql.VarChar(20), noLabel);

  const exists = await req.query(
    `SELECT COUNT(*) AS Cnt FROM ${out.master} WHERE ${out.labelCol} = @ns`
  );
  if (!exists.recordset[0] || exists.recordset[0].Cnt === 0) {
    if (idJenisKayu == null || idGrade == null || tebal == null || lebar == null || panjang == null || jmlhBatang == null) {
      const err = new Error(`Label '${noLabel}' tidak terdaftar di ${out.master}`);
      err.status = 400;
      throw err;
    }
    await createLabel({
      kategori: cat, idJenisKayu, idGrade, noSPKAsal, noSPK,
      tebal, lebar, panjang, jmlhBatang,
      isRepair: false, isReject: false, isLembur: false,
      idUsername: null,
    });
  }

  await req.query(`
    IF NOT EXISTS (SELECT 1 FROM ${out.table} WHERE NoProduksi = @np AND ${out.labelCol} = @ns)
      INSERT INTO ${out.table} (NoProduksi, ${out.labelCol}) VALUES (@np, @ns)
  `);

  return { noProduksi, noLabel, kategori: cat };
}

async function removeOutput({ noProduksi, kategori = "CCA", noLabel }) {
  await assertPeriodeTerbuka(await getTanggalProduksi(noProduksi));
  const cat = normalizeKategori(kategori);
  const out = OUTPUT_TABLES[cat];
  const pool = await poolPromise;
  const req = pool.request();
  req.input("np", sql.VarChar(20), noProduksi);
  req.input("ns", sql.VarChar(20), noLabel);

  await req.query(`
    DELETE FROM ${out.table} WHERE NoProduksi = @np AND ${out.labelCol} = @ns
  `);

  return { noProduksi, noLabel, kategori: cat };
}

// ── Reject produksi (CCAkhirProduksi_Reject: NoProduksi, Tebal, Lebar, Panjang, JmlhBatang, M3, IdUOMTblLebar, IdUOMPanjang,
//    IdJenisKayu, IdGrade, NoSPK) ──
// MstUOM: 1 = mm, 2 = cm, 3 = inch, 4 = feet, 5 = meter.
// Tebal/lebar: mm atau inch; panjang: mm (default), feet, atau meter.
const REJECT_UOM_LEBAR = [1, 3];
const REJECT_UOM_PANJANG = [1, 4, 5];

function parseRejectDims({ tebal, lebar, panjang, jmlhBatang, idUOMTblLebar, idUOMPanjang, idJenisKayu, idGrade, noSPK }, withJumlah = true) {
  const t = Number(tebal), l = Number(lebar), p = Number(panjang), j = Number(jmlhBatang);
  const uomL = Number(idUOMTblLebar ?? 1), uomP = Number(idUOMPanjang ?? 1);
  const bad = (v) => !Number.isInteger(v) || v <= 0;
  if (bad(t) || bad(l) || bad(p) || (withJumlah && bad(j))) {
    const err = new Error("Tebal, lebar, panjang, dan jumlah batang harus berupa bilangan bulat lebih dari 0");
    err.status = 400;
    throw err;
  }
  if (!REJECT_UOM_LEBAR.includes(uomL) || !REJECT_UOM_PANJANG.includes(uomP)) {
    const err = new Error("Satuan tebal/lebar atau panjang tidak valid");
    err.status = 400;
    throw err;
  }
  // NULL = reject tanpa jenis kayu (data lama).
  const jk = idJenisKayu == null || idJenisKayu === "" ? null : Number(idJenisKayu);
  if (jk !== null && bad(jk)) {
    const err = new Error("Jenis kayu tidak valid");
    err.status = 400;
    throw err;
  }
  // NULL = reject tanpa grade (data lama, atau Barang Jadi yang tidak bergrade).
  const gr = idGrade == null || idGrade === "" ? null : Number(idGrade);
  if (gr !== null && bad(gr)) {
    const err = new Error("Grade tidak valid");
    err.status = 400;
    throw err;
  }
  // NULL = reject tanpa SPK.
  const spk = String(noSPK ?? "").trim() || null;
  if (spk !== null && spk.length > 20) {
    const err = new Error("No SPK tidak valid");
    err.status = 400;
    throw err;
  }
  return { t, l, p, j, uomL, uomP, jk, gr, spk };
}

/** Faktor UOM paritas M3_AGG: lebar 3 (inch) → 645.16, panjang 4 (feet) → 304.8; meter → 1000. */
const REJECT_FAKTOR = `CASE WHEN @ul = 3 THEN 645.16 ELSE 1 END
      * CASE @up WHEN 4 THEN 304.8 WHEN 5 THEN 1000 ELSE 1 END`;
const REJECT_M3_EXPR = `ROUND(@t * @l * @p * @j / 1000000000.0 * ${REJECT_FAKTOR}, 4)`;
const REJECT_M3_TOTAL_EXPR = `ROUND(@t * @l * @p * @tot / 1000000000.0 * ${REJECT_FAKTOR}, 4)`;

function rejectRequest(pool, noProduksi, { t, l, p, j, uomL, uomP, jk, gr, spk }) {
  const req = pool.request();
  req.input("np", sql.VarChar(13), noProduksi);
  req.input("t", sql.Int, t);
  req.input("l", sql.Int, l);
  req.input("p", sql.Int, p);
  req.input("j", sql.Int, j ?? 0);
  req.input("ul", sql.Int, uomL);
  req.input("up", sql.Int, uomP);
  req.input("jk", sql.Int, jk);
  req.input("gr", sql.Int, gr);
  req.input("spk", sql.VarChar(20), spk);
  return req;
}

/** Tambah reject (M3 dihitung otomatis); ukuran + satuan yang sama digabung (batang ditambah). */
async function addReject(body) {
  const { noProduksi } = body;
  const d = parseRejectDims(body);
  const tanggal = await getTanggalProduksi(noProduksi);
  if (!tanggal) {
    const err = new Error(`Produksi '${noProduksi}' tidak ditemukan`);
    err.status = 404;
    throw err;
  }
  await assertPeriodeTerbuka(tanggal);
  const pool = await poolPromise;
  const req = rejectRequest(pool, noProduksi, d);
  await req.query(`
    DECLARE @tot INT;
    SELECT @tot = JmlhBatang + @j FROM CCAkhirProduksi_Reject
    WHERE NoProduksi = @np AND Tebal = @t AND Lebar = @l AND Panjang = @p
      AND IdUOMTblLebar = @ul AND IdUOMPanjang = @up
      AND ISNULL(IdJenisKayu, 0) = ISNULL(@jk, 0) AND ISNULL(IdGrade, 0) = ISNULL(@gr, 0) AND ISNULL(NoSPK, '') = ISNULL(@spk, '');
    IF @tot IS NOT NULL
      UPDATE CCAkhirProduksi_Reject
      SET JmlhBatang = @tot,
          M3 = ${REJECT_M3_TOTAL_EXPR}
      WHERE NoProduksi = @np AND Tebal = @t AND Lebar = @l AND Panjang = @p
        AND IdUOMTblLebar = @ul AND IdUOMPanjang = @up
        AND ISNULL(IdJenisKayu, 0) = ISNULL(@jk, 0) AND ISNULL(IdGrade, 0) = ISNULL(@gr, 0) AND ISNULL(NoSPK, '') = ISNULL(@spk, '')
    ELSE
      INSERT INTO CCAkhirProduksi_Reject (NoProduksi, Tebal, Lebar, Panjang, JmlhBatang, M3, IdUOMTblLebar, IdUOMPanjang, IdJenisKayu, IdGrade, NoSPK)
      VALUES (@np, @t, @l, @p, @j, ${REJECT_M3_EXPR}, @ul, @up, @jk, @gr, @spk);
  `);
    return { noProduksi, tebal: d.t, lebar: d.l, panjang: d.p, jmlhBatang: d.j, idUOMTblLebar: d.uomL, idUOMPanjang: d.uomP, idJenisKayu: d.jk, idGrade: d.gr, noSPK: d.spk };
}

async function removeReject(body) {
  const { noProduksi } = body;
  const d = parseRejectDims({ ...body, idUOMTblLebar: 1, idUOMPanjang: 1 }, false); // UOM tidak divalidasi saat hapus
  await assertPeriodeTerbuka(await getTanggalProduksi(noProduksi));
  const pool = await poolPromise;
  const req = rejectRequest(pool, noProduksi, d);
  // Baris lama bisa ber-UOM NULL (dibuat sebelum kolom UOM dipakai) → cocokkan null-safe,
  // dan pakai UOM apa adanya dari body (tanpa default) agar NULL tetap NULL.
  const rawUom = (v) => (v == null || v === "" ? null : Number(v));
  req.parameters.ul.value = rawUom(body.idUOMTblLebar);
  req.parameters.up.value = rawUom(body.idUOMPanjang);
  await req.query(`
    DELETE FROM CCAkhirProduksi_Reject
    WHERE NoProduksi = @np AND Tebal = @t AND Lebar = @l AND Panjang = @p
      AND ISNULL(IdUOMTblLebar, 0) = ISNULL(@ul, 0)
      AND ISNULL(IdUOMPanjang, 0) = ISNULL(@up, 0)
      AND ISNULL(IdJenisKayu, 0) = ISNULL(@jk, 0) AND ISNULL(IdGrade, 0) = ISNULL(@gr, 0) AND ISNULL(NoSPK, '') = ISNULL(@spk, '')
  `);
  return { noProduksi };
}

// ── Stok Item: label input (master) yang belum dipakai, dikelompokkan per jenis ──
const STOK_MASTERS = {
  BARANGJADI: { table: "BarangJadi_h", col: "NoBJ", uomLebar: null, uomPanjang: null },
  CCAKHIR: { table: "CCAkhir_h", col: "NoCCAkhir", uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  FJ: { table: "FJ_h", col: "NoFJ", uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  LAMINATING: { table: "Laminating_h", col: "NoLaminating", uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  MOULDING: { table: "Moulding_h", col: "NoMoulding", uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
  REPROSES: { table: "Reproses_h", col: "NoReproses", uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang", flags: false },
  SANDING: { table: "Sanding_h", col: "NoSanding", uomLebar: "IdUOMTblLebar", uomPanjang: "IdUOMPanjang" },
};

function stokMaster(tipe) {
  const type = normalizeType(tipe);
  const mapping = STOK_MASTERS[type];
  if (!mapping) {
    const err = new Error("Tipe stok tidak valid");
    err.status = 400;
    throw err;
  }
  return { type, ...mapping };
}

/**
 * Berat (m³) per label: agregat seluruh baris *_d × faktor UOM header label
 * (paritas M3_AGG getDetail — 645.16 utk UOM lebar 3, 304.8 utk UOM panjang 4),
 * dibulatkan 4 desimal. Alias tabel master harus "A". Kolom UOM null → faktor 1.
 */
function stokM3Apply(m) {
  const detail = m.table.replace(/_h$/, "_d");
  return `
    OUTER APPLY (
      SELECT ISNULL(ROUND(
        SUM(
          COALESCE(TRY_CONVERT(DECIMAL(18,4), D.Tebal), 0) *
          COALESCE(TRY_CONVERT(DECIMAL(18,4), D.Lebar), 0) *
          COALESCE(TRY_CONVERT(DECIMAL(18,4), D.Panjang), 0) *
          COALESCE(TRY_CONVERT(DECIMAL(18,4), D.JmlhBatang), 0) / 1000000000.0
        ) *
        ${m.uomLebar ? `CASE WHEN A.${m.uomLebar} = 3 THEN 645.16 ELSE 1 END *` : ""} 
        ${m.uomPanjang ? `CASE WHEN A.${m.uomPanjang} = 4 THEN 304.8 ELSE 1 END` : "1"}, 4, 1), 0) AS M3
      FROM ${detail} D
      WHERE D.${m.col} = A.${m.col}
    ) AGG`;
}

async function getStok(tipe) {
  const m = stokMaster(tipe);
  const pool = await poolPromise;
  const result = await pool.request().query(`
    SELECT
      ISNULL(A.IdJenisKayu, 0) AS IdJenisKayu,
      ISNULL(B.Jenis, 'Tanpa Jenis') AS Jenis,
      COUNT(*) AS Jumlah,
      MIN(A.DateCreate) AS TanggalTertua,
      SUM(AGG.M3) AS BeratM3
    FROM ${m.table} A
    LEFT JOIN MstJenisKayu B ON B.IdJenisKayu = A.IdJenisKayu
    ${stokM3Apply(m)}
    WHERE A.DateUsage IS NULL
    GROUP BY ISNULL(A.IdJenisKayu, 0), ISNULL(B.Jenis, 'Tanpa Jenis')
    ORDER BY ISNULL(B.Jenis, 'Tanpa Jenis')
  `);
  return result.recordset;
}

async function getStokLabels(tipe, idJenis) {
  const m = stokMaster(tipe);
  const pool = await poolPromise;
  const req = pool.request();
  req.input("idj", sql.Int, idJenis == null || idJenis === "" ? 0 : Number(idJenis));
  const result = await req.query(`
    SELECT TOP 500
      A.${m.col} AS Label,
      A.DateCreate AS Tanggal,
      ${m.flags === false ? "0" : "ISNULL(A.IsRepair, 0)"} AS IsRepair,
      ${m.flags === false ? "0" : "ISNULL(A.IsReproses, 0)"} AS IsReproses,
      ${m.flags === false ? "0" : "ISNULL(A.HasilDariReproses, 0)"} AS HasilDariReproses,
      AGG.M3 AS BeratM3,
      ISNULL(SUM(AGG.M3) OVER(), 0) AS TotalM3,
      COUNT(*) OVER() AS TotalJumlah
    FROM ${m.table} A
    ${stokM3Apply(m)}
    WHERE A.DateUsage IS NULL
      AND ((@idj = 0 AND A.IdJenisKayu IS NULL) OR A.IdJenisKayu = @idj)
    ORDER BY A.DateCreate, A.${m.col}
  `);
  return result.recordset;
}

module.exports = {
  getMesinList,
  getHistory,
  getDetail,
  getStok,
  getStokLabels,
  getNextNoProduksi,
  getNextNoLabel,
  getMasterOptions,
  getOperators,
  saveHeader,
  createLabel,
  getOrgTelly,
  addInput,
  removeInput,
  simpanInput,
  batalInput,
  addOutput,
  removeOutput,
  addReject,
  removeReject,
  updateHeader,
  gantiHeader,
  deleteHeader,
  getHeader,
};
