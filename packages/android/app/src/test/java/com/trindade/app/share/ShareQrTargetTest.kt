package com.trindade.app.share

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Where the QR code points, decided exactly as the web decides it (`ShareAppPage.tsx`, the QR effect):
 * `waLink || (platform === 'android' ? release.apkUrl : release.webUrl)`.
 *
 * The rule takes two facts and a link -- the platform, the release and the conversation -- and no third
 * thing. That is what keeps the code drawable while the administrator is still typing the worker's name or
 * a password is still unsaved: on the web it was tied to credentials, and it went blank exactly then.
 */
class ShareQrTargetTest {

    private val release = ShareReleaseInfo(
        version = "v0.9.1",
        apkUrl = "https://example.com/api/app/download-apk",
        webUrl = "https://example.com",
    )

    @Test
    fun `android without a phone points at the apk`() {
        assertEquals(release.apkUrl, qrTarget(SharePlatform.ANDROID, release, whatsappLink = null))
    }

    @Test
    fun `iphone without a phone points at the web`() {
        assertEquals(release.webUrl, qrTarget(SharePlatform.IOS, release, whatsappLink = null))
    }

    @Test
    fun `both without a phone points at the web, as the web screen draws it`() {
        // Only Android chooses the binary; the other two answers are the address the iPhone opens, so the
        // code never hands an APK to a phone that cannot install it.
        assertEquals(release.webUrl, qrTarget(SharePlatform.BOTH, release, whatsappLink = null))
    }

    @Test
    fun `a written phone wins over the platform in every choice`() {
        val link = "https://wa.me/5511999998888?text=oi"
        SharePlatform.entries.forEach { platform ->
            assertEquals("platform $platform", link, qrTarget(platform, release, whatsappLink = link))
        }
    }

    @Test
    fun `a phone with no digits does not hijack the destination`() {
        assertEquals(release.apkUrl, qrTarget(SharePlatform.ANDROID, release, whatsappLink = "   "))
    }
}
