// SoundFont 2 instrument: reads an .sf2 (same rules as modules/daw-engine/web/sf2.ts) and plays
// its presets with looping samples and the SoundFont volume envelope.
#pragma once

#include <string>
#include <vector>

#include "Instrument.h"

namespace daw {

struct SfZone {
    int keyLo = 0, keyHi = 127, velLo = 0, velHi = 127;
    int64_t start = 0, end = 0, loopStart = 0, loopEnd = 0;  // frames in the whole sample data
    int loopMode = 0;                                        // 0 none, 1 loop, 3 loop while held
    int root = 60;
    float tune = 0;          // cents
    float scaleTuning = 100; // cents per key
    float rate = 44100;
    float gain = 1;
    float pan = 0;           // -1..1
    float delay = 0, attack = 0, hold = 0, decay = 0, sustain = 1, release = 0.01f;  // seconds / level
    int exclusive = 0;
};

struct SfPreset {
    int bank = 0, program = 0;
    std::string name;
    std::vector<SfZone> zones;
};

// A loaded file. Immutable once made; owned by the instrument, freed via the garbage queue.
struct SfBank : Deletable {
    std::vector<int16_t> pcm;
    std::vector<SfPreset> presets;
};

// Parses an .sf2 file from disk; nullptr (and error set) if it can't.
SfBank *loadSf2(const char *path, std::string &error);

class SfInstrument : public Instrument {
public:
    explicit SfInstrument(GarbageSink *garbage) : garbage_(garbage) {}
    ~SfInstrument() override;

    int type() const override { return kSoundFont; }
    void setSampleRate(int sr) override { sampleRate_ = sr; }
    void noteOn(int pitch, float velocity, float pan, float cents, NoteMod mod) override;
    void noteOff(int pitch) override;
    void allNotesOff() override;
    void render(float *left, float *right, int n) override;
    int activeVoices() const override;

    // audio thread
    void setBank(SfBank *bank);  // takes ownership; the old one goes to the garbage queue
    void setPreset(int index);

private:
    enum Stage { kOff, kDelay, kAttack, kHold, kDecay, kSustain, kRelease };
    struct Voice {
        Stage stage = kOff;
        const SfZone *z = nullptr;
        int key = 0;
        double pos = 0, step = 1;
        float level = 0;      // peak level (velocity × zone gain)
        float env = 0;        // current envelope gain 0..1
        float t = 0;          // time in the current stage
        float mul = 1;        // per-frame gain factor in decay / release (100 dB over the stage time)
        float gl = 1, gr = 1;
        bool released = false;
        uint32_t age = 0;
    };
    static constexpr int kVoices = 64;
    void release(Voice &v, float seconds);

    GarbageSink *garbage_;
    SfBank *bank_ = nullptr;
    int preset_ = 0;
    int sampleRate_ = 48000;
    Voice voices_[kVoices];
    uint32_t clock_ = 0;
};

}  // namespace daw
