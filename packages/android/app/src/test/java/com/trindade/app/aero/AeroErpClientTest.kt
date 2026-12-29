package com.trindade.app.aero

import com.trindade.app.BuildConfig
import com.trindade.app.di.NetworkModule
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The wire side of the native client, against a server this test controls.
 *
 * Fase 2: what leaves the phone is the server-built body verbatim, to the pinned plant base and the
 * declared endpoint only. A body this client composed would be a second authority; there is none.
 */
class AeroErpClientTest {

    private lateinit var server: MockWebServer
    private lateinit var client: AeroErpClient

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = AeroErpClient(NetworkModule.provideJson())
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun wsUrl(): String = server.url("/api").toString().trimEnd('/')

    private fun body(request: RecordedRequest): String = request.body.readUtf8()

    @Test
    fun `posts the server body verbatim to entradasitem with basic auth`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        val serverBody =
            """{"PRO_COD":"001192","PRO_DES":"MASSA QUADRADA","PRO_QTD":1500,"ENT_OBS":"Trindade #12","LOTES":[]}"""

        val result = client.postVerbatim(wsUrl(), "wilkin", "secret", "entradasitem", serverBody)

        assertEquals(AeroWriteResult.Ok(null), result)
        val recorded = server.takeRequest()
        assertEquals("/api/entradasitem", recorded.path)
        assertEquals("POST", recorded.method)
        assertEquals("Basic d2lsa2luOnNlY3JldA==", recorded.getHeader("Authorization"))
        assertEquals(
            "Trindade-Android/${BuildConfig.APP_VERSION_NAME}",
            recorded.getHeader("User-Agent"),
        )
        assertEquals(serverBody, body(recorded))
    }

    @Test
    fun `empty successful writes are not accepted and success envelopes are accepted`() = runBlocking {
        val serverBody = """{"PRO_COD":"001673","PRO_QTD":500}"""
        server.enqueue(MockResponse().setResponseCode(204))
        assertTrue(
            client.postVerbatim(wsUrl(), "user", "password", "saidasitem", serverBody)
                is AeroWriteResult.Failed,
        )
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        assertEquals(
            AeroWriteResult.Ok(null),
            client.postVerbatim(wsUrl(), "user", "password", "saidasitem", serverBody),
        )
        server.enqueue(MockResponse().setResponseCode(204))
        assertTrue(
            client.postVerbatim(wsUrl(), "user", "password", "entradasitem", serverBody)
                is AeroWriteResult.Failed,
        )
        server.enqueue(MockResponse().setBody("""{"success":true}"""))
        assertEquals(
            AeroWriteResult.Ok(null),
            client.postVerbatim(wsUrl(), "user", "password", "entradasitem", serverBody),
        )
    }

    @Test
    fun `a non pinned host or endpoint never receives the body`() = runBlocking {
        val serverBody = """{"PRO_COD":"001192"}"""
        assertTrue(
            client.postVerbatim("http://example.test/api", "user", "password", "entradasitem", serverBody)
                is AeroWriteResult.Failed,
        )
        assertTrue(
            client.postVerbatim(wsUrl(), "user", "password", "usuarios", serverBody)
                is AeroWriteResult.Failed,
        )
        assertTrue(
            client.postVerbatim(wsUrl(), "user", "password", "entradasitem", "[]")
                is AeroWriteResult.Failed,
        )
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `a refusal from the erp keeps its own sentence`() = runBlocking {
        server.enqueue(
            MockResponse().setBody("""{"success":false,"message":"Produto nao cadastrado"}"""),
        )

        val result = client.postVerbatim(
            wsUrl(), "wilkin", "secret", "entradasitem", """{"PRO_COD":"001192"}""",
        )

        assertEquals(
            AeroWriteResult.Failed(
                "Produto nao cadastrado",
                httpStatus = 200,
                code = AeroFailureCode.ERP_REFUSED,
            ),
            result,
        )
    }

    @Test
    fun `an http refusal keeps its real status and is not reported as a network fault`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(500))

        val result = client.postVerbatim(
            wsUrl(), "wilkin", "secret", "entradasitem", """{"PRO_COD":"001192"}""",
        )

        assertEquals(
            AeroWriteResult.Failed("HTTP 500", httpStatus = 500, code = AeroFailureCode.ERP_REFUSED, uncertain = true),
            result,
        )
    }

    @Test
    fun `an unreachable host is a failed write with no sentence, not an exception`() = runBlocking {
        val url = wsUrl()
        server.shutdown()

        val result = client.postVerbatim(url, "wilkin", "secret", "entradasitem", """{"PRO_COD":"001192"}""")

        assertEquals(
            AeroWriteResult.Failed(null, code = AeroFailureCode.REFUSED_CONNECTION, uncertain = true),
            result,
        )
    }

    @Test
    fun `deadlock -913 is uncertain and named as deadlock, not unreachable`() = runBlocking {
        server.enqueue(
            MockResponse().setResponseCode(404)
                .setBody("{\"success\":false,\"message\":\"deadlock update conflicts SQLSTATE -913\"}"),
        )

        val result = client.postVerbatim(
            wsUrl(), "wilkin", "secret", "saidasitem", """{"PRO_COD":"001673"}""",
        ) as AeroWriteResult.Failed

        assertEquals(404, result.httpStatus)
        assertEquals(true, result.uncertain)
        assertEquals(true, result.deadlock)
        assertEquals(AeroFailureCode.ERP_DEADLOCK, result.failure.code)
    }

    @Test
    fun `a 200 without success is uncertain, an explicit refusal is certain`() = runBlocking {
        server.enqueue(MockResponse().setBody("{\"data\":[]}"))
        val unreadable = client.postVerbatim(
            wsUrl(), "wilkin", "secret", "entradasitem", """{"PRO_COD":"001192"}""",
        ) as AeroWriteResult.Failed
        assertEquals(true, unreadable.uncertain)

        server.enqueue(MockResponse().setBody("{\"success\":false,\"message\":\"Produto sem saldo\"}"))
        val refused = client.postVerbatim(
            wsUrl(), "wilkin", "secret", "entradasitem", """{"PRO_COD":"001192"}""",
        ) as AeroWriteResult.Failed
        assertEquals(false, refused.uncertain)
    }

    @Test
    fun `tests the connection against usuarios and reads the operator code`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"success":true,"data":{"CODIGO":7,"NOME":"WILKIN"}}"""))

        val probe = client.testConnection(wsUrl(), "wilkin", "secret")

        assertEquals(AeroErpClient.Probe.Answered(AeroTestResult.Ok(7, "WILKIN")), probe)
        val recorded = server.takeRequest()
        assertEquals("/api/usuarios", recorded.path)
        assertEquals("Basic d2lsa2luOnNlY3JldA==", recorded.getHeader("Authorization"))
    }

    @Test
    fun `a wrong password is an answer, not an unreachable plant`() = runBlocking {
        server.enqueue(
            MockResponse().setResponseCode(200)
                .setBody("""{"success":false,"message":"Senha invalida"}"""),
        )

        val probe = client.testConnection(wsUrl(), "wilkin", "wrong")

        assertEquals(AeroErpClient.Probe.Answered(AeroTestResult.Failed("Senha invalida")), probe)
    }

    @Test
    fun `a 401 keeps the ERP sentence from the error body`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"success":false,"message":"Senha recusada"}"""))

        val probe = client.testConnection(wsUrl(), "wilkin", "wrong")

        assertEquals(AeroErpClient.Probe.Answered(AeroTestResult.Failed("Senha recusada")), probe)
    }

    @Test
    fun `reads the day verbatim and keeps the raw envelope`() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"success":true,"data":[{"ENT_LAN":901,"PRO_COD":"001192","PRO_DES":"MASSA QUADRADA",""" +
                    """"PRO_QTD":15,"ENT_DTA":"2026-10-30T00:00:00","ENT_USU":"wilkin","ENTSAI":"E"}]}""",
            ),
        )
        val readBody =
            """{"_method":"PATCH","CODFOR":null,"NOMUSU":null,"CODPRO":null,"DTINI":"2026-10-30","DTFIM":"2026-10-30","ENTSAI":"E"}"""

        val result = client.readVerbatim(
            wsUrl(), "wilkin", "secret", "movimentoitem?_method=PATCH", readBody,
        )

        assertTrue(result is AeroRawMovementsResult.Ok)
        val ok = result as AeroRawMovementsResult.Ok
        assertEquals(1, ok.movements.size)
        assertTrue(ok.raw.toString().contains("ENT_LAN"))

        val recorded = server.takeRequest()
        assertEquals("/api/movimentoitem?_method=PATCH", recorded.path)
        assertEquals(readBody, body(recorded))
    }
}
