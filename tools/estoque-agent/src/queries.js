/**
 * Las consultas que el agente corre contra el ERP, tal como el propio ERP las corre.
 *
 * Salen de la captura del tráfico Firebird del 2026-12-30 (parcial-2026-12-30-0831.pcapng,
 * servidor Firebird 2.5.8, base /aero32/aerosml/aerosml.gdb en dialecto 1): son las consultas de
 * las pantallas de estoque de AeroSML en la pasada registrada, transcritas verbatim (solo se
 * normalizan los saltos de línea). El agente no inventa SQL contra la base de la empresa: lee con
 * las mismas preguntas que la aplicación de la empresa ya hace, y cualquier consulta nueva exige
 * su propia captura que la respalde.
 */

/** Los códigos con saldo: la tabla entera de SALDOESTOQUE es el universo de la lectura. */
export const PRODUCT_CODES_SQL = 'SELECT EST_PRO FROM SALDOESTOQUE ORDER BY EST_PRO';

/**
 * El detalle de saldo de un producto [consulta 29 de la captura]: trae EST_QUA y EST_OUT por
 * separado, el nombre y la unidad. Parámetros: (hoy, hoy, código) — las dos fechas acotan la
 * oferta vigente (PRECOOFERTA), no el saldo.
 */
export const SALDO_DETAIL_SQL = `SELECT PRO.PRO_ULCDTA, PRO.PRO_ULCDTA2, PRO.PRO_ULCQTD,
  PRO.PRO_ULCPRE, PRO.PRO_ULCPRE2, SAL.EST_SEM, SAL.EST_CUS,
  SAL.EST_CUSANT, SAL.EST_PRA, PRO.PRO_TCOM, SAL.EST_SAI,
  SAL.EST_COM, SAL.EST_OUT, SAL.EST_QUA, PRO.PRO_DES, PRO.PRO_DESGRA,
  PROLOG.PRO_LAS, PROLOG.PRO_CAM, PRO.PRO_DCT, PRO.PRO_DTAINI,
  PRO.PRO_DTAFIN, PRO.PRO_VEN, PREOFE.OFE_PRE, PRO.PRO_PREATU,
  PRO.PRO_PREATUDTA, PRO.PRO_DCT, PRO.PRO_DTAINI, PRO.PRO_DTAFIN,
  UNI.UNI_DES, SAL.SAL_TRO
  FROM PRODUTO PRO
LEFT OUTER JOIN SALDOESTOQUE SAL
  ON (SAL.EST_PRO = PRO.PRO_COD)
LEFT OUTER JOIN PRODUTOLOGISTICA PROLOG
  ON (PROLOG.PRO_COD = PRO.PRO_COD)
Left Outer Join UNIDADE UNI
  On (UNI.UNI_COD = PRO.PRO_UNI)
LEFT OUTER JOIN PRECOOFERTA PREOFE
  ON (PREOFE.PRO_COD = PRO.PRO_COD) AND (PREOFE.OFE_INI <= ?)
  AND (PREOFE.OFE_FIM >= ?) AND (PREOFE.OFE_COD > 1000)
WHERE (PRO.PRO_COD = ?)`;

/** Posiciones de la fila de SALDO_DETAIL_SQL que la ingesta consume (base 0, en el orden del SELECT). */
export const SALDO_DETAIL_COLUMNS = {
  estOut: 12,
  estQua: 13,
  productName: 14,
  unitName: 28,
};

/**
 * El costo medio de un producto [consulta 30 de la captura]: la tercera columna (MED_CUSMED) es el
 * costo medio que el listado valorado del ERP multiplica por EST_QUA. Parámetro: (código).
 */
export const AVG_COST_SQL = `SELECT IND.IND_NOM, (CUS.MED_IND * CUS.MED_CUSMED) AS INDICE, CUS.MED_CUSMED
  FROM CUSTOMEDIO CUS
LEFT OUTER JOIN INDEXADOR ind
  ON  (IND.IND_COD = CUS.MED_IND)
WHERE  (CUS.MED_PRO = ?)`;

/**
 * Los lotes con saldo de un producto [consulta 43 de la captura], verbatim. Parámetro: (código).
 * Columnas: LOT_COD, LOT_TIP, PRO_QTD, PRO_SAL, LOT_DTAFAB, LOT_DTAVCT.
 */
export const LOTS_SQL = `Select LOT.LOT_COD, LOT.LOT_TIP, LOT.PRO_QTD, LOT.PRO_SAL, LOT.LOT_DTAFAB, LOT.LOT_DTAVCT From RASTREAMENTO_LOTE LOT
Where LOT.PRO_COD = ?
And LOT.PRO_SAL > 0.00`;

/**
 * Los asientos del día [consulta 38 de la captura]: la unión entradas/salidas que el ERP muestra
 * como movimientos. Parámetros: (día, día+1, día, día+1). Columnas: ENT_LAN, ENT_COD, TIPMVT
 * ('Entrada'/'Saida'), ENT_OPE, OPE_DES, ENT_USU, ENT_DTA, PRO_COD, PRO_DES, PRO_QTD, ENT_SER.
 * Ojo: en la rama de salidas, la primera columna es PED_COD (el alias la presenta como ENT_LAN,
 * igual que hace el ERP).
 */
export const MOVEMENTS_SQL = `select dt.ent_lan, dt.ent_cod, 'Entrada' as Tipmvt, dt.ent_ope,
op.ope_des, dt.ent_usu, dt.ent_dta, dt.pro_cod, pr.pro_des,
dt.pro_qtd, dt.ent_ser from entradadet dt
left outer join operacoes op
on op.ope_cod = dt.ent_ope
left outer join produto pr
on pr.pro_cod = dt.pro_cod
where dt.ent_dta between ? and ?
union
select dt.ped_cod as ent_lan, dt.ped_not as ent_cod,
'Saida'as tipmvt, dt.ped_ope as ent_ope, op.ope_des,
dt.ped_usu as ent_usu, dt.ped_dta as ent_dta,
 dt.pro_cod, pr.pro_des, dt.pro_qtd, dt.ped_ser as ent_ser from pedidodet dt
left outer join operacoes op
on op.ope_cod = dt.ped_ope
left outer join produto pr
on pr.pro_cod = dt.pro_cod
where dt.ped_dta between ? and ?`;
