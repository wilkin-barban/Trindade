package com.trindade.app

import com.trindade.app.auth.RolePolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** D2: barra inferior diaria de cinco módulos y Estoque solo-admin rotulado en el cajón. */
class DailyNavigationD2Test {
    @Test
    fun dailyBarHasFivePlantModules() {
        assertEquals(5, MainActivity.TAB_DESTINATIONS.size)
        assertEquals(
            listOf(
                RolePolicy.EntryPoint.DASHBOARD,
                RolePolicy.EntryPoint.REPORTS,
                RolePolicy.EntryPoint.LOADING,
                RolePolicy.EntryPoint.MASSAS_LAUNCH,
                RolePolicy.EntryPoint.SALIDA,
            ),
            MainActivity.TAB_DESTINATIONS.map { it.entryPoint },
        )
    }

    @Test
    fun estoqueDrawerEntriesCarryNonOperationalBadge() {
        val links = MainActivity.DRAWER_ENTRIES
            .filterIsInstance<MainActivity.DrawerEntry.Link>()
            .map { it.destination }
        val estoque = links.filter {
            it.entryPoint == RolePolicy.EntryPoint.STOCK_COUNTER ||
                it.entryPoint == RolePolicy.EntryPoint.STOCK_HISTORY
        }
        assertEquals(2, estoque.size)
        assertTrue(estoque.all { it.badge == R.string.stock_not_operational_title })
        // Sigue fuera del alcance del trabajador.
        assertTrue(RolePolicy.EntryPoint.STOCK_COUNTER !in RolePolicy.visibleEntryPoints(RolePolicy.WORKER))
    }
}
