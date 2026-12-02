package com.trindade.app.share

import androidx.annotation.StringRes
import com.trindade.app.R
import java.util.Locale
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The release the server has prepared and now serves, as the screen reads it back.
 *
 * Four facts and no file: what the button prepared is a binary on the server, so what the operator needs to
 * see is which build it is and how to recognise it -- the version the phones announce, the internal build
 * number the updater compares, the size of the download, and the digest that proves the file arrived as
 * published.
 */
data class PreparedApk(
    val version: String,
    val buildNumber: Int,
    /** The binary on disk, in bytes. */
    val size: Int,
    val sha256: String,
)

/**
 * Every way the server can refuse to prepare the APK, each with the sentence this app draws for it.
 *
 * The server answers a `code` and a `message`, and the message is English: it is a line for whoever reads the
 * API log, not something to put in front of an operator who reads Portuguese or Spanish. So the code is what
 * travels -- it is the contract -- and the sentence is ours, one resource per code.
 */
enum class ShareApkPrepareError(@StringRes val message: Int) {
    /** The internal channel is not there, or GitHub did not answer: neither the release nor an asset could be read. */
    CHANNEL_UNREACHABLE(R.string.share_apk_prepare_channel_unreachable),

    /** The channel exists but does not publish the three files a preparation needs, or its `build.json` is not trusted. */
    CHANNEL_INCOMPLETE(R.string.share_apk_prepare_channel_incomplete),

    /** Another preparation holds the folder: waiting is the answer, not racing it. */
    PREPARE_BUSY(R.string.share_apk_prepare_busy),

    /** The served folder already holds another file under this binary's name: it is not ours to overwrite. */
    TARGET_BUSY(R.string.share_apk_prepare_target_busy),

    /** The `build.json` announces one build and the APK it carries is another: the file contradicts the promise. */
    BUILD_DISAGREES(R.string.share_apk_prepare_build_disagrees),

    // The codes of `releases/latest`, which this API no longer answers. They stay for a screen talking to an older
    // server: removing them would change more than this slice needs.
    RELEASE_UNREACHABLE(R.string.share_apk_prepare_release_unreachable),
    ASSET_MISSING(R.string.share_apk_prepare_asset_missing),
    CHECKSUM_MISSING(R.string.share_apk_prepare_checksum_missing),
    CHECKSUM_MISMATCH(R.string.share_apk_prepare_checksum_mismatch),
    VERSION_CODE_UNREADABLE(R.string.share_apk_prepare_version_unreadable),
    RELEASE_NOT_NEWER(R.string.share_apk_prepare_not_newer),
    WRITE_FAILED(R.string.share_apk_prepare_write_failed),

    /** `403`: preparing is an administration action, and the session is not one. */
    FORBIDDEN(R.string.share_apk_prepare_forbidden),

    /** No answer at all: the request never reached the server, or the connection died on the way back. */
    UNREACHABLE(R.string.share_apk_prepare_unreachable),

    /** A refusal this build has no code for; it still gets a sentence instead of a bare status. */
    REFUSED(R.string.share_apk_failed),
    ;

    companion object {
        /**
         * The sentence for a refusal, chosen by the code the server named.
         *
         * The code wins over the status because a `502` covers seven different facts and an operator acting
         * on "something failed" is not acting at all. A code this build does not know falls back to the
         * status -- administrator-only, or refused -- rather than to the server's prose.
         */
        fun of(code: String?, status: Int): ShareApkPrepareError = when (code) {
            "APK_CHANNEL_UNREACHABLE" -> CHANNEL_UNREACHABLE
            "APK_CHANNEL_INCOMPLETE" -> CHANNEL_INCOMPLETE
            "APK_BUILD_DISAGREES" -> BUILD_DISAGREES
            "APK_TARGET_BUSY" -> TARGET_BUSY
            "APK_PREPARE_BUSY" -> PREPARE_BUSY
            "APK_RELEASE_UNREACHABLE" -> RELEASE_UNREACHABLE
            "APK_ASSET_MISSING" -> ASSET_MISSING
            "APK_CHECKSUM_MISSING" -> CHECKSUM_MISSING
            "APK_CHECKSUM_MISMATCH" -> CHECKSUM_MISMATCH
            "APK_VERSION_CODE_UNREADABLE" -> VERSION_CODE_UNREADABLE
            "APK_RELEASE_NOT_NEWER" -> RELEASE_NOT_NEWER
            "APK_WRITE_FAILED" -> WRITE_FAILED
            else -> if (status == 403) FORBIDDEN else REFUSED
        }
    }
}

/**
 * The size of the download as the web's own button writes it: one decimal and a `MB` suffix.
 *
 * The dot rather than the locale's comma is deliberate and is the one place this client copies the web
 * character for character: both clients describe the same file, and an operator comparing the two screens
 * should not be left wondering whether `11.4` and `11,4` are the same number.
 */
fun formatApkSize(bytes: Int): String =
    String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))

/**
 * The machine-readable reason in a refusal body, and nothing else from it.
 *
 * Only `code` is declared, so the `message` the server writes in English has no field to travel in and
 * cannot reach the screen even by accident. Null when the body is not an envelope -- an old server, or a
 * proxy's own error page -- which the caller reads as an unnamed refusal rather than as a crash.
 */
internal fun refusalCode(body: String?): String? =
    runCatching {
        body?.takeIf { it.isNotBlank() }?.let { refusalJson.decodeFromString<RefusalEnvelope>(it).code }
    }.getOrNull()

@Serializable
private data class RefusalEnvelope(val code: String? = null)

private val refusalJson = Json { ignoreUnknownKeys = true }
