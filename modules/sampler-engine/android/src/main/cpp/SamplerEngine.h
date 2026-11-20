#pragma once

#include <cstring>  // must precede Oboe.h (FullDuplexStream.h uses memset)
#include <oboe/Oboe.h>

#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <vector>

#include "MpmcQueue.h"

namespace sampler {

constexpr int kNumPads = 16;
constexpr int kMaxVoices = 48;

// Decoded audio, always interleaved stereo float. Immutable once created, so the control
// side (waveform peaks) can read it while the audio thread plays it.
struct SampleData {
    std::vector<float> data;  // L R L R ...
    int64_t frames = 0;
    int sampleRate = 48000;
};

// The audio thread's handle on a SampleData. Created on a control thread, owned by the audio
// thread once handed over, and deleted back on a control thread (see garbage queue), so the
// shared_ptr inside is never released on the audio thread. Several pads (chopped slices) can
// point at the same Sample.
struct Sample {
    std::shared_ptr<const SampleData> keep;
    const float *data = nullptr;
    int64_t frames = 0;
    int sampleRate = 48000;
    int refs = 0;  // touched only on the audio thread
};

struct PadParams {
    float gain = 1.0f;
    float pitchSemitones = 0.0f;
    bool gate = false;  // true: plays while held, false: one-shot
    bool mono = true;   // true: retrigger cuts the previous hit (choke)
    int64_t startFrame = 0;
    int64_t endFrame = -1;  // -1 = end of sample
};

struct EngineInfo {
    int sampleRate = 0;
    int framesPerBurst = 0;
    int bufferSizeFrames = 0;
    bool aaudio = false;
    bool exclusive = false;
    double latencyMs = -1.0;
    int xruns = 0;
    int activeVoices = 0;
    bool running = false;
};

class SamplerEngine : public oboe::AudioStreamDataCallback,
                      public oboe::AudioStreamErrorCallback {
public:
    static SamplerEngine &instance();

    bool start();
    void stop();
    EngineInfo info();

    // Thread-safe, lock-free, callable from any thread (UI, JS, loaders).
    bool setSample(int pad, std::shared_ptr<const SampleData> data);  // nullptr clears the pad
    bool copyPad(int srcPad, int dstPad);  // dst shares src's audio (no copy), e.g. for slices
    void noteOn(int pad, float velocity);
    // Plays [start, end) of a pad's sample, ignoring the pad's own region. Used to audition
    // slices in the editor. Choke/gain/pitch follow the pad.
    void previewRegion(int pad, int64_t startFrame, int64_t endFrame);
    void noteOff(int pad);
    void setPadParams(int pad, const PadParams &params);
    void stopAll();

    // Frees samples the audio thread no longer uses. Call from a normal thread.
    void collectGarbage();

    // Control-side view of a pad's audio for the waveform display (any non-audio thread).
    std::shared_ptr<const SampleData> padData(int pad);
    // Writes `buckets` (min, max) pairs of the mono mix over [start, end) into out.
    static void computePeaks(const SampleData &d, int64_t start, int64_t end, int buckets, float *out);

    // oboe callbacks
    oboe::DataCallbackResult onAudioReady(oboe::AudioStream *stream, void *audioData,
                                          int32_t numFrames) override;
    void onErrorAfterClose(oboe::AudioStream *stream, oboe::Result error) override;

private:
    SamplerEngine() = default;

    enum class CmdType : uint8_t { NoteOn, NoteOff, SetSample, CopyPad, SetParams, StopAll };
    struct Command {
        CmdType type;
        int pad;
        float value;
        PadParams params;  // SetParams; for NoteOn: params.startFrame/endFrame override if >= 0
        Sample *sample;
        int srcPad;
    };

    struct Voice {
        bool active = false;
        bool releasing = false;
        int pad = -1;
        Sample *sample = nullptr;
        double position = 0.0;
        int64_t endFrame = 0;
        double rate = 1.0;
        float gain = 1.0f;
        float envelope = 1.0f;
        float envelopeStep = 0.0f;
        uint64_t startedAt = 0;
    };

    struct PadState {
        Sample *sample = nullptr;
        PadParams params;
    };

    bool openAndStartLocked();
    void handleCommand(const Command &cmd);
    void startVoice(int pad, float velocity, int64_t startOverride, int64_t endOverride);
    void releaseVoice(Voice &v);
    void finishVoice(Voice &v);
    void releaseRef(Sample *s);

    // ---- control-thread state ----
    std::mutex streamMutex_;
    std::shared_ptr<oboe::AudioStream> stream_;
    std::unique_ptr<oboe::LatencyTuner> tuner_;
    std::atomic<bool> wantRunning_{false};
    std::mutex dataMutex_;
    std::shared_ptr<const SampleData> padData_[kNumPads];

    // ---- cross-thread queues ----
    MpmcQueue<Command, 1024> commands_;
    MpmcQueue<Sample *, 256> garbage_;

    // ---- audio-thread state ----
    PadState pads_[kNumPads];
    Voice voices_[kMaxVoices];
    uint64_t voiceCounter_ = 0;
    std::atomic<int> sampleRate_{48000};
    std::atomic<int> activeVoices_{0};
};

}  // namespace sampler
