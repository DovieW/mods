package com.doview.androidmods.bluetooth

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HandoffResumeTest {
    @Test fun onlyResumeAnEnabledAndProvisionedListener() {
        assertTrue(shouldResumeHandoff(true, true, false, true, true))
        assertFalse(shouldResumeHandoff(false, true, false, true, true))
        assertFalse(shouldResumeHandoff(true, false, false, true, true))
        assertFalse(shouldResumeHandoff(true, true, false, false, true))
        assertFalse(shouldResumeHandoff(true, true, false, true, false))
    }

    @Test fun disabledListenerCanFinishAnAuthorizedRadioRestore() {
        assertTrue(shouldResumeHandoff(false, true, true, true, true))
        assertFalse(shouldResumeHandoff(false, true, true, true, false))
    }
}
