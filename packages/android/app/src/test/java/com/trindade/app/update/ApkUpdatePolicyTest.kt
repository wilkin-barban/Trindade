package com.trindade.app.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ApkUpdatePolicyTest {
    private val installed = ApkUpdateIdentity("com.example.work", 10L, setOf("test-certificate"))
    private val newer = installed.copy(versionCode = 11L)

    @Test fun `accepts the same package and signer with a newer build`() {
        assertNull(rejectApkUpdate(installed, newer))
    }

    @Test fun `rejects unreadable metadata and unrelated packages`() {
        assertEquals(ApkUpdateRejection.INVALID, rejectApkUpdate(installed, null))
        assertEquals(ApkUpdateRejection.PACKAGE, rejectApkUpdate(installed, newer.copy(packageName = "other")))
    }

    @Test fun `rejects missing signers and any different signer set`() {
        assertEquals(ApkUpdateRejection.SIGNATURE, rejectApkUpdate(installed, newer.copy(signers = emptySet())))
        assertEquals(ApkUpdateRejection.SIGNATURE, rejectApkUpdate(installed, newer.copy(signers = setOf("other"))))
        assertEquals(ApkUpdateRejection.SIGNATURE, rejectApkUpdate(installed, newer.copy(signers = installed.signers + "other")))
        assertEquals(ApkUpdateRejection.SIGNATURE, rejectApkUpdate(installed.copy(signers = emptySet()), newer.copy(signers = emptySet())))
    }

    @Test fun `rejects equal or older internal versions`() {
        assertEquals(ApkUpdateRejection.VERSION, rejectApkUpdate(installed, installed))
        assertEquals(ApkUpdateRejection.VERSION, rejectApkUpdate(installed, newer.copy(versionCode = 9L)))
    }
}
