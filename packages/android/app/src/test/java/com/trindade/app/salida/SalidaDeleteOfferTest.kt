package com.trindade.app.salida

import com.trindade.app.contract.models.SalidaCreateResponseMovement
import com.trindade.app.contract.models.SalidaMovementErp
import com.trindade.app.contract.models.SalidaMovementLock
import com.trindade.app.contract.models.SalidaMovementReconciliation
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Excluir un borrador es del dueño o del Administrador, y sólo mientras el ERP no lo confirmó.
 *
 * Es la regla del servidor; la tarjeta la usa para no ofrecer una acción que va a terminar en 403 o en 409.
 */
class SalidaDeleteOfferTest {
    private fun movement(
        owner: String,
        status: SalidaMovementErp.Status?,
        lock: SalidaMovementLock? = null,
        uncertainIds: List<Int> = emptyList(),
        blockedIds: List<Int> = emptyList(),
    ) = SalidaCreateResponseMovement(
        id = 1,
        movementDate = "2026-11-19",
        userId = 1,
        username = owner,
        displayName = owner,
        createdAt = "2026-11-19T09:00:00.000Z",
        items = emptyList(),
        photos = emptyList(),
        totalUnits = 0,
        reconciliation = SalidaMovementReconciliation(
            status = SalidaMovementReconciliation.Status.pending,
            entLans = emptyList(),
            matchedItemIds = emptyList(),
        ),
        erp = status?.let { SalidaMovementErp(status = it, message = "x", sentAt = "2026-11-19T10:00:00.000Z") },

        erpUncertainItemIds = uncertainIds,
        erpVerifiedAbsentItemIds = emptyList(),
        erpBlockedItemIds = blockedIds,
        lock = lock,
)

    @Test
    fun `the owner can withdraw it while the ERP has not confirmed it`() {
        assertTrue(salidaOffersDelete(movement("ana", null), "ana", viewerIsAdmin = false))
        assertTrue(salidaOffersDelete(movement("ana", SalidaMovementErp.Status.failed), "ana", viewerIsAdmin = false))
    }

    @Test
    fun `another operator cannot, unless it is the Administrador`() {
        assertFalse(salidaOffersDelete(movement("ana", null), "wilkin", viewerIsAdmin = false))
        assertTrue(salidaOffersDelete(movement("ana", null), "wilkin", viewerIsAdmin = true))
    }

    @Test
    fun `a confirmed movement never offers it`() {
        assertFalse(salidaOffersDelete(movement("ana", SalidaMovementErp.Status.sent), "ana", viewerIsAdmin = true))
        assertFalse(salidaOffersDelete(movement("ana", SalidaMovementErp.Status.partial), "ana", viewerIsAdmin = true))
    }

    @Test
    fun `only an overridable claim lock offers the admin override`() {
        val claimActive = movement(
            "ana",
            null,
            lock = SalidaMovementLock(SalidaMovementLock.Reason.claimMinusActive, absolute = false),
        )
        assertTrue(salidaErpLocked(claimActive))
        assertFalse(salidaLockIsAbsolute(claimActive))
        assertFalse(salidaOffersDelete(claimActive, "ana", viewerIsAdmin = false))
        assertTrue(salidaOffersLockedDeleteOverride(claimActive, viewerIsAdmin = true))
        assertFalse(salidaOffersLockedDeleteOverride(claimActive, viewerIsAdmin = false))
    }

    @Test
    fun `an absolute lock never offers delete nor the admin override`() {
        val confirmed = movement(
            "ana",
            SalidaMovementErp.Status.sent,
            lock = SalidaMovementLock(SalidaMovementLock.Reason.erpMinusConfirmed, absolute = true),
        )
        val uncertainOnly = movement(
            "ana",
            null,
            uncertainIds = listOf(4),
            blockedIds = listOf(4),
            lock = SalidaMovementLock(SalidaMovementLock.Reason.erpMinusUncertain, absolute = false),
        )
        assertTrue(salidaLockIsAbsolute(confirmed))
        assertFalse(salidaOffersDelete(confirmed, "ana", viewerIsAdmin = true))
        assertFalse(salidaOffersLockedDeleteOverride(confirmed, viewerIsAdmin = true))

        // Legacy DTO without the summary: uncertain alone is overridable; another blocked item is absolute.
        assertFalse(salidaLockIsAbsolute(uncertainOnly))
        assertTrue(salidaLockIsAbsolute(uncertainOnly.copy(
            lock = null,
            erpBlockedItemIds = listOf(4, 5),
        )))
        assertTrue(salidaOffersLockedDeleteOverride(uncertainOnly.copy(lock = null), viewerIsAdmin = true))
    }
}
