/* Laporan penjualan Barang Jadi memakai buyer yang disimpan di BJJual_h.IdBuyer;
 * bila NULL mengikuti buyer SPK. Butuh V16__bj_jual_idbuyer.sql.
 * Selain sumber buyer, isi prosedur sama dengan versi sebelumnya.
 */
CREATE OR ALTER PROCEDURE [dbo].[SP_LapPenjualanBarangJadi]
    @NoJual varchar (15)
AS
BEGIN
    SET NOCOUNT ON;

    Select A.NoBJJual, A.TglJual, A.NoSPK, F.Buyer, G.NamaBarangJadi, A.Keterangan,
                                  D.Tebal, D.Lebar, D.Panjang, Sum(D.JmlhBatang) As JmlhBatang,
                                  Sum(Round(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000,4,1)) As M3, H.Jenis
                                  From BJJual_h A
                                  Inner Join BJJual_d B On B.NoBJJual = A.NoBJJual
                                  Inner Join BarangJadi_h C On C.NoBJ = B.NoBJ
                                  Inner Join BarangJadi_d D On D.NoBJ = C.NoBJ
                                  Inner Join MstSPK_h E On E.NoSPK = A.NoSPK
                                  Inner Join MstBuyer F On F.IdBuyer = ISNULL(A.IdBuyer, E.IdBuyer)
                                  Inner Join MstBarangJadi G on G.IdBarangJadi = C.IdBarangJadi
                                  Inner Join MstJenisKayu H On H.IdJenisKayu = C.IdJenisKayu
                                  Where A.NoBJJual = @NoJual
                                  Group By A.NoBJJual, A.TglJual, A.NoSPK, F.Buyer, G.NamaBarangJadi, A.Keterangan,
                                  D.Tebal, D.Lebar, D.Panjang, D.JmlhBatang, H.Jenis
                                  Order By H.Jenis Asc
END
GO

CREATE OR ALTER PROCEDURE SP_LapJualPerProdukPerBuyer
    @StartDate date,
	@EndDate Date
AS
BEGIN
    SET NOCOUNT ON;

Select (E.Jenis +' - ' + F.NamaBarangJadi) As Product, (H.Buyer) As Pembeli, Tebal, Lebar, Panjang,
                                  Sum(JmlhBatang) As JmlhBatang, I.BJM3,
                                  (J.ProductBuyerM3) As PembeliBJM3, Floor(SUM(Tebal*Lebar*Panjang*JmlhBatang)/100000)/10000 as M3
                                  From BJJual_h A
                                  Inner Join BJJual_d B on B.NoBJJual=A.NoBJJual
                                  Inner Join BarangJadi_h C on C.NoBJ=B.NoBJ
                                  Inner Join BarangJadi_d D on D.NoBJ=C.NoBj
                                  Inner Join MstJenisKayu E on E.IdJenisKayu=C.IdJenisKayu
                                  Inner Join MstBarangJadi F on F.IdBarangJadi=C.IdBarangJadi
                                  Inner Join MstSPK_h G on G.NoSPK=A.NoSPK
                                  Inner Join MstBuyer H on H.IdBuyer = ISNULL(A.IdBuyer, G.IdBuyer)
                                  Inner Join (
                                         Select Jenis, NamaBarangJadi,
                                         Floor(SUM(Tebal*Lebar*Panjang*JmlhBatang)/100000)/10000 as BJM3
                                         from BJJual_h A
                                         Inner Join BJJual_d B on B.NoBJJual=A.NoBJJual
                                         Inner Join BarangJadi_h C on C.NoBJ=B.NoBJ
                                         Inner Join BarangJadi_d D on D.NoBJ=C.NoBj
                                         Inner Join MstJenisKayu E on E.IdJenisKayu=C.IdJenisKayu
                                         Inner Join MstBarangJadi F on F.IdBarangJadi=C.IdBarangJadi
                                         Where TglJual >= @StartDate and
                                         TglJual <=@EndDate
                                         Group By Jenis, NamaBarangJadi
                                  ) I on I.Jenis=E.Jenis and I.NamaBarangJadi=F.NamaBarangJadi
                                  Inner Join (
                                         Select E.Jenis, F.NamaBarangJadi, Buyer,
                                         Floor(SUM(Tebal*Lebar*Panjang*JmlhBatang)/100000)/10000 as ProductBuyerM3
                                         from BJJual_h A
                                         Inner Join BJJual_d B on B.NoBJJual=A.NoBJJual
                                         Inner Join BarangJadi_h C on C.NoBJ=B.NoBJ
                                         Inner Join BarangJadi_d D on D.NoBJ=C.NoBj
                                         Inner Join MstJenisKayu E on E.IdJenisKayu=C.IdJenisKayu
                                         Inner Join MstBarangJadi F on F.IdBarangJadi=C.IdBarangJadi
                                         Inner Join MstSPK_h G on G.NoSPK=A.NoSPK
                                         Inner Join MstBuyer H on H.IdBuyer = ISNULL(A.IdBuyer, G.IdBuyer)
                                         Where TglJual >= @StartDate and
                                         TglJual <=@EndDate
                                         Group By E.Jenis, F.NamaBarangJadi, Buyer
                                  ) J On J.Jenis=E.Jenis and J.NamaBarangJadi=F.NamaBarangJadi and J.Buyer=H.Buyer
                                  Where TglJual >= @StartDate and
                                  TglJual <=@EndDate
                                  Group By E.Jenis, F.NamaBarangJadi, H.Buyer, ProductBuyerM3, Tebal, Lebar, Panjang, I.BJM3
                                  Order By BJM3 Desc, ProductBuyerM3 Desc, M3 Desc

END
GO

CREATE OR ALTER PROCEDURE SP_LapJualPerBuyerPerProduk
    @StartDate date,
	@EndDate Date
AS
BEGIN
    SET NOCOUNT ON;

Select (H.Buyer) As Pembeli, (E.Jenis +' ' + F.NamaBarangJadi) As Product, Tebal, Lebar, Panjang, Sum(JmlhBatang) As JmlhBatang,
 (I.BuyerM3) As PembeliM3, (J.ProductBuyerM3) As PembeliBJM3, Floor(SUM(Tebal*Lebar*Panjang*JmlhBatang)/100000)/10000 As M3
 From BJJual_h A
 Inner Join BJJual_d B On B.NoBJJual=A.NoBJJual
 Inner Join BarangJadi_h C On C.NoBJ=B.NoBJ
 Inner Join BarangJadi_d D On D.NoBJ=C.NoBj
 Inner Join MstJenisKayu E On E.IdJenisKayu=C.IdJenisKayu
 Inner Join MstBarangJadi F On F.IdBarangJadi=C.IdBarangJadi
 Inner Join MstSPK_h G On G.NoSPK=A.NoSPK
 Inner Join MstBuyer H On H.IdBuyer = ISNULL(A.IdBuyer, G.IdBuyer)
 Inner Join (
        Select Buyer,
        Floor(SUM(Tebal*Lebar*Panjang*JmlhBatang)/100000)/10000 As BuyerM3
        From BJJual_h A
        Inner Join BJJual_d B On B.NoBJJual=A.NoBJJual
        Inner Join BarangJadi_h C On C.NoBJ=B.NoBJ
        Inner Join BarangJadi_d D On D.NoBJ=C.NoBj
        Inner Join MstJenisKayu E On E.IdJenisKayu=C.IdJenisKayu
        Inner Join MstBarangJadi F On F.IdBarangJadi=C.IdBarangJadi
        Inner Join MstSPK_h G On G.NoSPK=A.NoSPK
        Inner Join MstBuyer H On H.IdBuyer = ISNULL(A.IdBuyer, G.IdBuyer)
        Where TglJual >= @StartDate and
        TglJual <=@EndDate
        Group By Buyer
 ) I on I.Buyer=H.Buyer
 Inner Join (
        Select E.Jenis, F.NamaBarangJadi, Buyer,
        Floor(SUM(Tebal*Lebar*Panjang*JmlhBatang)/100000)/10000 As ProductBuyerM3
        From BJJual_h A
        Inner Join BJJual_d B On B.NoBJJual=A.NoBJJual
        Inner Join BarangJadi_h C On C.NoBJ=B.NoBJ
        Inner Join BarangJadi_d D On D.NoBJ=C.NoBj
        Inner Join MstJenisKayu E On E.IdJenisKayu=C.IdJenisKayu
        Inner Join MstBarangJadi F On F.IdBarangJadi=C.IdBarangJadi
        Inner Join MstSPK_h G On G.NoSPK=A.NoSPK
        Inner Join MstBuyer H On H.IdBuyer = ISNULL(A.IdBuyer, G.IdBuyer)
        Where TglJual >= @StartDate and
        TglJual <=@EndDate
        Group By E.Jenis, F.NamaBarangJadi, Buyer
 ) J on J.Jenis = E.Jenis And J.NamaBarangJadi = F.NamaBarangJadi And J.Buyer=H.Buyer
 Where TglJual >= @StartDate and
 TglJual <=@EndDate
 Group By E.Jenis, F.NamaBarangJadi, H.Buyer, Tebal, Lebar, Panjang, I.BuyerM3, J.ProductBuyerM3
 Order By BuyerM3 Desc, ProductBuyerM3 Desc, M3 Desc

END
GO
