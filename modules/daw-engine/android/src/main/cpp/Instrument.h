#pragma once

#include "Types.h"

namespace daw {

// Per-note FL-style attributes. Defaults are neutral.
//   rel  0..1: release time (0.5 = the instrument's own)
//   modx 0..1: filter (0.5 = open; lower = low-pass down to 100 Hz, higher = high-pass up to 6 kHz)
//   mody 0..1: filter resonance
struct NoteMod {
    float rel = 0.5f;
    float modx = 0.5f;
    float mody = 0.0f;
};

// An instrument plugin. All methods are called on the audio thread only.
class Instrument : public Deletable {
public:
    virtual int type() const = 0;
    virtual void setSampleRate(int sampleRate) = 0;
    // pan -1..1, cents: fine tune for this note only.
    virtual void noteOn(int pitch, float velocity, float pan = 0.0f, float cents = 0.0f, NoteMod mod = {}) = 0;
    virtual void noteOff(int pitch) = 0;
    virtual void allNotesOff() = 0;  // release (with a short fade)
    // Adds n frames of output into left/right.
    virtual void render(float *left, float *right, int n) = 0;
    virtual int activeVoices() const = 0;
};

}  // namespace daw
