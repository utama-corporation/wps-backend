// Tes SO Stick Patah tanpa database: validasi, smart update, route & izin, laporan.
const path = require("path");
const Module = require("module");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const queries = [];
let existingRows = [];
let headRow = { Tanggal: "2026-10-15", Catatan: "x" };

class Request {
  constructor() {
    this.params = {};
  }
  input(k, _t, v) {
    this.params[k] = v;
    return this;
  }
  async query(q) {
    queries.push({ q, params: this.params });
    if (q.includes("FROM dbo.StickPatah_h WITH (UPDLOCK, HOLDLOCK) WHERE NoStickPatah")) return { recordset: [headRow] };
    if (q.includes("SELECT KodeDivisi,")) return { recordset: existingRows };
    if (q.includes("MAX(CAST(SUBSTRING")) return { recordset: [{ n: 41 }] };
    return { recordset: [] };
  }
}
class Transaction {
  async begin() {}
  async commit() {}
  async rollback() {}
}
const T = () => "T";
const fakeDb = {
  sql: { Request, Transaction, VarChar: T, Int: "Int", Date: "Date", Bit: "Bit" },
  poolPromise: Promise.resolve({ request: () => new Request() }),
};
const fakeMinio = { presignedUrl: async () => null, removeObject: async () => {}, putImage: async (n) => n };

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.endsWith("core/config/db")) return fakeDb;
  if (request.endsWith("core/utils/minio-client")) return fakeMinio;
  return origLoad.call(this, request, parent, isMain);
};

const svc = require(path.join(root, "src/modules/stick-patah/stick-patah-service.js"));
const cfg = require(path.join(root, "src/modules/stick-patah/stick-patah-config.js"));
const report = require(path.join(root, "src/modules/stick-patah/stick-patah-report.js"));

(async () => {
  // Config: kode unik, kelompok rangkuman hanya memakai kode yang ada.
  {
    const kode = cfg.DIVISI.map((d) => d.kode);
    assert.equal(new Set(kode).size, kode.length, "kode divisi unik");
    for (const g of cfg.RANGKUMAN) {
      assert(cfg.WARNA.some((w) => w.kode === g.warna));
      for (const k of g.divisi) assert(kode.includes(k), `kode ${k} ada di DIVISI`);
    }
    console.log("PASS config: kode divisi unik dan rangkuman konsisten");
  }

  // Validasi: tanggal wajib, divisi dikenal, angka bulat >= 0, baris kosong dibuang.
  {
    const { validate } = svc._test;
    assert.throws(() => validate({ rows: [] }), /Tanggal SO harus diisi/);
    assert.throws(() => validate({ tanggal: "2026-02-30", rows: [] }), /Tanggal SO/);
    assert.throws(() => validate({ tanggal: "2026-10-15", rows: [{ kodeDivisi: "X" }] }), /tidak dikenal/);
    assert.throws(() => validate({ tanggal: "2026-10-15", rows: [{ kodeDivisi: "FJ1", merah: 1.5 }] }), /bilangan bulat/);
    assert.throws(() => validate({ tanggal: "2026-10-15", rows: [{ kodeDivisi: "FJ1" }, { kodeDivisi: "fj1" }] }), /dua kali/);
    const v = validate({
      tanggal: "2026-10-15",
      catatan: "  ",
      rows: [{ kodeDivisi: "fj2", merah: "3" }, { kodeDivisi: "SAWMILL" }, { kodeDivisi: "SLP", keterangan: "Pendek" }],
    });
    assert.equal(v.catatan, null);
    assert.deepEqual([...v.rows.keys()], ["FJ2", "SLP"], "baris kosong dibuang, kode dinormalkan");
    assert.equal(v.rows.get("FJ2").Merah, 3);
    console.log("PASS validasi: tanggal, divisi, angka, baris kosong");
  }

  // Nomor berikutnya SP.000042.
  {
    queries.length = 0;
    const r = await svc.create({ tanggal: "2026-10-15", rows: [{ kodeDivisi: "STICK", merah: 2 }] }, "u");
    assert.equal(r.noStickPatah, "SP.000042");
    assert(queries.some((x) => x.q.includes("INSERT INTO dbo.StickPatah_d") && x.params.Merah === 2));
    console.log("PASS create: nomor SP.000042 dan detail tersimpan");
  }

  // Smart update: hanya baris berubah yang ditulis; tidak berubah = tanpa tulis.
  {
    existingRows = [
      { KodeDivisi: "STICK", Hijau: 0, Biru: 0, Hitam: 0, Merah: 2, Kuning: 0, Keterangan: "Patah" },
      { KodeDivisi: "FJ2", Hijau: 0, Biru: 0, Hitam: 0, Merah: 1, Kuning: 0, Keterangan: null },
      { KodeDivisi: "MLD1", Hijau: 0, Biru: 0, Hitam: 0, Merah: 1, Kuning: 0, Keterangan: null },
    ];
    const same = { tanggal: "2026-10-15", catatan: "x", rows: [
      { kodeDivisi: "STICK", merah: 2, keterangan: "Patah" },
      { kodeDivisi: "FJ2", merah: 1 },
      { kodeDivisi: "MLD1", merah: 1 },
    ] };
    queries.length = 0;
    const r0 = await svc.update("SP.000001", same, "u");
    assert.equal(r0.changed, false);
    assert(!queries.some((x) => /^\s*(INSERT|UPDATE|DELETE)/.test(x.q)), "tanpa tulis");

    queries.length = 0;
    const r1 = await svc.update("SP.000001", { ...same, rows: [
      { kodeDivisi: "STICK", merah: 2, keterangan: "Patah" },
      { kodeDivisi: "FJ2", merah: 4 },
      { kodeDivisi: "SLP", hitam: 3 },
    ] }, "u");
    assert.equal(r1.changed, true);
    const writes = queries.filter((x) => /^\s*(INSERT|UPDATE|DELETE)/.test(x.q));
    assert.deepEqual(
      writes.map((x) => `${x.q.trim().split(/\s+/)[0]} ${x.params.div ?? "H"}`),
      ["UPDATE FJ2", "INSERT SLP", "DELETE MLD1", "UPDATE H"],
    );
    console.log("PASS update: hanya baris berubah (FJ2 ubah, SLP baru, MLD1 hapus)");
  }

  // Rangkuman: kelompok config + divisi lain yang punya data ikut tampil.
  {
    const rows = [
      { Bulan: 10, KodeDivisi: "STICK", Hijau: 0, Biru: 0, Hitam: 0, Merah: 2, Kuning: 0 },
      { Bulan: 9, KodeDivisi: "FJ2", Hijau: 0, Biru: 0, Hitam: 0, Merah: 7, Kuning: 0 },
      { Bulan: 9, KodeDivisi: "FJ1", Hijau: 1, Biru: 0, Hitam: 0, Merah: 0, Kuning: 0 },
    ];
    const { groups, val } = report._test.buildGroups(rows);
    const merah = groups.find((g) => g.warna.kode === "MERAH");
    assert(merah.divisi.some((d) => d.kode === "STICK"), "Kru Stick merah ikut ditampilkan");
    const hijau = groups.find((g) => g.warna.kode === "HIJAU");
    assert.deepEqual(hijau.divisi.map((d) => d.kode), ["FJ1"], "warna di luar config yang berisi data ikut tampil");
    assert(!groups.some((g) => g.warna.kode === "BIRU"), "warna tanpa data dan tanpa config tidak tampil");
    assert.equal(val(9, "FJ2", "Merah"), 7);
    const html = report._test.rangkumanHtml(2026, rows);
    assert(html.includes("HITAM") && html.includes("MERAH") && html.includes("KUNING"));
    assert(html.includes("<svg"), "ada grafik");
    console.log("PASS rangkuman: kelompok warna, data tidak hilang, grafik");
  }

  // Laporan SO: keterangan otomatis "Patah" bila berisi, total benar, teks di-escape.
  {
    const so = {
      noStickPatah: "SP.000001",
      tanggal: "2026-10-15",
      catatan: "<b>x</b>",
      rows: [
        { nama: "Kru Stick (SGR)", hijau: 0, biru: 0, hitam: 0, merah: 2, kuning: 0, keterangan: "" },
        { nama: "Finger Joint 2", hijau: 0, biru: 0, hitam: 0, merah: 1, kuning: 0, keterangan: "Pendek" },
        { nama: "Sawmill", hijau: 0, biru: 0, hitam: 0, merah: 0, kuning: 0, keterangan: "" },
      ],
    };
    const html = report._test.soHtml(so, []);
    assert(html.includes("&lt;b&gt;x&lt;/b&gt;"), "catatan di-escape");
    assert(html.includes(">Patah<") && html.includes(">Pendek<") && html.includes(">-<"));
    assert(html.includes("15 Oktober 2026"));
    assert(/TOTAL<\/td>(<td class="c">\d+<\/td>){3}<td class="c">3<\/td>/.test(html), "total merah 3");
    console.log("PASS laporan SO: keterangan, total, escape");
  }

  // Watermark: jam WIB walau server berjalan di UTC.
  {
    const { waktu } = require(path.join(root, "src/modules/stick-patah/stick-patah-upload.js"))._test;
    assert.equal(waktu(new Date("2026-12-14T03:05:00Z")), "14/12/2026 10:05");
    assert.equal(waktu(new Date("2026-12-14T17:30:00Z")), "15/12/2026 00:30", "lewat tengah malam WIB");
    console.log("PASS watermark: jam WIB");
  }

  // Route: izin per aksi; laporan terdaftar di kategori ST.
  {
    const src = require("fs").readFileSync(path.join(root, "src/modules/stick-patah/stick-patah-routes.js"), "utf8");
    for (const [m, p, perm] of [
      ["get", "/config", "read"], ["get", "/", "read"], ["get", "/:no/pdf", "read"], ["get", "/:no", "read"],
      ["post", "/", "create"], ["put", "/:no", "update"], ["delete", "/:no", "delete"],
      ["post", "/:no/foto/:divisi", "update"], ["delete", "/:no/foto/:id", "update"],
    ]) {
      assert(src.includes(`router.${m}("${p}", requirePermission("stick_patah:${perm}")`), `${m} ${p} -> ${perm}`);
    }
    assert(src.indexOf('"/:no/pdf"') < src.indexOf('router.get("/:no"'), "/:no/pdf sebelum /:no");
    const kat = require(path.join(root, "src/modules/laporan/kategori-map.js"));
    assert.equal(kat["so-stick-patah"], "st");
    assert.equal(kat["rangkuman-stick-patah"], "st");
    console.log("PASS routes: izin per aksi, laporan kategori ST");
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
