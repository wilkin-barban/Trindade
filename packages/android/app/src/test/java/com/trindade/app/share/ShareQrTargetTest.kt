package com.trindade.app.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * Where the QR code points: the download of the chosen platform, and nothing else.
 *
 * Never the WhatsApp conversation and never credentials: the message with the temporary password
 * travels by the send button to a number the administrator wrote, while a code on the screen can
 * be photographed by anyone standing next to the phone.
 */
class ShareQrTargetTest {

    private val release = ShareReleaseInfo(
        version = "v0.9.1",
        apkUrl = "https://example.com/api/app/download-apk",
        webUrl = "https://example.com",
    )

    @Test
    fun `android points at the apk`() {
        assertEquals(release.apkUrl, qrTarget(SharePlatform.ANDROID, release))
    }

    @Test
    fun `iphone points at the web`() {
        assertEquals(release.webUrl, qrTarget(SharePlatform.IOS, release))
    }

    @Test
    fun `both points at the web`() {
        // Only Android chooses the binary; the other two answers are the address the iPhone opens.
        assertEquals(release.webUrl, qrTarget(SharePlatform.BOTH, release))
    }

    @Test
    fun `no platform points at a whatsapp conversation`() {
        SharePlatform.entries.forEach { platform ->
            val target = qrTarget(platform, release)
            assertFalse("platform $platform", target.contains("wa.me"))
            assertFalse("platform $platform", target.contains("whatsapp"))
        }
    }
}
