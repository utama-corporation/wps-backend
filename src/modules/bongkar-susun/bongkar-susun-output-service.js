const { sql, poolPromise } = require("../../core/config/db");
const { assertPeriodeTerbuka } = require("../../core/utils/periode-lock");
const { TIPE_CONFIG, TIPE_URUT, configByLabel } = require("./bongkar-susun-service");

/* ============================================================
 * OUTPUT BONGKAR SUSUN — label output dibuat langsung dari layar
 * Bongkar Susun. Aturan (keputusan user):
 *  - jumlah batang per tebal × lebar × panjang output HARUS sama dengan input;
 *  - jenis kayu dan grade output mengikuti input;
 *  - SPK tidak membedakan batang: dipilih user per label output.
 * Input baru, label output dan tautannya disimpan dalam SATU transaksi.
 * ==========================================================*/

const MAKS_LABEL_OUTPUT = 200;
const MAKS_LABEL_INPUT = 500;

const STATUS = [
  ["IsReject", "Reject"],
  ["IsRepair", "Repair"],
  ["IsReproses", "Reproses"],
  ["HasilDariReproses", "Hasil reproses"],
];
const UOM = ["IdUOMTblLebar", "IdUOMPanjang"];

const WIP = {
  kunci: ["IdJenisKayu", "IdGrade", ...UOM, ...STATUS.map((s) => s[0])],
  salin: [
    "IdJenisKayu", "IdGrade", ...UOM, "NoSPK", "NoSPKAsal", ...STATUS.map((s) => s[0]),
    "IdWarehouse", "IdFJProfile", "IdFisik", "IdLokasi",
  ],
  grade: { join: "LEFT JOIN MstGrade g ON g.IdGrade = h.IdGrade", nama: "g.NamaGrade" },
  jam: true,
};

/**
 * Per tipe: `kunci` = kolom header yang membedakan kelompok, `salin` = kolom
 * yang disalin dari label input. Sengaja TIDAK disalin: kolom upah stick
 * (supaya upah tidak terhitung dua kali), NoSPKTujuan, dan IsLembur.
 */
const ATURAN = {
  st: {
    kunci: ["IdJenisKayu", ...UOM, "IsUpah"],
    salin: [
      "IdJenisKayu", "NoKayuBulat", ...UOM, "NoSPK", "IsUpah", "StartKering",
      "IsSticked", "IdLokasi", "IsBagusKulit", "IsSLP",
    ],
    izin: "label_st:create",
  },
  s4s: { ...WIP, salin: [...WIP.salin, "IdWarna"], izin: "label_s4s:create" },
  fj: { ...WIP, salin: [...WIP.salin, "IsSisa"], izin: "label_fj:create" },
  moulding: { ...WIP, izin: "label_mld:create" },
  laminating: { ...WIP, izin: "label_lmt:create" },
  ccAkhir: { ...WIP, izin: "label_cca:create" },
  sanding: { ...WIP, izin: "label_snd:create" },
  packing: {
    kunci: ["IdJenisKayu", "IdBarangJadi", ...STATUS.map((s) => s[0])],
    salin: [
      "IdJenisKayu", "IdBarangJadi", "NoSPK", "NoSPKAsal", ...STATUS.map((s) => s[0]),
      "IsSisa", "IdWarehouse", "IdFJProfile", "IdLokasi",
    ],
    grade: { join: "LEFT JOIN MstBarangJadi g ON g.IdBarangJadi = h.IdBarangJadi", nama: "g.NamaBarangJadi" },
    jam: true,
    izin: "label_bj:create",
  },
};

const PREFIX = {};
const CFG = {};
for (const [huruf, cfg] of Object.entries(TIPE_CONFIG)) {
  PREFIX[cfg.tipe] = huruf;
  CFG[cfg.tipe] = cfg;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const teks = (v) => (v == null || v === false ? "" : String(v).trim());
const angka = (v) => Math.round((Number(v) || 0) * 10000) / 10000;
const kunciUkuran = (r) => [r.tebal, r.lebar, r.panjang].map(angka).join("x");
const tampil = (v) => String(angka(v)).replace(".", ",");
const ymd = (d) => {
  const x = new Date(d);
  const p = (n) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
};
const jamWib = () =>
  new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Jakarta", hour12: false });

/** `{tipe: [label]}` dari klien → huruf besar, unik, dan tipenya benar. */
function rapikanInput(input) {
  const hasil = {};
  let jumlah = 0;
  for (const tipe of TIPE_URUT) {
    const daftar = Array.isArray(input?.[tipe]) ? input[tipe] : [];
    const label = [...new Set(daftar.map((v) => teks(v).toUpperCase()).filter(Boolean))];
    for (const l of label) {
      if (configByLabel(l)?.tipe !== tipe) throw httpError(400, `Label ${l} tidak sesuai`);
    }
    jumlah += label.length;
    hasil[tipe] = label;
  }
  if (jumlah > MAKS_LABEL_INPUT) throw httpError(400, `Maksimal ${MAKS_LABEL_INPUT} label input sekali simpan`);
  return hasil;
}

function daftarParam(req, label) {
  return label
    .map((l, i) => {
      req.input(`l${i}`, sql.VarChar(50), l);
      return `@l${i}`;
    })
    .join(", ");
}

/**
 * Batang input dan output per kelompok (jenis/grade) per ukuran. `baru` =
 * label hasil scan yang belum tersimpan; `buat` membuat Request (pool/transaksi).
 */
async function hitungKelompok(buat, no, baru) {
  const kelompok = [];
  for (const tipe of TIPE_URUT) {
    const cfg = CFG[tipe];
    const aturan = ATURAN[tipe];
    const req = buat();
    req.input("no", sql.VarChar(50), no);
    const tambahan = baru[tipe]?.length
      ? `UNION SELECT ${cfg.col} FROM ${cfg.h} WHERE ${cfg.col} IN (${daftarParam(req, baru[tipe])})`
      : "";
    const kolom = [...new Set([...aturan.kunci, "NoSPK"])];
    // Packing tidak menyimpan satuan ukuran.
    const satuan = tipe === "packing" ? ["NULL", "NULL"] : ["h.IdUOMTblLebar", "h.IdUOMPanjang"];
    const { recordset } = await req.query(`
      SELECT x.arah, x.label, k.Jenis AS namaJenis, ${aturan.grade ? aturan.grade.nama : "NULL"} AS namaGrade,
        ${satuan[0]} AS uomLebar, ${satuan[1]} AS uomPanjang,
        ${kolom.map((c) => `h.${c}`).join(", ")}, d.Tebal, d.Lebar, d.Panjang, d.JmlhBatang
      FROM (
        SELECT 'in' AS arah, m.label FROM (
          SELECT ${cfg.col} AS label FROM ${cfg.input} WHERE NoBongkarSusun = @no ${tambahan}
        ) m
        UNION ALL
        SELECT 'out', ${cfg.col} FROM ${cfg.output} WHERE NoBongkarSusun = @no
      ) x
      JOIN ${cfg.h} h ON h.${cfg.col} = x.label
      JOIN ${cfg.d} d ON d.${cfg.col} = x.label
      LEFT JOIN MstJenisKayu k ON k.IdJenisKayu = h.IdJenisKayu
      ${aturan.grade ? aturan.grade.join : ""}
      ORDER BY x.arah, x.label, d.NoUrut
    `);

    const peta = new Map();
    for (const r of recordset) {
      const kunci = aturan.kunci.map((c) => teks(r[c])).join("|");
      let g = peta.get(kunci);
      if (!g) {
        g = {
          tipe,
          kunci,
          jenis: teks(r.namaJenis) || "-",
          grade: teks(r.namaGrade),
          status: STATUS.filter(([c]) => r[c] === true).map((s) => s[1]).join(", "),
          ukuran: new Map(),
          batangPerLabel: new Map(),
          spkLabel: new Map(),
          isiLabel: new Map(),
          isiKeluar: new Map(),
        };
        peta.set(kunci, g);
      }
      g.spkLabel.set(r.label, teks(r.NoSPK));
      const ukuran = { tebal: angka(r.Tebal), lebar: angka(r.Lebar), panjang: angka(r.Panjang) };
      const k = kunciUkuran(ukuran);
      if (!g.ukuran.has(k)) g.ukuran.set(k, { ...ukuran, input: 0, output: 0 });
      const pcs = Number(r.JmlhBatang) || 0;
      if (r.arah === "in") {
        g.ukuran.get(k).input += pcs;
        g.batangPerLabel.set(r.label, (g.batangPerLabel.get(r.label) || 0) + pcs);
      } else {
        g.ukuran.get(k).output += pcs;
      }
      const isi = r.arah === "in" ? g.isiLabel : g.isiKeluar;
      if (!isi.has(r.label)) isi.set(r.label, []);
      isi.get(r.label).push({ ...ukuran, batang: pcs, uomLebar: r.uomLebar, uomPanjang: r.uomPanjang });
    }
    kelompok.push(...peta.values());
  }
  return kelompok;
}

/** SPK label input di kelompok ini, batang terbanyak dulu. */
function spkInput(g) {
  const batang = new Map();
  for (const [label, pcs] of g.batangPerLabel) {
    const spk = g.spkLabel.get(label);
    if (spk) batang.set(spk, (batang.get(spk) || 0) + pcs);
  }
  return [...batang].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([spk]) => spk);
}

async function spkAktif(req) {
  const { recordset } = await req.query("SELECT NoSPK FROM MstSPK_h WHERE [Enable] = 1 ORDER BY NoSPK DESC");
  return recordset.map((r) => teks(r.NoSPK)).filter(Boolean);
}

/** POST alokasi — hanya membaca: sisa batang yang masih harus dibuatkan output. */
async function alokasi(no, body) {
  const baru = rapikanInput(body?.input);
  const pool = await poolPromise;
  const ada = await pool.request().input("no", sql.VarChar(50), no)
    .query(`SELECT 1 AS x FROM BongkarSusun_h WHERE NoBongkarSusun = @no`);
  if (!ada.recordset.length) throw httpError(404, `Bongkar Susun ${no} tidak ditemukan.`);
  const kelompok = await hitungKelompok(() => pool.request(), no, baru);
  const data = kelompok.map(({ batangPerLabel, spkLabel, isiLabel, isiKeluar, ukuran, ...g }) => ({
    ...g,
    spk: spkInput({ batangPerLabel, spkLabel }).join(", "),
    spkInput: spkInput({ batangPerLabel, spkLabel }),
    label: [...isiLabel].map(([label, isi]) => ({
      label,
      spk: spkLabel.get(label),
      baru: baru[g.tipe].includes(teks(label).toUpperCase()),
      ukuran: isi,
    })),
    labelKeluar: [...isiKeluar].map(([label, isi]) => ({ label, spk: spkLabel.get(label), ukuran: isi })),
    ukuran: [...ukuran.values()].sort(
      (a, b) => a.tebal - b.tebal || a.lebar - b.lebar || a.panjang - b.panjang,
    ),
  }));
  return { data, spkAktif: await spkAktif(pool.request()) };
}

/** Input baru: harus ada, belum terpakai, dan tidak lebih muda dari transaksi. */
async function simpanInput(tx, no, tgl, baru) {
  let total = 0;
  for (const tipe of TIPE_URUT) {
    const label = baru[tipe];
    if (!label.length) continue;
    const cfg = CFG[tipe];
    const cek = new sql.Request(tx);
    cek.input("no", sql.VarChar(50), no);
    const isi = daftarParam(cek, label);
    const { recordset } = await cek.query(`
      SELECT h.${cfg.col} AS label, h.DateUsage, h.DateCreate,
        CASE WHEN EXISTS (SELECT 1 FROM ${cfg.d} d WHERE d.${cfg.col} = h.${cfg.col}) THEN 1 ELSE 0 END AS adaDetail,
        CASE WHEN EXISTS (SELECT 1 FROM ${cfg.output} o WHERE o.${cfg.col} = h.${cfg.col} AND o.NoBongkarSusun = @no) THEN 1 ELSE 0 END AS outputSendiri
      FROM ${cfg.h} h WITH (UPDLOCK, HOLDLOCK)
      WHERE h.${cfg.col} IN (${isi})
    `);
    const peta = new Map(recordset.map((r) => [teks(r.label).toUpperCase(), r]));
    for (const l of label) {
      const r = peta.get(l);
      if (!r || !r.adaDetail) throw httpError(400, `Label ${l} Tidak ditemukan di Database`);
      if (r.outputSendiri) throw httpError(400, `Label ${l} adalah output Bongkar Susun ini`);
      if (r.DateUsage != null) throw httpError(409, `Label ${l} sudah terpakai. Muat ulang lalu periksa kembali.`);
      if (r.DateCreate && ymd(r.DateCreate) > tgl) {
        throw httpError(400, `Tgl Label lebih besar dari Tgl Bongkar Susun ${l}`);
      }
    }
    const tulis = new sql.Request(tx);
    tulis.input("no", sql.VarChar(50), no);
    tulis.input("tgl", sql.Date, tgl);
    const sasaran = daftarParam(tulis, label);
    await tulis.query(`
      INSERT INTO ${cfg.input} (NoBongkarSusun, ${cfg.col}, DateTimeSaved)
      SELECT @no, ${cfg.col}, GETDATE() FROM ${cfg.h} WHERE ${cfg.col} IN (${sasaran});
      UPDATE ${cfg.h} SET DateUsage = @tgl WHERE ${cfg.col} IN (${sasaran});
    `);
    total += label.length;
  }
  return total;
}

/**
 * SPK label output: SPK inputnya sendiri atau SPK aktif. Tablet lama tidak
 * mengirim SPK; itu hanya diterima bila inputnya tidak bercampur SPK.
 */
function pilihSpk(g, spk, aktif) {
  const asal = spkInput(g);
  const pilihan = teks(spk);
  if (!pilihan) {
    if (!asal.length) return null;
    if (spk === undefined && asal.length === 1) return asal[0];
    throw httpError(
      400,
      spk === undefined
        ? `Input ${g.jenis} punya beberapa SPK. Perbarui aplikasi untuk memilih SPK output.`
        : `SPK output ${g.jenis} belum dipilih`,
    );
  }
  if (!asal.includes(pilihan) && !aktif.includes(pilihan)) {
    throw httpError(400, `SPK ${pilihan} tidak ditemukan atau sudah tidak aktif`);
  }
  return pilihan;
}

/** Mencocokkan output dari klien dengan sisa input; melempar 400 bila tidak pas. */
function cocokkan(kelompok, output, aktif = []) {
  const peta = new Map(kelompok.map((g) => [`${g.tipe}#${g.kunci}`, g]));
  const rencana = [];
  for (const o of output) {
    const g = peta.get(`${o?.tipe}#${o?.kunci}`);
    if (!g || !g.batangPerLabel.size) {
      throw httpError(400, "Jenis atau grade output tidak ada di input. Muat ulang lalu coba kembali.");
    }
    const baris = new Map();
    for (const u of Array.isArray(o.ukuran) ? o.ukuran : []) {
      const pcs = Number(u?.batang);
      if (!Number.isInteger(pcs) || pcs <= 0) {
        throw httpError(400, "Jumlah batang setiap output harus bilangan bulat lebih dari 0");
      }
      const k = kunciUkuran(u);
      const asal = g.ukuran.get(k);
      if (!asal) throw httpError(400, `Ukuran ${k.replace(/x/g, " x ")} tidak ada di input ${g.jenis}`);
      asal.output += pcs;
      const ada = baris.get(k);
      if (ada) ada.batang += pcs;
      else baris.set(k, { tebal: asal.tebal, lebar: asal.lebar, panjang: asal.panjang, batang: pcs });
    }
    if (!baris.size) throw httpError(400, "Ada output yang belum diisi jumlah batangnya");
    rencana.push({ kelompok: g, spk: pilihSpk(g, o.spk, aktif), baris: [...baris.values()] });
  }

  const beda = [];
  for (const g of kelompok) {
    for (const u of g.ukuran.values()) {
      const sisa = u.input - u.output;
      if (sisa === 0) continue;
      beda.push(
        `${CFG[g.tipe].label} ${g.jenis} ${tampil(u.tebal)} x ${tampil(u.lebar)} x ${tampil(u.panjang)} ` +
          `${sisa > 0 ? "kurang" : "lebih"} ${Math.abs(sisa)} batang`,
      );
    }
  }
  if (beda.length) {
    const lain = beda.length > 3 ? `, dan ${beda.length - 3} ukuran lain` : "";
    throw httpError(400, `Output belum sama dengan input: ${beda.slice(0, 3).join("; ")}${lain}.`);
  }
  return rencana;
}

/** Label contoh: diutamakan yang SPK-nya sama, lalu yang batangnya terbanyak. */
const labelSumber = (g, spk) => {
  const sama = (label) => (teks(g.spkLabel.get(label)) === teks(spk) ? 1 : 0);
  return [...g.batangPerLabel].sort(
    (a, b) => sama(b[0]) - sama(a[0]) || b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
  )[0][0];
};

async function buatLabel(tx, no, tgl, idOrgTelly, rencana) {
  const nomor = {};
  const dibuat = [];
  for (const { kelompok: g, spk, baris } of rencana) {
    const cfg = CFG[g.tipe];
    const aturan = ATURAN[g.tipe];
    const huruf = PREFIX[g.tipe];
    if (nomor[g.tipe] == null) {
      // Baris MAX dikunci sampai commit: dua transaksi tidak dapat nomor sama.
      const r = await new sql.Request(tx).query(`
        SELECT ISNULL(MAX(TRY_CONVERT(INT, RIGHT(${cfg.col}, 6))), 0) AS n
        FROM ${cfg.h} WITH (UPDLOCK, HOLDLOCK) WHERE ${cfg.col} = (
          SELECT MAX(${cfg.col}) FROM ${cfg.h} WITH (UPDLOCK, HOLDLOCK) WHERE ${cfg.col} LIKE '${huruf}.%'
        )
      `);
      nomor[g.tipe] = Number(r.recordset[0].n);
    }
    nomor[g.tipe] += 1;
    const label = `${huruf}.${String(nomor[g.tipe]).padStart(6, "0")}`;

    const req = new sql.Request(tx);
    req.input("baru", sql.VarChar(50), label);
    req.input("sumber", sql.VarChar(50), labelSumber(g, spk));
    req.input("spk", sql.VarChar(50), spk);
    req.input("no", sql.VarChar(50), no);
    req.input("tgl", sql.Date, tgl);
    req.input("telly", sql.Int, idOrgTelly);
    if (aturan.jam) req.input("jam", sql.VarChar(8), jamWib());
    const nilai = baris.map((b, i) => {
      req.input(`t${i}`, sql.Float, b.tebal);
      req.input(`w${i}`, sql.Float, b.lebar);
      req.input(`p${i}`, sql.Float, b.panjang);
      req.input(`b${i}`, sql.Int, b.batang);
      return `(@baru, ${i + 1}, @t${i}, @w${i}, @p${i}, @b${i})`;
    });
    const salin = aturan.salin.join(", ");
    const nilaiSalin = aturan.salin.map((c) => (c === "NoSPK" ? "@spk" : c)).join(", ");
    const hasil = await req.query(`
      INSERT INTO ${cfg.h} (${cfg.col}, DateCreate, IdOrgTelly, HasBeenPrinted, ${aturan.jam ? "Jam, IsLembur, " : ""}${salin})
      SELECT @baru, @tgl, @telly, 0, ${aturan.jam ? "@jam, 0, " : ""}${nilaiSalin} FROM ${cfg.h} WHERE ${cfg.col} = @sumber;
      INSERT INTO ${cfg.d} (${cfg.col}, NoUrut, Tebal, Lebar, Panjang, JmlhBatang) VALUES ${nilai.join(", ")};
      INSERT INTO ${cfg.output} (NoBongkarSusun, ${cfg.col}) VALUES (@no, @baru);
      SELECT COUNT(*) AS n FROM ${cfg.h} WHERE ${cfg.col} = @baru;
    `);
    if (Number(hasil.recordset?.[0]?.n) !== 1) throw new Error(`Label ${label} gagal dibuat`);
    dibuat.push({ tipe: g.tipe, label, batang: baris.reduce((s, b) => s + b.batang, 0) });
  }
  return dibuat;
}

/**
 * POST simpan — input baru + label output dalam satu transaksi. Tidak ada yang
 * tersimpan bila salah satu gagal atau batangnya belum sama.
 */
async function simpan(no, body, { user, idUsername, izin } = {}) {
  const baru = rapikanInput(body?.input);
  const output = Array.isArray(body?.output) ? body.output : [];
  if (output.length > MAKS_LABEL_OUTPUT) {
    throw httpError(400, `Maksimal ${MAKS_LABEL_OUTPUT} label output sekali simpan`);
  }
  if (!output.length && !Object.values(baru).some((l) => l.length)) {
    throw httpError(400, "Belum ada input atau output baru untuk disimpan");
  }
  for (const tipe of new Set(output.map((o) => o?.tipe))) {
    if (!ATURAN[tipe]) throw httpError(400, "Jenis label output tidak dikenali");
    if (!izin?.has("*") && !izin?.has(ATURAN[tipe].izin)) {
      throw httpError(403, `Anda tidak punya izin membuat label ${CFG[tipe].label}`);
    }
  }

  const pool = await poolPromise;
  let idOrgTelly = null;
  if (idUsername != null && idUsername !== "") {
    const r = await pool.request().input("idu", sql.Int, Number(idUsername)).query(`
      SELECT b.IdOrgTelly FROM MstUsername a
      LEFT JOIN MstOrgTelly b ON b.NamaOrgTelly = a.FName
      WHERE a.IdUsername = @idu
    `);
    idOrgTelly = r.recordset[0]?.IdOrgTelly ?? null;
  }

  for (let percobaan = 1; ; percobaan++) {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      // Header dikunci: dua simpan pada transaksi yang sama berjalan bergantian.
      const h = await new sql.Request(tx).input("no", sql.VarChar(50), no).query(`
        SELECT Tanggal FROM BongkarSusun_h WITH (UPDLOCK, HOLDLOCK) WHERE NoBongkarSusun = @no
      `);
      if (!h.recordset.length) throw httpError(404, `Bongkar Susun ${no} tidak ditemukan.`);
      const tanggal = h.recordset[0].Tanggal;
      if (!tanggal) throw httpError(400, "Tanggal Bongkar Susun tidak valid!");
      await assertPeriodeTerbuka(tanggal, tx);
      const tgl = ymd(tanggal);

      const jumlahInput = await simpanInput(tx, no, tgl, baru);
      const kosong = Object.fromEntries(TIPE_URUT.map((t) => [t, []]));
      const kelompok = await hitungKelompok(() => new sql.Request(tx), no, kosong);
      const rencana = cocokkan(kelompok, output, output.length ? await spkAktif(new sql.Request(tx)) : []);
      const label = await buatLabel(tx, no, tgl, idOrgTelly, rencana);

      const cat = new sql.Request(tx);
      cat.input("nip", sql.NVarChar(50), user || "admin");
      cat.input("akt", sql.NVarChar(300), `Menyimpan ${jumlahInput} Input Dan ${label.length} Label Output Pada Bongkar Susun ${no} (Tablet)`);
      await cat.query(`INSERT INTO Riwayat ([Nip], [Tgl], [Aktivitas]) VALUES (@nip, GETDATE(), @akt)`);
      await tx.commit();
      return { noBongkarSusun: no, jumlahInput, label };
    } catch (err) {
      try { await tx.rollback(); } catch { /* sudah dibatalkan server */ }
      // Nomor didahului pembuat label lain, atau korban deadlock: ulangi dari awal.
      const bentrok = [2627, 2601, 1205].includes(err.number);
      if (!bentrok || percobaan >= 3) throw err;
    }
  }
}

module.exports = { alokasi, simpan, cocokkan, rapikanInput };
