/* Satu Penerimaan ST Pembelian bisa memakai lebih dari satu PO.
 *   PenerimaanSTPembelian_PO  = daftar PO yang dipakai penerimaan
 *   PenerimaanSTPembelian_d.NoPO = PO tempat label itu dihitung (NULL = ikut PO tunggal penerimaan)
 * Data lama (PenerimaanSTPembelian_h.NoPO) dipindahkan, lalu kolom lamanya dihapus.
 * Aman dijalankan ulang. Setelah ini jalankan ulang R__tr_Audit_PenerimaanSTPembelian_PO/_d. */

/* Penjaga: V11 (PO di label) menggantikan model ini. Menjalankan V9 SETELAH V11 akan membuat ulang
 * tabel penghubung kosong + FK gabungan yang menolak semua label ber-PO, jadi dilewati. */
IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_POSupplier')
BEGIN
  PRINT N'V9 dilewati: V11 (PO di label) sudah dijalankan.';
  SET NOEXEC ON;
END
ELSE IF OBJECT_ID(N'dbo.POSupplierST_h', N'U') IS NULL OR OBJECT_ID(N'dbo.PenerimaanSTPembelian_d', N'U') IS NULL
BEGIN
  RAISERROR(N'V9 dilewati: tabel POSupplierST_h / PenerimaanSTPembelian_d belum ada. Jalankan V3-V5 dulu.', 16, 1);
  SET NOEXEC ON;
END
GO

IF OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.PenerimaanSTPembelian_PO (
    NoPenerimaanST varchar(13) NOT NULL
      CONSTRAINT FK_PenerimaanSTPembelian_PO_h
        REFERENCES dbo.PenerimaanSTPembelian_h (NoPenerimaanST) ON DELETE CASCADE,
    NoPO varchar(13) NOT NULL
      CONSTRAINT FK_PenerimaanSTPembelian_PO_PO REFERENCES dbo.POSupplierST_h (NoPO),
    CONSTRAINT PK_PenerimaanSTPembelian_PO PRIMARY KEY (NoPenerimaanST, NoPO)
  );
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_PO_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO')
)
  CREATE INDEX IX_PenerimaanSTPembelian_PO_NoPO ON dbo.PenerimaanSTPembelian_PO (NoPO);
GO

IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_d', N'NoPO') IS NULL
  ALTER TABLE dbo.PenerimaanSTPembelian_d ADD NoPO varchar(13) NULL;
GO

/* Label hanya boleh menunjuk PO yang tertaut ke penerimaannya (NULL tidak diperiksa). */
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_PO')
  ALTER TABLE dbo.PenerimaanSTPembelian_d
    ADD CONSTRAINT FK_PenerimaanSTPembelian_d_PO
    FOREIGN KEY (NoPenerimaanST, NoPO) REFERENCES dbo.PenerimaanSTPembelian_PO (NoPenerimaanST, NoPO);
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_d_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_d')
)
  CREATE INDEX IX_PenerimaanSTPembelian_d_NoPO ON dbo.PenerimaanSTPembelian_d (NoPO);
GO

/* Pindahkan data lama: header.NoPO -> penghubung + label penerimaan itu. */
IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_h', N'NoPO') IS NOT NULL
BEGIN
  EXEC(N'
    INSERT INTO dbo.PenerimaanSTPembelian_PO (NoPenerimaanST, NoPO)
    SELECT h.NoPenerimaanST, h.NoPO
    FROM dbo.PenerimaanSTPembelian_h h
    WHERE h.NoPO IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM dbo.PenerimaanSTPembelian_PO x
        WHERE x.NoPenerimaanST = h.NoPenerimaanST AND x.NoPO = h.NoPO
      );

    UPDATE d
    SET NoPO = h.NoPO
    FROM dbo.PenerimaanSTPembelian_d d
    INNER JOIN dbo.PenerimaanSTPembelian_h h ON h.NoPenerimaanST = d.NoPenerimaanST
    WHERE d.NoPO IS NULL AND h.NoPO IS NOT NULL;
  ');
END
GO

IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_h_PO')
  ALTER TABLE dbo.PenerimaanSTPembelian_h DROP CONSTRAINT FK_PenerimaanSTPembelian_h_PO;
GO

IF EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_h_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_h')
)
  DROP INDEX IX_PenerimaanSTPembelian_h_NoPO ON dbo.PenerimaanSTPembelian_h;
GO

IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_h', N'NoPO') IS NOT NULL
  ALTER TABLE dbo.PenerimaanSTPembelian_h DROP COLUMN NoPO;
GO

SET NOEXEC OFF;
GO
