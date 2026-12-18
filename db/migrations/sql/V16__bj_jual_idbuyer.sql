/* Penjualan Barang Jadi: buyer disimpan di header penjualan (boleh beda dari buyer SPK).
 * NULL = mengikuti buyer SPK, sehingga data lama tidak perlu diisi ulang.
 * Aman dijalankan berulang.
 */
IF COL_LENGTH('dbo.BJJual_h', 'IdBuyer') IS NULL
  ALTER TABLE dbo.BJJual_h ADD IdBuyer int NULL;
GO

IF OBJECT_ID('dbo.FK_BJJual_h_MstBuyer', 'F') IS NULL
  ALTER TABLE dbo.BJJual_h
    ADD CONSTRAINT FK_BJJual_h_MstBuyer FOREIGN KEY (IdBuyer) REFERENCES dbo.MstBuyer (IdBuyer);
GO
