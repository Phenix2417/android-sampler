#pragma once

#include "Instrument.h"

namespace daw {

struct PadParams {
    float gain = 1.0f;
    float pitchSemitones = 0.0f;
    bool gate = false;  // true: plays while held, false: one-shot
    bool mono = true;   // true: retrigger cuts the previous hit (choke)
    int64_t startFrame = 0;
    int64_t endFrame = -1;  // -1 = end of sample
    bool loop = false;      // plays round (start..end) until the note ends
};

// 16-pad sampler (MPC style). Pad i responds to MIDI note 36 + i.
class SamplerInstrument : public Instrument {
public:
    explicit SamplerInstrument(GarbageSink *sink) : sink_(sink) {}
    ~SamplerInstrument() override;  // runs on a control thread

    int type() const override { return kSampler; }
    void setSampleRate(int sr) override { sampleRate_ = sr; }
    void noteOn(int pitch, float velocity, float pan = 0.0f, float cents = 0.0f, NoteMod mod = {}) override;
    void noteOff(int pitch) override;
    void allNotesOff() override;
    void render(float *left, float *right, int n) override;
    int activeVoices() const override { return active_; }

    // Audio thread, via engine commands.
    void setSample(int pad, Sample *sample);  // takes a new ref; nullptr clears
    void copyPad(int src, int dst);
    void setPadParams(int pad, const PadParams &p);
    // TIME LOCK: a stretched copy of the pad's sample, used while the tune equals `semitones`.
    void setLocked(int pad, Sample *sample, float semitones);  // takes a new ref; nullptr clears
    void preview(int pad, int64_t start, int64_t end);

private:
    static constexpr int kVoices = 48;
    struct Voice {
        bool active = false;
        bool releasing = false;
        int pad = -1;
        Sample *sample = nullptr;
        double position = 0.0;
        int64_t endFrame = 0;
        int64_t loopStart = 0;
        bool loop = false;
        double rate = 1.0;
        float gainL = 1.0f;
        float gainR = 1.0f;
        float envelope = 1.0f;
        float envelopeStep = 0.0f;
        uint64_t startedAt = 0;
        float releaseS = 0.004f;  // fade length on release
        int ftype = -1;           // per-note filter: -1 off, 0 low-pass, 1 high-pass
        float fa1 = 0, fa2 = 0, fa3 = 0, fk = 2;
        float fs[2][2] = {{0, 0}, {0, 0}};
    };
    struct Pad {
        Sample *sample = nullptr;
        PadParams params;
        Sample *locked = nullptr;
        float lockedSemis = 0.0f;
    };

    void start(int pad, float velocity, int64_t startOverride, int64_t endOverride, float pan = 0.0f, float cents = 0.0f, NoteMod mod = {});
    void release(Voice &v, bool noteEnd = false);  // noteEnd: use the note's Release time
    void finish(Voice &v);
    void unref(Sample *s);

    GarbageSink *sink_;
    int sampleRate_ = 48000;
    Pad pads_[kNumPads];
    Voice voices_[kVoices];
    uint64_t counter_ = 0;
    int active_ = 0;
};

}  // namespace daw
