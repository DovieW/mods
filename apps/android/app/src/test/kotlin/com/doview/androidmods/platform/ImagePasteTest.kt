package com.doview.androidmods.platform

import kotlin.test.Test
import kotlin.test.assertEquals

class ImagePasteTest {
    @Test fun waitsForChatGptFocusAndKeyboardBeforeDispatch() {
        assertEquals(ImageRoute.WAIT, imageRoute(true, false, true, true, true, false))
        assertEquals(ImageRoute.WAIT, imageRoute(true, true, false, false, false, false))
        assertEquals(ImageRoute.KEYBOARD, imageRoute(true, true, true, true, false, false))
    }

    @Test fun missingMimeTypesPreferAdvertisedPasteThenFocusedKeyboard() {
        assertEquals(ImageRoute.ACCESSIBILITY, imageRoute(true, true, true, false, true, false))
        assertEquals(ImageRoute.KEYBOARD, imageRoute(true, true, true, false, false, true))
        assertEquals(ImageRoute.ACCESSIBILITY, imageRoute(true, false, true, false, false, true))
        assertEquals(ImageRoute.ACCESSIBILITY, imageRoute(true, true, false, false, false, true))
    }

    @Test fun otherAppsKeepExistingRouting() {
        assertEquals(ImageRoute.ACCESSIBILITY, imageRoute(false, true, true, false, false, false))
        assertEquals(ImageRoute.KEYBOARD, imageRoute(false, true, true, true, false, false))
    }
}
