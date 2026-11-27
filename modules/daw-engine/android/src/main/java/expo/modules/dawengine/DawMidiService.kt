package expo.modules.dawengine

import android.media.midi.MidiDeviceService
import android.media.midi.MidiReceiver

/** Lets other apps (on-screen MIDI keyboards, sequencers) play the DAW: their notes go where a controller's do. */
class DawMidiService : MidiDeviceService() {
  override fun onGetInputPortReceivers(): Array<MidiReceiver> = arrayOf(MidiIn.appReceiver)
}
