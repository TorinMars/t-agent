package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FilePickTest {
    private val known = mapOf("png" to "image/png", "jpg" to "image/jpeg", "pdf" to "application/pdf", "txt" to "text/plain")
    private fun types(vararg accept: String) = FilePick.types(accept.toList()) { known[it] }

    @Test
    fun noAcceptListAsksForEverythingAndOffersPhotos() {
        assertEquals(PickTypes("*/*", emptyList(), true), FilePick.types(null) { null })
        assertEquals(PickTypes("*/*", emptyList(), true), types())
        assertEquals(PickTypes("*/*", emptyList(), true), types(""))
        assertEquals(PickTypes("*/*", emptyList(), true), types(" , "))
    }

    @Test
    fun oneTypeIsTheIntentType() {
        assertEquals(PickTypes("image/*", emptyList(), true), types("image/*"))
        assertEquals(PickTypes("application/pdf", emptyList(), false), types("application/pdf"))
        assertEquals("an extension goes through the map", PickTypes("image/png", emptyList(), true), types(".png"))
        assertEquals("case and spaces", PickTypes("image/jpeg", emptyList(), true), types("  IMAGE/JPEG "))
    }

    @Test
    fun severalTypesGoInTheExtraOverAnyType() {
        assertEquals(PickTypes("*/*", listOf("image/png", "image/jpeg"), true), types("image/png", "image/jpeg"))
        assertEquals("one entry with commas", PickTypes("*/*", listOf("image/png", "application/pdf"), true), types("image/png,.pdf"))
        assertEquals("no repeats", PickTypes("image/jpeg", emptyList(), true), types(".jpg,image/jpeg"))
        assertEquals(PickTypes("*/*", listOf("application/pdf", "text/plain"), false), types(".pdf", ".txt"))
    }

    @Test
    fun unknownAndBadTypesAreDropped() {
        assertEquals("only an unknown extension: everything", PickTypes("*/*", emptyList(), true), types(".xyz"))
        assertEquals(PickTypes("image/png", emptyList(), true), types(".xyz", "image/png"))
        assertEquals(PickTypes("application/pdf", emptyList(), false), types("pdf", "image", "application/pdf", "../etc", "a/b/c", "/png"))
        assertEquals("a map answer that is no type", PickTypes("*/*", emptyList(), true), FilePick.types(listOf(".png")) { "png" })
    }

    @Test
    fun anyTypeAmongTheOthersAsksForEverything() {
        assertEquals(PickTypes("*/*", emptyList(), true), types("application/pdf", "*/*"))
    }

    @Test
    fun theCameraIsOfferedForPhotosOrACaptureInput() {
        assertTrue(FilePick.offersCamera(types(), false))
        assertTrue(FilePick.offersCamera(types("image/*"), false))
        assertTrue(FilePick.offersCamera(types(".png"), false))
        assertFalse(FilePick.offersCamera(types("application/pdf"), false))
        assertTrue(FilePick.offersCamera(types("application/pdf"), true))
    }

    @Test
    fun mergesTheSingleAddressAndTheClipWithoutRepeats() {
        assertEquals(listOf("content://a/1"), FilePick.mergeUris("content://a/1", emptyList()))
        assertEquals(listOf("content://a/1", "content://a/2", "content://a/3"), FilePick.mergeUris("content://a/1", listOf("content://a/1", "content://a/2", "content://a/3")))
        assertEquals("a clip only", listOf("content://a/2", "content://a/3"), FilePick.mergeUris(null, listOf("content://a/2", null, "", "content://a/3", "content://a/2")))
        assertEquals(listOf("content://a/9", "content://a/1"), FilePick.mergeUris("content://a/9", listOf("content://a/1")))
        assertEquals(emptyList<String>(), FilePick.mergeUris(" ", listOf(null, "")))
    }

    @Test
    fun theResultIsNullForACancelOrNothing() {
        assertNull(FilePick.result(false, "content://a/1", listOf("content://a/1"), null, false))
        assertNull("a cancel with a photo on disk", FilePick.result(false, null, emptyList(), "content://cam/1", true))
        assertNull(FilePick.result(true, null, emptyList(), null, false))
        assertNull("the camera was closed: an empty file", FilePick.result(true, null, emptyList(), "content://cam/1", false))
    }

    @Test
    fun theResultHoldsTheChosenAddressesOrThePhoto() {
        assertEquals(listOf("content://a/1", "content://a/2"), FilePick.result(true, null, listOf("content://a/1", "content://a/2"), null, false))
        assertEquals("a gallery wins over a stale photo", listOf("content://a/1"), FilePick.result(true, "content://a/1", emptyList(), "content://cam/1", true))
        assertEquals(listOf("content://cam/1"), FilePick.result(true, null, emptyList(), "content://cam/1", true))
        assertEquals("a camera that answers with its own address", listOf("content://cam/1"), FilePick.result(true, "content://cam/1", emptyList(), "content://cam/1", true))
    }
}
