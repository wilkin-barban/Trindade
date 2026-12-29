package com.trindade.app.aero

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The port of `packages/frontend/src/lib/aero-integration.ts`, asserted on the values the ERP reads.
 *
 * These are parity tests, not invention: each case is one the web suite already pins, so a divergence
 * between the two clients shows up here as a failing field rather than as a seat Firebird cannot reconcile.
 */
class AeroLogicTest {

    private val json = Json

    @Test
    fun `normalizes the plant url and appends api when the path is missing`() {
        assertEquals("http://192.168.25.250:1453/api", normalizeAeroWsUrl("http://192.168.25.250:1453"))
        assertEquals("http://192.168.25.250:1453/api", normalizeAeroWsUrl("  http://192.168.25.250:1453/api///  "))
        assertNull(normalizeAeroWsUrl("ftp://192.168.25.250/api"))
        assertNull(normalizeAeroWsUrl(""))
        assertNull(normalizeAeroWsUrl(null))
    }

    @Test
    fun `joins the base and the endpoint with one slash`() {
        assertEquals(
            "http://192.168.25.250:1453/api/entradasitem",
            aeroEndpoint("http://192.168.25.250:1453/api/", "/entradasitem"),
        )
        assertEquals(
            "http://192.168.25.250:1453/api/movimentoitem?_method=PATCH",
            aeroMovementsUrl("http://192.168.25.250:1453/api"),
        )
    }

    @Test
    fun `the plant base is pinned and other hosts never receive credentials`() {
        assertEquals(
            "http://192.168.25.250:1453/api",
            aeroPinnedWsUrl("http://192.168.25.250:1453"),
        )
        assertNull(aeroPinnedWsUrl("http://192.168.25.251:1453/api"))
        assertNull(aeroPinnedWsUrl("https://192.168.25.250:1453/api"))
        assertNull(aeroPinnedWsUrl("http://example.test/api"))
        assertNull(aeroPinnedWsUrl("http://10.0.2.2:1453/api"))
        // Debug builds may use the emulator loopbacks the debug network config already exempts.
        assertEquals(
            "http://10.0.2.2:1453/api",
            aeroPinnedWsUrl("http://10.0.2.2:1453/api", allowDevHosts = true),
        )
        assertNull(aeroPinnedWsUrl("http://example.test/api", allowDevHosts = true))
    }

    @Test
    fun `only the declared endpoint and a json object body may execute`() {
        assertTrue(aeroEndpointAllowed("entradasitem", "entradasitem"))
        assertTrue(!aeroEndpointAllowed("saidasitem", "entradasitem"))
        assertTrue(!aeroEndpointAllowed("../usuarios", "entradasitem"))
        assertTrue(!aeroEndpointAllowed(null, "entradasitem"))
        assertTrue(aeroServerBodyAllowed("""{"PRO_COD":"001192"}"""))
        assertTrue(!aeroServerBodyAllowed("{}"))
        assertTrue(!aeroServerBodyAllowed("[]"))
        assertTrue(!aeroServerBodyAllowed("not json"))
        assertTrue(!aeroServerBodyAllowed(null))
    }

    @Test
    fun `reads the authentication answer into the code and the name`() {
        val ok = readAeroTestResult(
            json.parseToJsonElement("""{"success":true,"data":{"CODIGO":7,"NOME":"WILKIN"}}"""),
        )
        assertTrue(ok is AeroTestResult.Ok)
        assertEquals(7, (ok as AeroTestResult.Ok).userCode)
        assertEquals("WILKIN", ok.userName)

        val refused = readAeroTestResult(
            json.parseToJsonElement("""{"success":false,"message":"Usuario ou senha invalidos"}"""),
        )
        assertEquals(AeroTestResult.Failed("Usuario ou senha invalidos"), refused)

        // No indicator at all is a failure the client explains itself, not a success and not the ERP's word.
        assertEquals(
            AeroTestResult.Failed(null),
            readAeroTestResult(json.parseToJsonElement("""{"data":{}}""")),
        )
    }

    @Test
    fun `reads the day and counts the seats it cannot describe instead of failing the whole query`() {
        val body = json.parseToJsonElement(
            """
            {"success":true,"data":[
              {"ENT_LAN":901,"PRO_COD":"001192","PRO_DES":"MASSA QUADRADA","PRO_QTD":15,
               "ENT_DTA":"2026-10-30T00:00:00","ENT_USU":"wilkin","ENTSAI":"E"},
              {"ENT_LAN":0,"PRO_COD":"001192","PRO_DES":"MASSA QUADRADA","PRO_QTD":15,
               "ENT_DTA":"2026-10-30","ENT_USU":"wilkin","ENTSAI":"E"}
            ]}
            """.trimIndent(),
        )

        val read = readAeroMovements(body)
        assertTrue(read is AeroMovementsResult.Ok)
        read as AeroMovementsResult.Ok
        assertEquals(1, read.movements.size)
        assertEquals(1, read.skipped)
        assertEquals("WILKIN", read.movements.single().operatorName)
        assertEquals("2026-10-30", read.movements.single().entryDate)
        assertEquals(15.0, read.movements.single().quantity, 0.0001)
    }

    @Test
    fun `a failed answer is an error even when it carries seats`() {
        val read = readAeroMovements(
            json.parseToJsonElement("""{"success":false,"message":"sem conexao","data":[{"ENT_LAN":1}]}"""),
        )
        assertEquals(AeroMovementsResult.Failed("sem conexao"), read)
    }

    @Test
    fun `reconciles by day, code without padding, quantity and operator`() {
        val movements = listOf(
            seat(entLan = 901, code = "001192", quantity = 15.0, date = "2026-10-30", operator = "WILKIN"),
            seat(entLan = 902, code = "001192", quantity = 15.0, date = "2026-10-30", operator = "JEFFERSON"),
            seat(entLan = 903, code = "001192", quantity = 15.0, date = "2026-10-30", operator = "WILKIN", type = "S"),
        )
        val launches = listOf(
            AeroLocalLaunch(1, "2026-10-30", "1192", 15.0, "wilkin"),
            AeroLocalLaunch(2, "2026-10-30", "1192", 15.0, "jefferson"),
            AeroLocalLaunch(3, "2026-10-30", "1192", 15.0, "wilkin"),
        )

        val reconciliation = reconcileAeroMovements(movements, launches)

        assertEquals(listOf(901, 902), reconciliation.reconciled)
        assertEquals(listOf(1, 2), reconciliation.matchedLaunchIds)
        assertEquals(listOf(3), reconciliation.unmatchedLaunchIds)
    }

    /**
     * El caso real de la tableta: el asiento lo cargó VICTOR y la importación quedó a nombre de wilkin. Antes
     * de guardar el asiento, el nombre era el único puente y lo rechazaba para siempre.
     */
    @Test
    fun `a launch imported from a seat reconciles with it whatever the operator names say`() {
        val movements = listOf(
            seat(entLan = 35937, code = "005000", quantity = 270.0, date = "2026-10-30", operator = "VICTOR"),
        )
        val launches = listOf(
            AeroLocalLaunch(90, "2026-10-30", "5000", 270.0, "wilkin", entLan = 35937),
        )

        val reconciliation = reconcileAeroMovements(movements, launches)

        assertEquals(listOf(35937), reconciliation.reconciled)
        assertEquals(listOf(90), reconciliation.matchedLaunchIds)
        assertEquals(emptyList<Int>(), reconciliation.unmatchedLaunchIds)
    }

    @Test
    fun `the seat decides before the name, so a typed launch keeps waiting for its own seat`() {
        val movements = listOf(
            seat(entLan = 35937, code = "005000", quantity = 270.0, date = "2026-10-30", operator = "VICTOR"),
        )
        val launches = listOf(
            AeroLocalLaunch(90, "2026-10-30", "5000", 270.0, "victor", entLan = 35937),
            AeroLocalLaunch(91, "2026-10-30", "5000", 270.0, "victor"),
        )

        val reconciliation = reconcileAeroMovements(movements, launches)

        assertEquals(listOf(90), reconciliation.matchedLaunchIds)
        assertEquals(listOf(91), reconciliation.unmatchedLaunchIds)
    }

    @Test
    fun `reconciles a dispatched operator despite internal whitespace`() {
        val movements = listOf(seat(901, "1192", 15.0, "2026-10-30", "ANA SILVA"))
        val launches = listOf(AeroLocalLaunch(1, "2026-10-30", "1192", 15.0, "ana silva"))
        val compact = listOf(seat(902, "1192", 15.0, "2026-10-30", "ANASILVA"))

        assertEquals(listOf(1), reconcileAeroMovements(compact, launches).matchedLaunchIds)
        assertEquals(listOf(1), reconcileAeroMovements(movements, launches).matchedLaunchIds)
    }

    @Test
    fun `each seat reconciles at most one launch`() {
        val movements = listOf(
            seat(entLan = 901, code = "1192", quantity = 15.0, date = "2026-10-30", operator = "WILKIN"),
        )
        val launches = listOf(
            AeroLocalLaunch(1, "2026-10-30", "001192", 15.0, "wilkin"),
            AeroLocalLaunch(2, "2026-10-30", "001192", 15.0, "wilkin"),
        )

        val reconciliation = reconcileAeroMovements(movements, launches)

        assertEquals(listOf(901), reconciliation.reconciled)
        assertEquals(listOf(1), reconciliation.matchedLaunchIds)
        assertEquals(listOf(2), reconciliation.unmatchedLaunchIds)
    }

    @Test
    fun `a seat whose operator is unknown reconciles with nothing`() {
        val movements = listOf(
            seat(entLan = 901, code = "1192", quantity = 15.0, date = "2026-10-30", operator = "  "),
        )
        val reconciliation = reconcileAeroMovements(movements, listOf(AeroLocalLaunch(1, "2026-10-30", "1192", 15.0, "")))
        assertEquals(emptyList<Int>(), reconciliation.reconciled)
        assertEquals(listOf(1), reconciliation.unmatchedLaunchIds)
    }

    @Test
    fun `the plant address stays with the owner while credentials belong to every operator`() {
        assertEquals(AeroSettingsPermissions(false, true), aeroSettingsEditable("Wilkin"))
        assertEquals(AeroSettingsPermissions(false, true), aeroSettingsEditable("jefferson"))
        assertEquals(AeroSettingsPermissions(false, false), aeroSettingsEditable(null))
    }

    @Test
    fun `is ready only with a usable url, a username and a password`() {
        assertTrue(aeroSettingsReady("http://192.168.25.250:1453/api", "wilkin", "secret"))
        assertTrue(!aeroSettingsReady("", "wilkin", "secret"))
        assertTrue(!aeroSettingsReady("http://192.168.25.250:1453/api", " ", "secret"))
        assertTrue(!aeroSettingsReady("http://192.168.25.250:1453/api", "wilkin", ""))
        assertTrue(!aeroSettingsReady("http://example.test/api", "wilkin", "secret"))
    }

    @Test
    fun `the basic header encodes utf8 credentials once`() {
        assertEquals("Basic d2lsa2luOnNlY3JldA==", basicAuthHeader("wilkin", "secret"))
        assertEquals(
            "Basic " + java.util.Base64.getEncoder().encodeToString("jefferson:ação".toByteArray(Charsets.UTF_8)),
            basicAuthHeader("jefferson", "ação"),
        )
    }

    @Test
    fun `readAeroMovements repairs mojibake PRO_DES and ENT_USU`() {
        val raw = json.parseToJsonElement(
            """
            {
              "success": true,
              "data": [
                {
                  "ENT_LAN": 701,
                  "PRO_COD": "001074",
                  "PRO_DES": "AĂ\u0087UCAR 5 KG",
                  "PRO_QTD": 162,
                  "ENT_DTA": "2026-11-26",
                  "ENT_USU": "JOĂ\u0083O",
                  "ENTSAI": "E"
                },
                {
                  "ENT_LAN": 702,
                  "PRO_COD": "001236",
                  "PRO_DES": "320 G PĂO DE ALHO",
                  "PRO_QTD": 10,
                  "ENT_DTA": "2026-11-26",
                  "ENT_USU": "GUSTAVO H",
                  "ENTSAI": "E"
                }
              ]
            }
            """.trimIndent(),
        )

        val result = readAeroMovements(raw) as AeroMovementsResult.Ok
        assertEquals(2, result.movements.size)
        assertEquals("AÇUCAR 5 KG", result.movements[0].productDesc)
        assertEquals("JOÃO", result.movements[0].operatorName)
        assertEquals("320 G PÃO DE ALHO", result.movements[1].productDesc)
        assertEquals("GUSTAVO H", result.movements[1].operatorName)
    }

    private fun seat(
        entLan: Int,
        code: String,
        quantity: Double,
        date: String,
        operator: String,
        type: String = "E",
    ) = AeroErpMovement(
        entLan = entLan,
        productCode = code,
        productDesc = "MASSA QUADRADA",
        quantity = quantity,
        entryDate = date,
        operatorName = operator,
        movementType = type,
    )
}
