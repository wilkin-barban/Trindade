package com.trindade.app.share

import com.trindade.app.BuildConfig

/**
 * Pure models and message builder for sharing the application via WhatsApp or other channels.
 */

/** How the credentials in the message got an account: created here, or picked from the ones that exist. */
enum class ShareCredentialMode {
    CREATE,
    EXISTING,
}

/** The role a worker created from this screen gets, and nothing else. */
const val QUICK_WORKER_ROLE_ID = 2

/** The digits a generated password is padded with, in order, as long as they are needed. */
internal const val PASSWORD_SEQUENCE = "1234567890123456789012345678901234567890"

/** The floor every generated password meets. */
internal const val PASSWORD_MIN_LENGTH = 15

/**
 * The temporary password handed to a new operator: the login plus the running digit sequence.
 *
 * Written out rather than randomized so the same login always yields the same password, which is what lets the
 * screen show the value before the account exists. It mirrors the web screen character for character.
 */
fun quickWorkerPassword(username: String): String {
    val base = username.trim().lowercase().take(PASSWORD_MIN_LENGTH)
    if (base.length >= PASSWORD_MIN_LENGTH) return base
    return base + PASSWORD_SEQUENCE.take(PASSWORD_MIN_LENGTH - base.length)
}

/**
 * The login a display name suggests: lower-case, no accents, words joined with dots.
 *
 * A suggestion, not a rule: the admin can type over it, so it strips whatever a login cannot carry instead of
 * trying to transliterate it.
 */
fun deriveUsername(displayName: String): String {
    val withoutAccents = java.text.Normalizer.normalize(displayName, java.text.Normalizer.Form.NFD)
        .replace(Regex("\\p{Mn}+"), "")
    return withoutAccents
        .lowercase()
        .replace(Regex("[^a-z0-9]+"), "")
}

/** Why the new worker could not be created; the screen turns each one into its own string. */
enum class ShareCreateError {
    NAME_REQUIRED,
    USERNAME_REQUIRED,
    DUPLICATED,
    REFUSED,
    UNREACHABLE,
    CREATION_REQUIRED,
}

enum class SharePlatform {
    ANDROID,
    IOS,
    BOTH,
}

private fun defaultReleaseVersion(): String =
    "v${BuildConfig.VERSION_NAME.removePrefix("v")}"

data class ShareReleaseInfo(
    val version: String = defaultReleaseVersion(),
    val apkUrl: String = "${BuildConfig.API_BASE_URL.trimEnd('/')}/api/app/download-apk",
    val webUrl: String = "https://trindademasas.duckdns.org",
)

/**
 * Where the QR code points.
 *
 * The web's rule, character for character (`ShareAppPage.tsx`: `waLink || (platform === 'android' ?
 * release.apkUrl : release.webUrl)`): a written phone hands the camera the conversation with the message
 * already loaded, and a blank one hands it the download link of the chosen platform. Only Android takes the
 * binary; the other two answers are the address an iPhone opens, since an APK is not something an iPhone can
 * install.
 *
 * It takes the platform, the release and the link -- and nothing else. Credentials and the worker are not
 * parameters here because they are not inputs to this decision: tying the code to them is what once left the
 * web screen with an empty square while the administrator typed a name, and the download link never needed a
 * worker to exist.
 */
fun qrTarget(
    platform: SharePlatform,
    release: ShareReleaseInfo,
    whatsappLink: String?,
): String {
    if (!whatsappLink.isNullOrBlank()) return whatsappLink
    return if (platform == SharePlatform.ANDROID) release.apkUrl else release.webUrl
}

data class ShareCredentials(
    val enabled: Boolean = true,
    val displayName: String? = null,
    val username: String? = null,
    val password: String? = null,
)

data class ShareMessageParams(
    val platform: SharePlatform = SharePlatform.ANDROID,
    val release: ShareReleaseInfo = ShareReleaseInfo(),
    val credentials: ShareCredentials? = null,
    val locale: String = "pt",
)

fun buildShareMessage(params: ShareMessageParams): String {
    val platform = params.platform
    val release = params.release
    val credentials = params.credentials
    val isEs = params.locale.startsWith("es")

    val parts = mutableListOf<String>()

    val title = if (isEs) "🥐 *Acceso a Trindade Massas*" else "🥐 *Acesso ao Trindade Massas*"
    parts.add(title)

    val displayName = credentials?.displayName?.trim()
    if (!displayName.isNullOrEmpty()) {
        val greeting = if (isEs) {
            "Hola, *$displayName*! A continuación tienes tus accesos al sistema:"
        } else {
            "Olá, *$displayName*! Seguem os seus acessos ao sistema:"
        }
        parts.add(greeting)
    } else {
        val intro = if (isEs) {
            "A continuación tienes los accesos oficiales al sistema:"
        } else {
            "Seguem os acessos oficiais ao sistema:"
        }
        parts.add(intro)
    }

    if (platform == SharePlatform.ANDROID || platform == SharePlatform.BOTH) {
        val androidTitle = if (isEs) "📱 *Aplicación Android:*" else "📱 *Aplicativo Android:*"
        val androidAction = if (isEs) {
            "Descarga e instala el APK oficial (${release.version}):"
        } else {
            "Baixe e instale o APK oficial (${release.version}):"
        }
        parts.add("$androidTitle\n$androidAction\n${release.apkUrl}")
    }

    if (platform == SharePlatform.IOS || platform == SharePlatform.BOTH) {
        val webTitle = if (isEs) {
            "🌐 *Acceso Web (iPhone / Navegador):*"
        } else {
            "🌐 *Acesso Web (iPhone e Navegador):*"
        }
        val webAction = if (isEs) "Ingresa por el enlace oficial:" else "Acesse pelo link oficial:"
        parts.add("$webTitle\n$webAction\n${release.webUrl}")
    }

    if (credentials?.enabled == true && !credentials.username.isNullOrBlank()) {
        val credTitle = if (isEs) "🔐 *Tus Credenciales:*" else "🔐 *Suas Credenciais:*"
        val userLabel = if (isEs) "Usuario" else "Usuário"
        val passLabel = if (isEs) "Contraseña" else "Senha"
        val passLine = credentials.password?.trim()?.takeIf { it.isNotEmpty() }
            ?.let { "\n$passLabel: *$it*" }
            .orEmpty()

        parts.add("$credTitle\n$userLabel: *${credentials.username.trim()}*$passLine")
    }

    val footer = if (isEs) {
        "Cualquier duda o soporte, consulta a la administración."
    } else {
        "Qualquer dúvida ou suporte, procure a administração."
    }
    parts.add(footer)

    return parts.joinToString("\n\n")
}
