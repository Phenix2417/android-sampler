#pragma once

#include <cstring>  // must precede Oboe.h (FullDuplexStream.h uses memset)
#include <oboe/Oboe.h>

#include <atomic>
#include <bitset>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <string>
#include <vector>

#include "Effects.h"
#include "Instrument.h"
#include "MidiOutInstrument.h"
#include "MpmcQueue.h"
#include "SamplerInstrument.h"
#include "SoundFont.h"
#include "Song.h"
#include "SynthInstrument.h"
#include "Types.h"

namespace daw {

struct EngineInfo {
    bool running = false;
    int sampleRate = 0;
    int framesPerBurst = 0;
    int bufferSizeFrames = 0;
    bool aaudio = false;
    bool exclusive = false;
    double latencyMs = -1;
    int xruns = 0;
    int activeVoices = 0;
};

struct TransportState {
    bool playing = false;
    bool recording = false;
    double tick = 0;
};

struct RecordedNote {
    int slot;
    int pitch;
    float velocity;
    double tick;
    bool on;
};

struct RecordResult {
    int assetId = -1;  // -1: no audio was recorded
    double startTick = 0;
    int64_t frames = 0;
    int sampleRate = 0;
};

// Single-producer single-consumer float ring for the mic input thread -> drain thread.
class FloatRing {
public:
    explicit FloatRing(size_t capacityPow2) : buf_(capacityPow2), mask_(capacityPow2 - 1) {}
    size_t write(const float *src, size_t n) {
        const size_t w = w_.load(std::memory_order_relaxed), r = r_.load(std::memory_order_acquire);
        const size_t space = buf_.size() - (w - r);
        n = std::min(n, space);
        for (size_t i = 0; i < n; ++i) buf_[(w + i) & mask_] = src[i];
        w_.store(w + n, std::memory_order_release);
        return n;
    }
    size_t read(std::vector<float> &dst) {
        const size_t r = r_.load(std::memory_order_relaxed), w = w_.load(std::memory_order_acquire);
        for (size_t i = r; i < w; ++i) dst.push_back(buf_[i & mask_]);
        r_.store(w, std::memory_order_release);
        return w - r;
    }
    void reset() { r_ = 0; w_ = 0; }

private:
    std::vector<float> buf_;
    size_t mask_;
    std::atomic<size_t> w_{0}, r_{0};
};

class DawEngine : public oboe::AudioStreamDataCallback,
                  public oboe::AudioStreamErrorCallback,
                  public GarbageSink {
public:
    static DawEngine &instance();

    // ---- stream ----
    bool start();
    void shutdown();
    EngineInfo info();

    // ---- arrangement / instruments (control threads) ----
    bool setSong(const double *data, size_t n);
    bool setTrackInstrument(int slot, int type);
    void setSynthParams(int slot, const float *values, int n);

    // ---- sampler plugin (control threads) ----
    bool samplerLoad(int slot, int pad, std::shared_ptr<const SampleData> data);  // nullptr clears
    bool samplerCopyPad(int slot, int src, int dst);
    void samplerSetPadParams(int slot, int pad, const PadParams &p);
    void samplerSetTimeLock(int slot, int pad, bool on);
    void samplerPreview(int slot, int pad, int64_t start, int64_t end);
    std::shared_ptr<const SampleData> samplerPadData(int slot, int pad);

    // ---- live playing (any thread; recorded while recording) ----
    void noteOn(int slot, int pitch, float velocity, float pan = 0.0f, float cents = 0.0f);
    void noteOff(int slot, int pitch);
    void allNotesOff();

    // ---- SoundFont tracks (control threads). Returns false with error set if the file can't be used.
    struct SfPresetInfo { int bank, program; std::string name; };
    bool sfLoad(int slot, const char *path, std::vector<SfPresetInfo> &presets, std::string &error);
    void sfSetPreset(int slot, int index);

    // ---- MIDI out tracks: fills out with (slot, status, data1, data2) per message; returns the count.
    int drainMidi(int32_t *out, int maxMessages);

    // ---- transport ----
    void play();
    void stop();
    void setPosition(double tick);
    void setMetronome(bool on);
    // One metronome click right now (count-in before recording), accent = the bar's first beat.
    void click(bool accent);
    // Spoken count-in: register up to 4 one-shot sounds (stereo interleaved), then play one now.
    void setVoice(int index, std::shared_ptr<const SampleData> data);
    void voice(int index);
    TransportState transport() const;
    // Notes the sequencer holds on a slot now (bits 0-63 in lo, 64-127 in hi).
    void sequencedNotes(int slot, uint64_t &lo, uint64_t &hi) const;
    // recordAudio: also capture the mic (needs RECORD_AUDIO already granted).
    // source: kSourceNone (MIDI only), kSourceMic, or kSourceExternal (phone audio fed through
    // writeCapture from Android's playback-capture AudioRecord).
    static constexpr int kSourceNone = 0, kSourceMic = 1, kSourceExternal = 2;
    bool startRecording(int source);
    void writeCapture(const float *stereo, int frames);  // any single producer thread
    RecordResult stopRecording(bool keepPlaying = false);  // keepPlaying: the transport runs on
    std::vector<RecordedNote> takeRecordedNotes();

    // ---- audio assets (audio clips) ----
    int addAsset(std::shared_ptr<const SampleData> data);
    std::shared_ptr<const SampleData> asset(int id);

    void collectGarbage();
    void dispose(Deletable *d) override;  // audio thread safe

    // ---- oboe ----
    oboe::DataCallbackResult onAudioReady(oboe::AudioStream *stream, void *audioData, int32_t numFrames) override;
    void onErrorAfterClose(oboe::AudioStream *stream, oboe::Result error) override;

private:
    DawEngine();

    enum class Cmd : uint8_t {
        SetSong, SetInstrument, SynthParams, NoteOn, NoteOff, AllNotesOff, Play, Stop, SetPosition,
        StartRecord, StopRecord, SamplerCopyPad, SamplerSetSample, SamplerParams, SamplerPreview, UpdateSampleRate,
        SamplerSetLocked, SfSetBank, SfPreset,
    };
    struct Command {
        Cmd type;
        int slot;
        int a;
        int b;
        double d0;
        double d1;
        float f[SynthParams::kCount];
        Deletable *ptr;
    };
    bool push(const Command &c);
    static Command make(Cmd type, int slot = 0, int a = 0, int b = 0, double d0 = 0, double d1 = 0, Deletable *ptr = nullptr);

    // audio thread
    void handle(const Command &c);
    void processChunk(float *out, int n);
    void releaseSequencedNotes(int slot);
    void renderAudioClips(const TrackData &t, float *l, float *r, int frameStart, int frames, double tick, double ticksPerFrame);

    bool openOutputLocked();
    bool openInputLocked();
    void closeInputLocked();

    // ---- control state ----
    std::mutex streamMutex_;
    std::shared_ptr<oboe::AudioStream> out_;
    std::shared_ptr<oboe::AudioStream> in_;
    std::unique_ptr<oboe::LatencyTuner> tuner_;
    std::atomic<bool> wantRunning_{false};

    std::mutex dataMutex_;
    std::map<int, std::shared_ptr<const SampleData>> assets_;
    int nextAssetId_ = 1;
    std::shared_ptr<const SampleData> padData_[kMaxTracks][kNumPads];
    // TIME LOCK (control side): wanted state, current tune, the tune the stretched copy was made
    // for (NaN = none), and a generation so a stale background stretch is dropped.
    bool timeLock_[kMaxTracks][kNumPads] = {};
    float padPitch_[kMaxTracks][kNumPads] = {};
    float lockedFor_[kMaxTracks][kNumPads];
    std::atomic<int> lockGen_[kMaxTracks][kNumPads];
    void updateTimeLock(int slot, int pad, bool force);
    int instType_[kMaxTracks];

    // recording
    class InputCallback : public oboe::AudioStreamDataCallback {
    public:
        explicit InputCallback(DawEngine *e) : e_(e) {}
        oboe::DataCallbackResult onAudioReady(oboe::AudioStream *s, void *data, int32_t n) override;
    private:
        DawEngine *e_;
    };
    InputCallback inputCallback_{this};
    FloatRing ring_{1u << 22};  // interleaved stereo
    std::atomic<bool> capturing_{false};
    std::atomic<bool> draining_{false};
    std::thread drainThread_;
    std::vector<float> recorded_;
    int inputChannels_ = 1;
    int64_t latencyCompFrames_ = 0;
    bool recordingAudio_ = false;

    // ---- queues ----
    MpmcQueue<Command, 2048> commands_;
    MpmcQueue<Deletable *, 1024> garbage_;
    MpmcQueue<RecordedNote, 4096> recordedNotes_;
    MidiQueue midiOut_;

    // ---- audio thread state ----
    Song *song_ = nullptr;
    Instrument *inst_[kMaxTracks] = {};
    StereoSvf filters_[kMaxTracks];
    Delay delays_[kMaxTracks];
    Reverb reverbs_[kMaxTracks];
    std::bitset<128> seqNotes_[kMaxTracks];
    std::bitset<128> liveNotes_[kMaxTracks];  // held from the screen / controllers (lights)
    float trackL_[kMaxBlock], trackR_[kMaxBlock], mixL_[kMaxBlock], mixR_[kMaxBlock];
    struct Ev { int offset; int pitch; float vel; int kind; float pan; float cents; NoteMod mod; };  // kind 0 off, 1 on, 2 all-off
    static constexpr int kMaxEv = 512;
    Ev evs_[kMaxTracks][kMaxEv];
    int evCount_[kMaxTracks] = {};
    struct Segment { int frameStart; int frames; double tick; };
    double clickPhase_ = 0;
    int clickRemaining_ = 0;
    int clickStart_ = -1;
    float clickFreq_ = 1000;
    int sampleRateAudio_ = 48000;

    // ---- shared atomics ----
    std::atomic<int> sampleRate_{48000};
    std::atomic<bool> playing_{false};
    std::atomic<bool> recording_{false};
    std::atomic<bool> metronome_{false};
    std::atomic<int> pendingClick_{0};  // 1 click, 2 accented click
    std::shared_ptr<const SampleData> voices_[4];
    std::atomic<int> pendingVoice_{0};  // index + 1
    const SampleData *voicePlay_ = nullptr;  // audio thread
    double voicePos_ = 0;
    std::atomic<double> tick_{0};
    std::atomic<double> recordStartTick_{0};
    std::atomic<int> activeVoices_{0};
    std::atomic<uint64_t> seqLo_[kMaxTracks] = {};
    std::atomic<uint64_t> seqHi_[kMaxTracks] = {};
};

}  // namespace daw
