#pragma once

#include <bitset>

#include "Instrument.h"
#include "MpmcQueue.h"

namespace daw {

// One MIDI message on its way out to another app or device. The channel is added on the Java
// side (each track picks its device, port and channel there).
struct MidiMsg {
    int32_t slot;
    uint8_t status;  // 0x80 off, 0x90 on, 0xB0 control change (channel 0)
    uint8_t data1;
    uint8_t data2;
};
using MidiQueue = MpmcQueue<MidiMsg, 4096>;

// An "instrument" that makes no sound: its notes go out as MIDI (e.g. to a synth app such as
// AMB-R). A Java thread drains the queue and sends the messages to the track's MIDI port.
class MidiOutInstrument : public Instrument {
public:
    MidiOutInstrument(int slot, MidiQueue *queue) : slot_(slot), queue_(queue) {}
    bool muted = false;  // set by the engine each block (track mute / solo)

    int type() const override { return kMidi; }
    void setSampleRate(int) override {}
    void noteOn(int pitch, float velocity, float, float, NoteMod) override {
        if (muted || pitch < 0 || pitch > 127) return;
        if (on_[pitch]) send(0x80, pitch, 0);
        on_.set(pitch);
        const int v = static_cast<int>(velocity * 127.0f + 0.5f);
        send(0x90, pitch, static_cast<uint8_t>(v < 1 ? 1 : v > 127 ? 127 : v));
    }
    void noteOff(int pitch) override {
        if (pitch < 0 || pitch > 127 || !on_[pitch]) return;
        on_.reset(pitch);
        send(0x80, pitch, 0);
    }
    void allNotesOff() override {
        for (int p = 0; p < 128; ++p) if (on_[p]) send(0x80, p, 0);
        on_.reset();
        send(0xB0, 123, 0);  // All Notes Off, for anything stuck on the other side
    }
    void render(float *, float *, int) override {}
    int activeVoices() const override { return 0; }

private:
    void send(uint8_t status, int d1, uint8_t d2) { queue_->push({slot_, status, static_cast<uint8_t>(d1), d2}); }
    int slot_;
    MidiQueue *queue_;
    std::bitset<128> on_;
};

}  // namespace daw
