package com.trindade.app.aero

import com.trindade.app.massas.repairErpEncoding
import java.net.URI
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray

/**
 * The company's Aero32 WebService, spoken to directly from the phone.
 *
 * This file is the pure half of that conversation: which address may be called, which server-built
 * endpoint/body may be executed verbatim, and what an answer means, with no HTTP, no Android and no
 * storage in it. Since Fase 2 the payloads are built by the Trindade server from local rows; this
 * client declares intention (launchGroups / itemIds / date+sides) and never builds an ERP payload as
 * authority. A reader that accepts a half-understood seat reconciles against the wrong launch, so the
 * parsing rules below stay strict.
 */

/** Where the plant's WebService listens. Locked to the owner account in the admin panel. */
const val AERO_DEFAULT_WS_URL = "http://192.168.25.250:1453/api"

/** The only account allowed to move the plant address. Nothing else about it is special. */
const val AERO_WS_URL_OWNER = "wilkin"

/**
 * Validates and normalizes a WebService base URL.
 *
 * Trims the input, requires http or https with a host, collapses trailing slashes and appends `/api` when
 * the URL carries no path. A null answer is the correct answer for anything else: the address decides where
 * every launch of the shift goes, so a half-valid one is worse than none.
 */
fun normalizeAeroWsUrl(raw: String?): String? {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty()) return null

    val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != "http" && scheme != "https") return null

    val host = uri.host
    if (host.isNullOrBlank()) return null

    var path = uri.path.orEmpty().trimEnd('/')
    if (path.isEmpty()) path = "/api"
    val port = if (uri.port > 0) ":${uri.port}" else ""

    return "$scheme://$host$port$path"
}

/** Joins a base URL and an endpoint with exactly one slash between them. */
fun aeroEndpoint(wsUrl: String, path: String): String =
    "${wsUrl.trimEnd('/')}/${path.trimStart('/')}"

/**
 * The Basic header for these credentials, UTF-8 encoded.
 *
 * Built here rather than by OkHttp's `Credentials.basic` so the encoding is the same one the web writes and
 * so the value can be asserted without a request.
 */
fun basicAuthHeader(username: String, password: String): String {
    val raw = "$username:$password".toByteArray(Charsets.UTF_8)
    // java.util.Base64 and not android.util.Base64: the same call has to run in a JVM unit test, and the
    // platform one is a stub there. minSdk 26 is what makes this possible.
    return "Basic " + java.util.Base64.getEncoder().encodeToString(raw)
}

/**
 * The `?_method=PATCH` the ERP's movement query needs.
 *
 * The WebService is a Delphi router that only routes verbs it knows; the movement read is a POST that
 * pretends to be a PATCH, and the query string is how the certified binary says so.
 */
fun aeroMovementsUrl(wsUrl: String): String = aeroEndpoint(wsUrl, "movimentoitem?_method=PATCH")

/** Hosts de desarrollo que un build debug puede usar para un ERP simulado; nunca en release. */
private val AERO_DEV_HOSTS = setOf("10.0.2.2", "localhost", "127.0.0.1")

/**
 * La base ERP que este build puede llamar, o null si la configurada no es la de planta.
 *
 * Fase 2 fija la planta: en release solo `http://192.168.25.250:1453/api` exacto (la misma dirección
 * que la excepción cleartext nombra), así una dirección guardada o editada no puede mandar credenciales
 * ni payloads del servidor a otro host. En debug se aceptan además los loopbacks del emulador que la
 * configuración de red debug ya exime, para no romper el desarrollo contra un ERP simulado.
 * Las credenciales siguen siendo locales del dispositivo: ese residual no lo cierra el pin.
 */
fun aeroPinnedWsUrl(raw: String?, allowDevHosts: Boolean = false): String? {
    val normalized = normalizeAeroWsUrl(raw) ?: return null
    if (normalized == AERO_DEFAULT_WS_URL) return normalized
    if (!allowDevHosts) return null
    val host = runCatching { URI(normalized).host?.lowercase() }.getOrNull() ?: return null
    return normalized.takeIf { host in AERO_DEV_HOSTS }
}

/** El endpoint que el servidor declaró es el único que se ejecuta; cualquier otro es plan inválido. */
fun aeroEndpointAllowed(endpoint: String?, expected: String): Boolean = endpoint == expected

/** Un cuerpo del servidor se ejecuta verbatim solo si es un objeto JSON no vacío. */
fun aeroServerBodyAllowed(body: String?): Boolean {
    if (body.isNullOrBlank()) return false
    return runCatching {
        val parsed = kotlinx.serialization.json.Json.parseToJsonElement(body)
        parsed is JsonObject && parsed.isNotEmpty()
    }.getOrDefault(false)
}

/** One seat as the ERP answered it, read into the names this side uses. */
data class AeroErpMovement(
    val entLan: Int,
    val productCode: String,
    val productDesc: String,
    /** In units, human: the ERP answers `PRO_QTD` already unscaled. */
    val quantity: Double,
    /** The day the factory did it, `YYYY-MM-DD`. */
    val entryDate: String,
    /** `ENT_USU`, uppercase, as the ERP records the operator. */
    val operatorName: String,
    val movementType: String,
    /**
     * The account the backend attributes this seat to, or null when the name on it belongs to nobody here.
     *
     * A seat read straight from the ERP in the app cannot be resolved, so it stays null there; the stored
     * snapshot answers it. Null is "unknown", and unknown is not a worker's seat.
     */
    val ownerUserId: Int? = null,
    /**
     * What the backend knows about that account: `active`, `inactive` or `missing`.
     *
     * The id alone cannot tell a worker who took another shift from a name nobody here has ever had, and the
     * screen offers different things for each: nothing for the first, a new operator for the second. Null is
     * "the phone read this seat straight from the ERP", where no account has been resolved yet.
     */
    val ownerStatus: String? = null,
)

/**
 * What came back from a verbatim movements read: the raw envelope exactly as the ERP answered it
 * (what the server ingests and hashes), plus the seats this client could read for its own verdicts.
 */
sealed interface AeroRawMovementsResult {
    data class Ok(
        val raw: JsonElement,
        val movements: List<AeroErpMovement>,
        val skipped: Int,
    ) : AeroRawMovementsResult

    data class Failed(
        val message: String?,
        val httpStatus: Int? = null,
        val code: AeroFailureCode? = null,
    ) : AeroRawMovementsResult
}

/** What came back from a movements query: the seats, or the reason there are none. */
sealed interface AeroMovementsResult {
    /**
     * `skipped` counts seats this client could not describe. They are dropped instead of throwing, because
     * one odd seat must not hide the rest of the day.
     */
    data class Ok(val movements: List<AeroErpMovement>, val skipped: Int) : AeroMovementsResult

    data class Failed(
        val message: String?,
        val httpStatus: Int? = null,
        val code: AeroFailureCode? = null,
    ) : AeroMovementsResult
}

/** The `/usuarios` authentication answer, as the integration test needs it. */
sealed interface AeroTestResult {
    data class Ok(val userCode: Int, val userName: String) : AeroTestResult

    /** `message` is the ERP's sentence when it sent one; null when the client has to explain the failure. */
    data class Failed(val message: String?) : AeroTestResult
}

/** What the ERP said about one write: entries answer with the same `success` envelope as the reads. */
sealed interface AeroWriteResult {
    data class Ok(val message: String?) : AeroWriteResult

    /**
     * `message` is the ERP's own sentence when it sent one. A null one means the client has to say it its
     * own way, in the operator's language: no Portuguese copy is hardcoded in this file.
     */
    data class Failed(
        val message: String?,
        val httpStatus: Int? = null,
        val code: AeroFailureCode? = null,
        /**
         * El ERP pudo grabar sin desenlace cierto (timeout, 5xx/408, respuesta
         * ilegible o deadlock -913): bloquea el reenvío hasta verificar el
         * espejo. Un rechazo cierto (`success: false`, 4xx) no es incierto.
         */
        val uncertain: Boolean = false,
        /** El host respondió y el ERP rechazó por deadlock: no es host inalcanzable. */
        val deadlock: Boolean = false,
    ) : AeroWriteResult {
        /**
         * Sin respuesta HTTP la escritura pudo ocurrir, salvo el rechazo
         * previo al socket (cleartext/sin configurar/red distinta), que
         * provablemente no escribió. La bandera explícita cubre 5xx/408,
         * ilegible y deadlock con HTTP presente.
         */
        val isUncertain: Boolean
            get() = uncertain || deadlock ||
                (httpStatus == null &&
                    code != AeroFailureCode.CLEARTEXT_BLOCKED &&
                    code != AeroFailureCode.NOT_CONFIGURED &&
                    code != AeroFailureCode.DIFFERENT_NETWORK)
    }
}

/** Deadlock Firebird (-913): el host respondió; se verifica antes de relanzar. */
fun isAeroDeadlockDetail(detail: String?): Boolean =
    detail != null && (detail.contains("-913") || detail.contains("deadlock", ignoreCase = true))

/**
 * Interprets the ERP's answer to a stock write.
 *
 * `success` is the only field that decides. A body without it is a failure rather than a silent success:
 * a launch marked reconciled on a guess is a box the factory believes is in its stock and is not.
 */
fun readAeroWriteResult(body: JsonElement?): AeroWriteResult {
    val record = body as? JsonObject ?: return AeroWriteResult.Failed(null, uncertain = true)

    val message = record["message"].aeroText()?.trim()?.takeIf { it.isNotEmpty() }
    val deadlock = isAeroDeadlockDetail(message)
    return when (record["success"].aeroBoolean()) {
        true -> AeroWriteResult.Ok(message)
        // Deadlock: el host respondió, pero solo la lectura posterior prueba
        // que no grabó; hasta verificar es incierto, no rechazo definitivo.
        false -> AeroWriteResult.Failed(message, uncertain = deadlock, deadlock = deadlock)
        null -> AeroWriteResult.Failed(message, uncertain = true, deadlock = deadlock)
    }
}

/**
 * Interprets the WebService's answer to the authentication probe.
 *
 * Never throws, whatever the body is: the probe exists to tell the operator why the plant is unreachable,
 * and a body this client cannot read is one of those answers rather than a crash.
 */
fun readAeroTestResult(body: JsonElement): AeroTestResult {
    val record = body as? JsonObject ?: return AeroTestResult.Failed(null)

    val success = record["success"].aeroBoolean()
    val message = record["message"].aeroText()?.trim().orEmpty()

    if (success == false) {
        return AeroTestResult.Failed(message.ifEmpty { null })
    }
    if (success != true) {
        return AeroTestResult.Failed(null)
    }

    val data = record["data"] as? JsonObject
    if (data == null) {
        return AeroTestResult.Ok(1, message.ifEmpty { "WILKIN" })
    }

    val rawCode = data["CODIGO"].aeroInt()
    val userCode = if (rawCode != null && rawCode > 0) rawCode else 1
    val name = data["NOME"].aeroText().orEmpty().ifEmpty { message }

    return AeroTestResult.Ok(userCode, name.ifEmpty { "WILKIN" })
}

/**
 * Reads the ERP's answer to the movement query.
 *
 * The answer is `{ success, data: [seats] }` and `success` is what decides: a body that fails is an error
 * even when it carries seats, exactly like the stock writes. A `data` that is not a list is an error too,
 * but a list whose seats are partly unreadable is still the day.
 */
fun readAeroMovements(body: JsonElement): AeroMovementsResult {
    val record = body as? JsonObject ?: return AeroMovementsResult.Failed(null)
    val message = record["message"].aeroText()?.trim()?.takeIf { it.isNotEmpty() }

    if (record["success"].aeroBoolean() != true) {
        return AeroMovementsResult.Failed(message)
    }

    val data = record["data"] as? JsonArray ?: return AeroMovementsResult.Failed(message)

    val movements = mutableListOf<AeroErpMovement>()
    var skipped = 0
    for (raw in data) {
        val seat = readAeroMovementSeat(raw)
        if (seat != null) movements.add(seat) else skipped += 1
    }
    return AeroMovementsResult.Ok(movements, skipped)
}

/**
 * Reads one seat, or refuses it.
 *
 * Strict on purpose: a seat with a made-up quantity reconciles against the wrong launch, so a shape this
 * client half-understands is worse than an absent one.
 */
private fun readAeroMovementSeat(raw: JsonElement): AeroErpMovement? {
    val record = raw as? JsonObject ?: return null

    val entLan = record["ENT_LAN"].aeroInt() ?: return null
    if (entLan <= 0) return null

    val quantity = record["PRO_QTD"].aeroDouble() ?: return null
    if (!quantity.isFinite() || quantity < 0) return null

    val productCode = record["PRO_COD"].aeroText() ?: return null
    val productDesc = record["PRO_DES"].aeroText()?.let(::repairErpEncoding) ?: return null
    val entryDate = record["ENT_DTA"].aeroDateText() ?: return null
    val operatorName = record["ENT_USU"].aeroText()?.let(::repairErpEncoding) ?: return null
    val movementType = record["ENTSAI"].aeroText() ?: return null
    if (movementType != "E" && movementType != "S") return null

    return AeroErpMovement(
        entLan = entLan,
        productCode = productCode,
        productDesc = productDesc,
        quantity = quantity,
        entryDate = entryDate,
        operatorName = operatorName.uppercase(),
        movementType = movementType,
    )
}

/*
 * Every read below goes through `as? JsonPrimitive` rather than the `jsonPrimitive` extension, which throws
 * on a non-primitive: the ERP's answer is not something this client controls, and a mistyped field has to
 * be refused like any other unreadable one instead of escaping as an exception from inside a parser.
 */
private fun JsonElement?.aeroText(): String? =
    (this as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

private fun JsonElement?.aeroInt(): Int? = (this as? JsonPrimitive)?.intOrNull

private fun JsonElement?.aeroDouble(): Double? = (this as? JsonPrimitive)?.doubleOrNull

private fun JsonElement?.aeroBoolean(): Boolean? = (this as? JsonPrimitive)?.booleanOrNull

private fun JsonElement?.aeroDateText(): String? {
    val text = aeroText() ?: return null
    val match = Regex("^(\\d{4}-\\d{2}-\\d{2})").find(text) ?: return null
    return match.groupValues[1]
}

/** The parts of a Trindade launch the reconciliation compares. */
data class AeroLocalLaunch(
    val id: Int,
    val launchDate: String,
    val productCode: String,
    /** The launch in units: the ERP records units, and boxes are only how the operator counted them. */
    val units: Double,
    /** Who launched it here; a seat whose operator differs is somebody else's boxes. */
    val username: String,
    /** El asiento del ERP del que salió este lanzamiento, cuando se importó uno. */
    val entLan: Int? = null,
    val displayName: String? = null,
    val userId: Int? = null,
)

data class AeroMovementReconciliation(
    /** `ENT_LAN` of the seats Trindade also has. */
    val reconciled: List<Int>,
    /** Local launches already present in the ERP. */
    val matchedLaunchIds: List<Int>,
    /** Local launches the ERP did not report, so the screen can offer to resend them. */
    val unmatchedLaunchIds: List<Int>,
)

/**
 * Compares the ERP seats against the local launches of the day.
 *
 * The code is compared without its leading zeros (`001192` is `1192` here) and the quantity to three
 * decimals, because the two sides describe the same boxes with different padding and rounding. Each local
 * launch reconciles at most one seat: two identical seats mean the operator launched twice, and consuming
 * the launches in order keeps a duplicate from being reported as reconciled twice over.
 *
 * The operator is part of the identity of a launch, not a detail: two operators can record the same boxes on
 * the same day. A seat whose operator is unknown reconciles with nothing, because that would be a guess
 * dressed as a confirmation. A stock exit is never reconciled: Trindade records entries only.
 */
fun reconcileAeroMovements(
    movements: List<AeroErpMovement>,
    launches: List<AeroLocalLaunch>,
): AeroMovementReconciliation {
    val reconciled = mutableListOf<Int>()
    val matchedLaunchIds = mutableListOf<Int>()
    val consumed = mutableSetOf<Int>()

    // Primera pasada: un lanzamiento importado de un asiento es la misma línea del libro de la empresa, así
    // que se empareja digan lo que digan los nombres. El nombre nunca alcanzó -- la tableta escribe VICTOR
    // donde Trindade dice wilkin -- y rechazar ese par dejaba el asiento importable para siempre.
    val bySeat = launches.filter { it.entLan != null }.associate { it.entLan!! to it.id }
    for (movement in movements) {
        if (movement.movementType != "E") continue
        val id = bySeat[movement.entLan] ?: continue
        if (!consumed.add(id)) continue

        reconciled.add(movement.entLan)
        matchedLaunchIds.add(id)
    }

    // Segunda pasada: lo que se cargó acá a mano no tiene asiento y sigue emparejándose por día, producto,
    // unidades y nombre.
    fun compact(name: String?) = aeroOperatorKey(name).replace(Regex("\\s+"), "")
    fun identity(launch: AeroLocalLaunch) = launch.userId?.let { "id:$it" }
        ?: "user:${aeroOperatorKey(launch.username)}:${aeroOperatorKey(launch.displayName)}"
    val aliases = mutableMapOf<String, MutableSet<String>>()
    for (launch in launches) {
        for (name in listOf(launch.username, launch.displayName)) {
            val key = compact(name)
            if (key.isNotEmpty()) aliases.getOrPut(key) { mutableSetOf() }.add(identity(launch))
        }
    }

    val settledSeats = reconciled.toMutableSet()
    for (movement in movements) {
        if (movement.movementType != "E") continue
        if (movement.entLan in settledSeats) continue
        val operator = compact(movement.operatorName)
        val owners = aliases[operator] ?: continue
        if (operator.isEmpty() || owners.size != 1) continue
        val owner = owners.single()
        val key = aeroMovementKey(movement.entryDate, movement.productCode, movement.quantity)
        val launch = launches.firstOrNull {
            it.id !in consumed && identity(it) == owner &&
                aeroMovementKey(it.launchDate, it.productCode, it.units) == key &&
                listOf(it.username, it.displayName).any { name -> compact(name) == operator }
        } ?: continue
        consumed.add(launch.id)
        settledSeats.add(movement.entLan)
        reconciled.add(movement.entLan)
        matchedLaunchIds.add(launch.id)
    }

    val matched = matchedLaunchIds.toSet()
    return AeroMovementReconciliation(
        reconciled = reconciled,
        matchedLaunchIds = matchedLaunchIds,
        unmatchedLaunchIds = launches.filter { it.id !in matched }.map { it.id },
    )
}

/** La fecha de planta de un asiento, sin la hora que el ERP adjunta. */
private fun aeroDateOnly(value: String): String = value.trim().take(10)

private fun aeroMovementKey(date: String, code: String, quantity: Double): String {
    val digits = code.trim().trimStart('0').ifEmpty { "0" }
    val rounded = Math.round(quantity * 1000) / 1000.0
    return "${aeroDateOnly(date)}|$digits|$rounded"
}

/** The operator as both sides write it: padding and case are noise, a different name is not. */
private fun aeroOperatorKey(value: String?): String =
    value?.trim().orEmpty().uppercase().replace(Regex("\\s+"), " ")

/** Which controls of the integration screen a given operator may actually edit. */
data class AeroSettingsPermissions(
    /** The address decides where every launch of the shift goes, so it stays with the owner. */
    val canEditWsUrl: Boolean,
    /** Credentials belong to whoever is holding the phone and are typed by them. */
    val canEditCredentials: Boolean,
)

fun aeroSettingsEditable(username: String?): AeroSettingsPermissions {
    val clean = username?.trim().orEmpty()
    return AeroSettingsPermissions(
        // Host de planta fijado para todos; cada cuenta edita solo su credencial ERP.
        canEditWsUrl = false,
        canEditCredentials = clean.isNotEmpty(),
    )
}

/** The host and port a WebService address resolves to, with the scheme's default when none is written. */
data class AeroHostPort(val host: String, val port: Int)

fun aeroHostPort(wsUrl: String?): AeroHostPort? {
    val normalized = normalizeAeroWsUrl(wsUrl) ?: return null
    val uri = runCatching { URI(normalized) }.getOrNull() ?: return null
    val host = uri.host ?: return null
    val port = when {
        uri.port > 0 -> uri.port
        uri.scheme.equals("https", ignoreCase = true) -> 443
        else -> 80
    }
    return AeroHostPort(host, port)
}

/** Whether the three values a dispatch needs are present. */
fun aeroSettingsReady(wsUrl: String?, username: String?, password: String?): Boolean {
    if (aeroPinnedWsUrl(wsUrl) == null) return false
    if (username.isNullOrBlank()) return false
    if (password.isNullOrEmpty()) return false
    return true
}

/**
 * La frase del ERP dentro de un cuerpo de error HTTP, si la trae.
 *
 * El host de planta contesta el deadlock como HTTP 404 con el detalle
 * SQLSTATE -913 en el cuerpo; quedarse solo con el status perdía la
 * diferencia entre «el ERP rechazó por deadlock» y «host inalcanzable».
 */
fun erpErrorDetail(raw: String?): String? {
    val text = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val parsed = runCatching { Json.parseToJsonElement(text) }.getOrNull() as? JsonObject
    if (parsed != null) {
        for (key in listOf("message", "error", "detail")) {
            val value = parsed[key].aeroText()?.trim()?.takeIf { it.isNotEmpty() }
            if (value != null) return value.take(240)
        }
        return null
    }
    return text.take(240)
}
