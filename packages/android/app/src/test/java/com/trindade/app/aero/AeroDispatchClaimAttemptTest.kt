package com.trindade.app.aero

import com.trindade.app.di.NetworkModule
import com.trindade.app.massas.DispatchClaim
import com.trindade.app.massas.MassasRepository
import com.trindade.app.network.AeroAuditLogRequest
import com.trindade.app.network.AeroMovementsSaved
import com.trindade.app.network.MassasApi
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/**
 * El reclamo del despacho declara de qué intento es (A2, la mitad del teléfono).
 *
 * El servidor anota `X-Trindade-Attempt` en la línea que explica un reclamo que no concedió el lanzamiento. Android
 * no mandaba el header: el campo llegaba nulo justo en el caso que se quería diagnosticar, y el intento que la
 * auditoría del viaje ya tiene -- el mismo id de su par `requested`/`result` -- no viajaba a ninguna parte.
 *
 * El viaje se arma con el repositorio real sobre un Retrofit real contra un servidor de este test: lo que se mira
 * es el request que sale del teléfono, no una llamada simulada.
 */
class AeroDispatchClaimAttemptTest {

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private val settings = AeroSettings(
        wsUrl = "http://192.168.25.250:1453/api",
        username = "wilkin",
        password = "s3cr3t",
        userCode = "7",
    )

    private val request = AeroDispatchRequest(
        launchId = 42,
        productCode = "1192",
        productName = "MASSA DE PASTEL 500G",
        units = 15.0,
        date = "2026-10-30",
    )

    @Test
    fun `the claim sends the attempt that is in course in X-Trindade-Attempt`() = runBlocking {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"attemptId":"attempt-1","claimed":[42],"renewed":[],"expiresAt":"2026-10-30T12:00:00Z",""" +
                    """"endpoint":"entradasitem","payloadBodies":["{\"PRO_COD\":\"001192\"}"],""" +
                    """"date":"2026-10-30","readAttemptId":"read-1",""" +
                    """"readEndpoint":"movimentoitem?_method=PATCH","readBody":"{\"_method\":\"PATCH\"}",""" +
                    """"readExpiresAt":"2026-10-30T12:00:00Z"}""",
            ),
        )
        val logs = mutableListOf<AeroAuditLogRequest>()
        val repository = MassasRepository(claimApi())

        val outcome = dispatcher(repository, logs).dispatch(settings, request)
        assertTrue(outcome is AeroDispatchOutcome.Sent)

        val claimed = server.takeRequest()
        assertEquals("POST", claimed.method)
        assertEquals("/api/integration/aero/dispatch-claims", claimed.path)

        val attemptInCourse = logs.first { it.event == AeroAudit.Event.DISPATCH && it.phase == "requested" }.attemptId
        assertNotNull("la auditoría del viaje abre su intento", attemptInCourse)
        // El mismo id que la auditoría: un segundo identificador haría ilegible la línea del servidor.
        assertEquals(attemptInCourse, claimed.getHeader("X-Trindade-Attempt"))
    }

    /** El reclamo, como lo cablea la app: el repositorio de masas traduce el `409` a [DispatchClaim]. */
    private fun claimApi(): MassasApi = Retrofit.Builder()
        .baseUrl(server.url("/"))
        .addConverterFactory(
            NetworkModule.provideBackendJson(NetworkModule.provideJson())
                .asConverterFactory("application/json".toMediaType()),
        )
        .build()
        .create(MassasApi::class.java)

    private fun dispatcher(
        repository: MassasRepository,
        logs: MutableList<AeroAuditLogRequest>,
    ): AeroDispatcher = AeroDispatcher(
        erp = object : AeroErpPort {
            override suspend fun postVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): AeroWriteResult = AeroWriteResult.Ok(null)

            override suspend fun readVerbatim(
                settings: AeroSettings,
                endpoint: String,
                body: String,
            ): AeroRawMovementsResult = AeroRawMovementsResult.Ok(
                raw = kotlinx.serialization.json.buildJsonObject {
                    put("success", kotlinx.serialization.json.JsonPrimitive(true))
                },
                movements = emptyList(),
                skipped = 0,
            )
        },
        mirror = object : AeroMirrorPort {
            override suspend fun saveRawMovements(
                attemptId: String,
                rawResult: kotlinx.serialization.json.JsonElement,
            ): AeroSnapshotSave = AeroSnapshotSave.Saved(AeroMovementsSaved())

            override suspend fun log(request: AeroAuditLogRequest) {
                logs += request
            }
        },
        reachability = object : AeroReachabilityPort {
            override suspend fun diagnose(wsUrl: String?, timeoutMillis: Int): AeroDiagnosis =
                AeroDiagnosis(wifiConnected = true, hostReachable = true)
        },
        claims = object : AeroDispatchClaimPort {
            override suspend fun claim(
                launchGroups: List<List<Int>>,
                previousAttemptId: String?,
                date: String,
            ): DispatchClaim = repository.claimDispatch(launchGroups, previousAttemptId)

            override suspend fun release(launchIds: List<Int>, attemptId: String) =
                repository.releaseDispatchClaim(launchIds, attemptId)
        },
    )
}
