package com.trindade.app.aero

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ErpProgressTest {
    @Test
    fun `slow notice starts at fifteen seconds`() {
        assertEquals(15, ERP_SLOW_NOTICE_SECONDS)
        (0..14).forEach { assertFalse(shouldShowErpSlowNotice(it)) }
        assertTrue(shouldShowErpSlowNotice(15))
        assertTrue(shouldShowErpSlowNotice(16))
    }

    @Test
    fun `progress emits increasing seconds`() = runTest {
        val seconds = mutableListOf<Int>()
        val job = launch { erpProgressSeconds().take(4).toList(seconds) }
        runCurrent()
        assertEquals(listOf(0), seconds)
        advanceTimeBy(3_000)
        runCurrent()
        job.join()
        assertEquals(listOf(0, 1, 2, 3), seconds)
    }

    @Test
    fun `progress stops when collector is cancelled`() = runTest {
        val seconds = mutableListOf<Int>()
        val job = launch { erpProgressSeconds().collect { seconds.add(it) } }
        runCurrent()
        advanceTimeBy(2_000)
        runCurrent()
        assertEquals(listOf(0, 1, 2), seconds)
        job.cancelAndJoin()
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(listOf(0, 1, 2), seconds)
    }
}
