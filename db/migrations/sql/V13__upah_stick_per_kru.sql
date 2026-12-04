/* Upah stick per kru: satu Label ST (satu bundle) bisa dikerjakan beberapa
 * kru stick, masing-masing dengan jumlah tingkatnya sendiri.
 *
 * ST_UpahStickKru: satu baris per kru per label.
 *   UpahStick = snapshot tarif label x JumlahTingkat kru (NULL bila tarif
 *   belum bisa dihitung; alasannya tetap di ST_h.KeteranganUpahStick).
 *
 * ST_h tetap menyimpan nilai PER LABEL: JenisBundleStick, TarifUpahStick,
 * KeteranganUpahStick, serta TOTAL: JumlahTingkat = jumlah tingkat semua kru,
 * UpahStick = jumlah upah semua kru. ST_h.IdStickBy (Stick By di label cetak)
 * tidak diubah.
 *
 * FK ON DELETE CASCADE: label yang dihapus dari aplikasi mana pun (termasuk
 * aplikasi Java yang langsung DELETE ST_h) ikut menghapus baris kru-nya.
 *
 * Data lama: label yang sudah punya JumlahTingkat + IdStickBy dipindah
 * menjadi satu baris kru dengan nilai yang sama. Aman dijalankan ulang. */

IF OBJECT_ID(N'dbo.ST_UpahStickKru', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ST_UpahStickKru (
    NoST          VARCHAR(13)    NOT NULL,
    NoUrut        INT            NOT NULL,
    IdStickBy     INT            NOT NULL,
    JumlahTingkat INT            NOT NULL,
    UpahStick     DECIMAL(18, 2) NULL,
    CONSTRAINT PK_ST_UpahStickKru PRIMARY KEY (NoST, NoUrut),
    CONSTRAINT FK_ST_UpahStickKru_ST_h FOREIGN KEY (NoST)
      REFERENCES dbo.ST_h (NoST) ON DELETE CASCADE,
    CONSTRAINT UQ_ST_UpahStickKru_Kru UNIQUE (NoST, IdStickBy),
    CONSTRAINT CK_ST_UpahStickKru_Tingkat CHECK (JumlahTingkat BETWEEN 0 AND 999)
  );
  CREATE INDEX IX_ST_UpahStickKru_StickBy ON dbo.ST_UpahStickKru (IdStickBy);
END;

INSERT INTO dbo.ST_UpahStickKru (NoST, NoUrut, IdStickBy, JumlahTingkat, UpahStick)
SELECT h.NoST, 1, h.IdStickBy, h.JumlahTingkat, h.UpahStick
FROM dbo.ST_h h
WHERE h.JumlahTingkat IS NOT NULL
  AND h.IdStickBy IS NOT NULL
  AND h.JumlahTingkat BETWEEN 0 AND 999
  AND NOT EXISTS (SELECT 1 FROM dbo.ST_UpahStickKru k WHERE k.NoST = h.NoST);
