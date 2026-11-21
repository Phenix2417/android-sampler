#pragma once

#include "Instrument.h"

namespace daw {

// Order matches the flat parameter array sent from JS (see src/daw/synth.ts).
struct SynthParams {
    float osc1Wave = 0;      // 0 saw, 1 square, 2 triangle, 3 sine
    float osc2Wave = 1;
    float osc2Semitones = 0;
    float osc2Detune = 7;    // cents
    float oscMix = 0.5f;     // 0 = osc1 only, 1 = osc2 only
    float cutoff = 1800;     // Hz
    float resonance = 0.3f;  // 0..1
    float envAmount = 3;     // octaves the filter envelope adds
    float fAttack = 0.005f, fDecay = 0.3f, fSustain = 0.2f, fRelease = 0.3f;  // seconds / level
    float aAttack = 0.005f, aDecay = 0.2f, aSustain = 0.7f, aRelease = 0.25f;
    float gain = 0.6f;
    float glide = 0;  // reserved
    static constexpr int kCount = 18;
    void fromArray(const float *v, int n);
};

// Polyphonic subtractive synth: 2 band-limited oscillators -> resonant low-pass -> amp.
class SynthInstrument : public Instrument {
public:
    SynthInstrument() = default;
    int type() const override { return kSynth; }
    void setSampleRate(int sr) override { sampleRate_ = sr; }
    void noteOn(int pitch, float velocity, float pan = 0.0f, float cents = 0.0f, NoteMod mod = {}) override;
    void noteOff(int pitch) override;
    void allNotesOff() override;
    void render(float *left, float *right, int n) override;
    int activeVoices() const override { return active_; }
    void setParams(const SynthParams &p) { params_ = p; }

private:
    struct Env {
        enum Stage { Off, Attack, Decay, Sustain, Release } stage = Off;
        float level = 0;
        float process(float a, float d, float s, float r, float dt);
    };
    struct Voice {
        bool active = false;
        int pitch = -1;
        bool held = false;
        float velocity = 1;
        float gainL = 1, gainR = 1;  // per-note pan
        float cents = 0;             // per-note fine tune
        float relMul = 1;            // per-note release scale
        float cutMul = 1;            // per-note cutoff scale (Mod X)
        float resAdd = 0;            // per-note extra resonance (Mod Y)
        double phase1 = 0, phase2 = 0;
        float ic1L = 0, ic2L = 0;  // SVF state
        Env amp, filter;
        uint64_t startedAt = 0;
    };
    static constexpr int kVoices = 16;

    SynthParams params_;
    Voice voices_[kVoices];
    int sampleRate_ = 48000;
    uint64_t counter_ = 0;
    int active_ = 0;
};

}  // namespace daw
