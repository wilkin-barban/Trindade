package com.trindade.app.aero

import com.trindade.app.network.runCatchingCancellable

import com.trindade.app.BuildConfig
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/**
 * The plant's WebService, called from this device.
 *
 * This is what replaces the iOS shortcut on Android. The web browser cannot reach a plain-HTTP host from a
 * secure page, so it hands the envelope to a Shortcut; a native app has no such restriction, and the only
 * thing it needs from the platform is the cleartext exemption in `network_security_config.xml`.
 *
 * Three properties of this client are deliberate and worth naming:
 *
 * - **Its own OkHttp, with no [com.trindade.app.auth.AuthInterceptor].** The credentials here are the
 *   factory's and they travel as a per-call header. Sharing the backend client would give this object the
 *   ability to attach a Trindade token to a plant request, and the separation is cheaper than trusting an
 *   exemption list.
 * - **Short timeouts.** The operator is standing next to a machine: a launch that waits thirty seconds and
 *   then fails is worse than one that fails in three and lands in the pending column, where it can be
 *   resent. The read budget is longer than the connect one because the ERP itself can be slow when the
 *   Firebird server is busy, and the whole-call bound keeps a trickle from holding the screen forever.
 * - **A `User-Agent` that names this app and its version.** The plant's log is read over SSH by a person
 *   looking at several clients at once; the header is how a request is attributed to the APK that sent it.
 */
@Singleton
class AeroErpClient @Inject constructor(
    private val json: Json,
) {

    private val api: AeroErpApi by lazy {
        val client = OkHttpClient.Builder()
            .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .callTimeout(CALL_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .addInterceptor { chain ->
                val request: Request = chain.request().newBuilder()
                    .header("User-Agent", USER_AGENT)
                    .header("Accept", "application/json")
                    .build()
                chain.proceed(request)
            }
            .build()

        Retrofit.Builder()
            // A placeholder base: every call passes an absolute @Url, and Retrofit still requires a base
            // to be set. It is never resolved, and it names the plant so a log line does not read as if
            // this client had a third destination.
            .baseUrl("$AERO_DEFAULT_WS_URL/")
            .client(client)
            .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
            .build()
            .create(AeroErpApi::class.java)
    }

    /** What a finished attempt at the plant looks like, once the transport is out of the way. */
    sealed interface Probe {
        data class Answered(val test: AeroTestResult) : Probe

        /** Nothing answered: no network, a wrong address, or a host that refuses connections. */
        data class Unreachable(val reason: ProbeFailure) : Probe
    }

    /**
     * Why no answer arrived. The screen turns each into one sentence in the operator's language; this file
     * deliberately carries no copy.
     */
    enum class ProbeFailure { TIMEOUT, NO_ROUTE, REFUSED, CLEARTEXT, UNKNOWN }

    /**
     * `POST /usuarios` with the operator's credentials.
     *
     * The probe deliberately does not throw: every outcome is an answer the screen shows, because the
     * operator's next move depends on which one it is.
     */
    suspend fun testConnection(
        wsUrl: String,
        username: String,
        password: String,
    ): Probe {
        // No trailing slash, and this is load-bearing rather than cosmetic: Laravel answers `/usuarios/`
        // with a 301 to `/usuarios`, OkHttp follows that redirect, and a POST that arrives after it arrives
        // as a GET -- which the route refuses with 405. The web has always called it without the slash, so
        // the two clients were asking two different URLs and only one of them worked.
        val base = aeroPinnedWsUrl(wsUrl, allowDevHosts = BuildConfig.DEBUG)
            ?: return Probe.Unreachable(ProbeFailure.CLEARTEXT)
        val url = aeroEndpoint(base, "usuarios")
        return runCatchingCancellable {
            api.postLogin(url, basicAuthHeader(username, password))
        }.fold(
            onSuccess = { response ->
                val body = response.body()
                if (body == null) {
                    Probe.Answered(
                        AeroTestResult.Failed(
                            if (response.code() == 401) response.refusalMessage() else "HTTP ${response.code()}",
                        ),
                    )
                } else {
                    Probe.Answered(readAeroTestResult(body))
                }
            },
            onFailure = { error -> Probe.Unreachable(error.toProbeFailure()) },
        )
    }

    /**
     * The ERP's own sentence for a refusal travels in the error body, which Retrofit never maps
     * into the success type: without reading it here, a 401 loses the plant's words and the
     * operator is told there was no answer at all, when the plant answered plainly.
     */
    private fun retrofit2.Response<JsonElement>.refusalMessage(): String? = runCatching {
        val text = errorBody()?.string() ?: return null
        (readAeroTestResult(Json.parseToJsonElement(text)) as? AeroTestResult.Failed)?.message
    }.getOrNull()

    /**
     * `POST /entradasitem` with one entry.
     * One server-built body, verbatim, to the endpoint the server declared.
     *
     * The plan is validated before any socket opens: pinned plant base, allow-listed endpoint and a
     * JSON-object body. Anything else is refused here as a last line, because credentials must never
     * travel to an address or path nobody pinned. A transport failure and a refusal are different
     * answers: the first may have written (uncertain), the second is the ERP saying no.
     */
    suspend fun postVerbatim(
        wsUrl: String,
        username: String,
        password: String,
        endpoint: String,
        body: String,
    ): AeroWriteResult {
        val base = aeroPinnedWsUrl(wsUrl, allowDevHosts = BuildConfig.DEBUG)
        if (base == null || endpoint !in WRITE_ENDPOINTS || !aeroServerBodyAllowed(body)) {
            return AeroWriteResult.Failed(
                "plan del servidor no válido",
                httpStatus = null,
                code = AeroFailureCode.CLEARTEXT_BLOCKED,
            )
        }
        val url = aeroEndpoint(base, endpoint)
        return runCatchingCancellable {
            api.postVerbatim(
                url,
                basicAuthHeader(username, password),
                body.toRequestBody("application/json".toMediaType()),
            )
        }.fold(
            onSuccess = { response ->
                if (!response.isSuccessful) {
                    // El cuerpo de error trae la frase del ERP (p. ej. deadlock
                    // -913 con HTTP 404): sin leerlo, un deadlock se contaba
                    // como rechazo definitivo o como host inalcanzable.
                    val detail = erpErrorDetail(runCatching { response.errorBody()?.string() }.getOrNull())
                    val deadlock = isAeroDeadlockDetail(detail)
                    AeroWriteResult.Failed(
                        detail ?: "HTTP ${response.code()}",
                        httpStatus = response.code(),
                        code = if (deadlock) AeroFailureCode.ERP_DEADLOCK else AeroFailureCode.ERP_REFUSED,
                        // 5xx/408 y deadlock: pudo grabar o no consta que no
                        // grabó; incierto hasta verificar. Otro 4xx es rechazo cierto.
                        uncertain = deadlock || response.code() >= 500 || response.code() == 408,
                        deadlock = deadlock,
                    )
                } else {
                    val parsed = readAeroWriteResult(response.body())
                    if (parsed is AeroWriteResult.Failed) {
                        parsed.copy(httpStatus = response.code(), code = parsed.code ?: AeroFailureCode.ERP_REFUSED)
                    } else {
                        parsed
                    }
                }
            },
            onFailure = { error ->
                // Transporte sin respuesta: pudo grabar. Incierto, salvo el
                // rechazo cleartext previo a abrir el socket.
                val code = error.toAeroFailureCode()
                AeroWriteResult.Failed(
                    null,
                    code = code,
                    uncertain = code != AeroFailureCode.CLEARTEXT_BLOCKED,
                )
            },
        )
    }

    /**
     * `POST /movimentoitem?_method=PATCH` with the server-built read body, verbatim.
     *
     * The raw envelope is kept exactly as answered: it is what returns to Trindade in
     * `from-read-attempt`, where the server parses and hashes it. The seats parsed here only feed
     * local verdicts and counts; they are never posted back as a transformed snapshot.
     */
    suspend fun readVerbatim(
        wsUrl: String,
        username: String,
        password: String,
        endpoint: String,
        body: String,
    ): AeroRawMovementsResult {
        val base = aeroPinnedWsUrl(wsUrl, allowDevHosts = BuildConfig.DEBUG)
        if (base == null || !aeroEndpointAllowed(endpoint, READ_ENDPOINT) || !aeroServerBodyAllowed(body)) {
            return AeroRawMovementsResult.Failed(
                "plan del servidor no válido",
                code = AeroFailureCode.CLEARTEXT_BLOCKED,
            )
        }
        val url = aeroEndpoint(base, endpoint)
        return runCatchingCancellable {
            api.postVerbatim(
                url,
                basicAuthHeader(username, password),
                body.toRequestBody("application/json".toMediaType()),
            )
        }.fold(
            onSuccess = { response ->
                if (!response.isSuccessful) {
                    AeroRawMovementsResult.Failed(
                        "HTTP ${response.code()}",
                        httpStatus = response.code(),
                        code = AeroFailureCode.ERP_REFUSED,
                    )
                } else {
                    val raw: JsonElement? = response.body()
                    if (raw == null) {
                        AeroRawMovementsResult.Failed(
                            "HTTP ${response.code()}",
                            httpStatus = response.code(),
                            code = AeroFailureCode.ERP_REFUSED,
                        )
                    } else {
                        when (val parsed = readAeroMovements(raw)) {
                            is AeroMovementsResult.Ok -> AeroRawMovementsResult.Ok(raw, parsed.movements, parsed.skipped)
                            is AeroMovementsResult.Failed -> AeroRawMovementsResult.Failed(
                                parsed.message,
                                httpStatus = response.code(),
                                code = parsed.code ?: AeroFailureCode.ERP_REFUSED,
                            )
                        }
                    }
                }
            },
            onFailure = { error ->
                AeroRawMovementsResult.Failed(null, code = error.toAeroFailureCode())
            },
        )
    }

    private fun Throwable.toProbeFailure(): ProbeFailure = when (this) {
        is java.net.SocketTimeoutException -> ProbeFailure.TIMEOUT
        is java.net.UnknownHostException -> ProbeFailure.NO_ROUTE
        is java.net.NoRouteToHostException -> ProbeFailure.NO_ROUTE
        is java.net.ConnectException -> ProbeFailure.REFUSED
        is java.net.UnknownServiceException ->
            if (message?.contains("CLEARTEXT", ignoreCase = true) == true) {
                ProbeFailure.CLEARTEXT
            } else {
                ProbeFailure.UNKNOWN
            }
        else -> ProbeFailure.UNKNOWN
    }

    private companion object {
        // Sized for a phone on the plant's Wi-Fi next to the Firebird server. The connect budget is the
        // one S3 asks for: a launch may not sit for longer than an operator will wait before deciding the
        // ERP is down.
        const val CONNECT_TIMEOUT_SECONDS = 3L
        const val READ_TIMEOUT_SECONDS = 10L

        // Above connect + read, so a server that keeps trickling bytes is still ended, and by the tighter,
        // more specific bound when it goes quiet.
        const val CALL_TIMEOUT_SECONDS = 15L

        /** The only write endpoints a server plan may name. */
        val WRITE_ENDPOINTS = setOf("entradasitem", "saidasitem")

        /** The only read endpoint a server plan may name, query included. */
        const val READ_ENDPOINT = "movimentoitem?_method=PATCH"

        /** Who this is, for the plant's log. The version comes from the build, never from a literal. */
        val USER_AGENT: String = "Trindade-Android/${BuildConfig.APP_VERSION_NAME}"
    }
}
