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

// Decoded audio, always interleaved stereo float. Created on a loader thread, owned by the
// audio thread once handed over, and deleted back on a non-audio thread (see garbage queue).
struct Sample {
    std::vector<float> data;  // L R L R ...
    int64_t frames = 0;
    int sampleRate = 48000;
    int refs = 0;  // touched only on the audio thread
};

struct PadParams {
    float gain = 1.0f;
    float pitchSemitones = 0.0f;
    bool gate = false;  // true: plays while held, false: one-shot
    bool mono = true;   // true: retrigger cuts the previous hit (choke)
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
    bool setSample(int pad, Sample *sample);  // takes ownership; nullptr clears the pad
    void noteOn(int pad, float velocity);
    void noteOff(int pad);
    void setPadParams(int pad, const PadParams &params);
    void stopAll();

    // Frees samples the audio thread no longer uses. Call from a normal thread.
    void collectGarbage();

    // oboe callbacks
    oboe::DataCallbackResult onAudioReady(oboe::AudioStream *stream, void *audioData,
                                          int32_t numFrames) override;
    void onErrorAfterClose(oboe::AudioStream *stream, oboe::Result error) override;

private:
    SamplerEngine() = default;

    enum class CmdType : uint8_t { NoteOn, NoteOff, SetSample, SetParams, StopAll };
    struct Command {
        CmdType type;
        int pad;
        float value;
        PadParams params;
        Sample *sample;
    };

    struct Voice {
        bool active = false;
        bool releasing = false;
        int pad = -1;
        Sample *sample = nullptr;
        double position = 0.0;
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
    void startVoice(int pad, float velocity);
    void releaseVoice(Voice &v);
    void finishVoice(Voice &v);
    void releaseRef(Sample *s);

    // ---- control-thread state ----
    std::mutex streamMutex_;
    std::shared_ptr<oboe::AudioStream> stream_;
    std::unique_ptr<oboe::LatencyTuner> tuner_;
    std::atomic<bool> wantRunning_{false};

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
