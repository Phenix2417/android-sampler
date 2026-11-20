#pragma once

#include "Types.h"

namespace daw {

// An instrument plugin. All methods are called on the audio thread only.
class Instrument : public Deletable {
public:
    virtual int type() const = 0;
    virtual void setSampleRate(int sampleRate) = 0;
    // pan -1..1, cents: fine tune for this note only.
    virtual void noteOn(int pitch, float velocity, float pan = 0.0f, float cents = 0.0f) = 0;
    virtual void noteOff(int pitch) = 0;
    virtual void allNotesOff() = 0;  // release (with a short fade)
    // Adds n frames of output into left/right.
    virtual void render(float *left, float *right, int n) = 0;
    virtual int activeVoices() const = 0;
};

}  // namespace daw
