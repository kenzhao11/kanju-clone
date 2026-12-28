package org.dpdns.zhuiju

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TvTask020RegressionTest {
    @Test fun launchResetsLegacySoftwareModeBeforePlaybackCoordinatorReadsIt() {
        val prefs = freshPreferences()
        prefs.edit()
            .putBoolean(TvRepository.KEY_SOFTWARE_DECODING, true)
            .putFloat(TvRepository.KEY_SPEED, 3f)
            .putString("lastLine:show-1", "1080P-官方V")
            .commit()

        launchTvActivity()

        assertFalse(prefs.getBoolean(TvRepository.KEY_SOFTWARE_DECODING, true))
        assertTrue(prefs.getBoolean(TvRepository.KEY_HARDWARE_DECODING_DEFAULT_MIGRATED, false))
        val playbackMode = decodeAttempt("1080P-官方V", 0, TvRepository(prefs).softwareDecoding(), null)
        assertFalse(playbackMode.software)
        assertEquals("user", playbackMode.reason)
        assertEquals(3f, TvRepository(prefs).speed(), 0f)
        assertEquals("1080P-官方V", TvRepository(prefs).lastLine("show-1"))
    }

    @Test fun launchOnFreshInstallWritesHardwareDefaultAndMigrationMarker() {
        val prefs = freshPreferences()

        launchTvActivity()

        assertFalse(prefs.getBoolean(TvRepository.KEY_SOFTWARE_DECODING, true))
        assertTrue(prefs.getBoolean(TvRepository.KEY_HARDWARE_DECODING_DEFAULT_MIGRATED, false))
        assertFalse(TvRepository(prefs).softwareDecoding())
        assertFalse(decodeAttempt("1080P-官方Z", 0, TvRepository(prefs).softwareDecoding(), null).software)
    }

    @Test fun laterLaunchKeepsUsersExplicitSoftwareChoice() {
        val prefs = freshPreferences()
        launchTvActivity()
        prefs.edit().putBoolean(TvRepository.KEY_SOFTWARE_DECODING, true).commit()

        launchTvActivity()

        assertTrue(TvRepository(prefs).softwareDecoding())
        assertTrue(prefs.getBoolean(TvRepository.KEY_HARDWARE_DECODING_DEFAULT_MIGRATED, false))
    }

    private fun freshPreferences() =
        ApplicationProvider.getApplicationContext<Context>()
            .getSharedPreferences("TvComposeActivity", Context.MODE_PRIVATE)
            .also { it.edit().clear().commit() }

    private fun launchTvActivity() {
        val activity = Robolectric.buildActivity(TvComposeActivity::class.java).setup()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        activity.pause().stop().destroy()
    }
}
