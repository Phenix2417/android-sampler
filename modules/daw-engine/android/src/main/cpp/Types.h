#pragma once

#include <cstdint>
#include <memory>
#include <vector>

namespace daw {

constexpr int kMaxTracks = 16;      // track "slots"; each slot owns one instrument + fx chain
constexpr int kNumPads = 16;        // sampler pads, mapped to MIDI notes 36..51
constexpr int kPadBaseNote = 36;
constexpr int kPPQ = 960;           // ticks per quarter note
constexpr int kMaxBlock = 256;      // internal processing block (frames)

enum InstrumentType : int { kSampler = 0, kSynth = 1, kAudio = 2, kMidi = 3, kSoundFont = 4 };

// Anything the audio thread hands back to a control thread for deletion.
struct Deletable {
    virtual ~Deletable() = default;
};

// The audio thread may call this to dispose of objects without freeing memory itself.
struct GarbageSink {
    virtual void dispose(Deletable *d) = 0;
    virtual ~GarbageSink() = default;
};

// Decoded or recorded audio, interleaved stereo float. Immutable once created, so control
// threads (waveform peaks) and the audio thread can read it at the same time.
struct SampleData {
    std::vector<float> data;
    int64_t frames = 0;
    int sampleRate = 48000;
};

// Refcounted (audio-thread-only count) handle to SampleData, used by the sampler so several
// pads (chop slices) share one buffer. Deleted on a control thread via the garbage queue.
struct Sample : Deletable {
    std::shared_ptr<const SampleData> keep;
    const float *data = nullptr;
    int64_t frames = 0;
    int sampleRate = 48000;
    int refs = 0;
};

// WSOLA time stretch of interleaved stereo (TIME LOCK): output length = frames × factor, same
// pitch. Same algorithm as modules/daw-engine/web/stretch.ts.
std::shared_ptr<SampleData> stretchWsola(const SampleData &in, double factor);

// Writes `buckets` (min, max) pairs of the mono mix over [start, end) into out.
void computePeaks(const SampleData &d, int64_t start, int64_t end, int buckets, float *out);

}  // namespace daw
