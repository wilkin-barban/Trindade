package com.trindade.app.share

import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder

/**
 * A QR symbol, as the modules it is made of.
 *
 * Deliberately not a bitmap: [size] modules per side and one bit each is the whole of what the screen needs,
 * and it is a value a JVM test can inspect without Android graphics, a device or Compose. The composable paints
 * it; nothing in here knows a screen exists.
 *
 * The quiet zone is not part of this: a symbol's own matrix ends where the last module ends, and how much white
 * surrounds it is the drawing decision, made once in the screen beside the size of the square it is drawn in.
 */
class ShareQrCode internal constructor(
    /** Modules per side, quiet zone excluded. Every QR symbol is 21 + 4n wide, 21 at the smallest. */
    val size: Int,
    private val modules: BooleanArray,
) {
    /** Whether the module at [x], [y] is dark -- that is, whether the code prints an ink square there. */
    fun isDark(x: Int, y: Int): Boolean = modules[y * size + x]

    /** How many modules the whole symbol is made of, so a test can prove the matrix is square and complete. */
    fun moduleCount(): Int = modules.size
}

/**
 * Encodes [text] as a QR code, or returns null when there is nothing to encode or the content cannot fit.
 *
 * Level M is what the web screen's `qrcode` library uses by default, and the choice is not cosmetic: the two
 * clients show the same code, so the same damaged print or screen glare has to leave the same chance of a read.
 *
 * Two facts make this one function rather than a couple of calls in the composable:
 *
 * * the symbol size is a consequence of the content -- a longer link is a denser, larger code -- so it is
 *   asserted once, here, instead of being guessed at the drawing site;
 * * an encoder that throws on content it cannot fit (a release link with a hand-typed query, say) must leave
 *   the screen drawing its refusal sentence, not crash the composition. A `null` is that answer.
 *
 * UTF-8 is declared rather than left to the encoder's ISO-8859-1 default because the destination can carry
 * percent-encoded text and because it is what the browser's encoder writes; a charset mismatch between the two
 * clients would surface only on the accented message WhatsApp pre-fills.
 */
fun encodeShareQrCode(
    text: String,
    errorCorrection: ErrorCorrectionLevel = ErrorCorrectionLevel.M,
): ShareQrCode? {
    if (text.isBlank()) return null
    val hints = mapOf<EncodeHintType, Any>(EncodeHintType.CHARACTER_SET to "UTF-8")
    val encoded = runCatching { Encoder.encode(text, errorCorrection, hints) }.getOrNull() ?: return null

    val matrix = encoded.matrix
    val size = matrix.width
    val modules = BooleanArray(size * size)
    for (y in 0 until size) {
        for (x in 0 until size) {
            modules[y * size + x] = matrix.get(x, y).toInt() == 1
        }
    }
    return ShareQrCode(size = size, modules = modules)
}
