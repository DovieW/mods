package com.doview.androidmods.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BusArrivalTest {
    @Test
    fun onlyAnAccurateRecentFixInsideTheRadiusFiresOnce() {
        val stop = StopCoordinates(40.0, -74.0)
        val trip = BusArrival(stop, 500)
        assertNull(trip.update(stop, 12f, 31_000))
        assertNull(trip.update(stop, 290f, 1_000))
        assertFalse(assertNotNull(trip.update(StopCoordinates(40.01, -74.0), 8f, 1_000)).arrived)
        // The center of the reading is inside, but the reported uncertainty overlaps the boundary.
        assertFalse(assertNotNull(trip.update(StopCoordinates(40.004, -74.0), 70f, 1_000)).arrived)
        assertTrue(assertNotNull(trip.update(stop, 6f, 1_000)).arrived)
        assertNull(trip.update(stop, 6f, 2_000))
    }

    @Test
    fun coordinateEntryRejectsPartialAndOutOfRangeValues() {
        assertEquals(StopCoordinates(40.7, -74.01), StopCoordinates.parse(" 40.7, -74.01 "))
        assertNull(StopCoordinates.parse("91, -74.01"))
        assertNull(StopCoordinates.parse("40.7, -181"))
        assertNull(StopCoordinates.parse("Stop at 40.7, -74.01"))
    }
}
