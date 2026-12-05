#pragma once
// Linux stand-in for the slice of Oboe the shared engine uses: an output stream on SDL2 audio.
// Input (recording) is not available on handhelds: opening one fails.
#include <SDL.h>

#include <cstdint>
#include <memory>

namespace oboe {

enum class Result { OK = 0, ErrorInternal = -896, ErrorDisconnected = -899 };
inline const char *convertToText(Result r) { return r == Result::OK ? "OK" : "error"; }
enum class Direction { Output, Input };
enum class PerformanceMode { LowLatency };
enum class SharingMode { Exclusive, Shared };
enum class AudioFormat { Float };
enum class Usage { Game };
enum class ContentType { Music };
enum class AudioApi { Unspecified, AAudio, OpenSLES };
enum class SampleRateConversionQuality { Medium };
enum class InputPreset { Unprocessed };
enum class DataCallbackResult { Continue, Stop };
namespace ChannelCount { constexpr int Mono = 1, Stereo = 2; }

template <typename T>
struct ResultWithValue {
    bool ok = false;
    T v{};
    explicit operator bool() const { return ok; }
    T value() const { return v; }
};

class AudioStream;
struct AudioStreamDataCallback {
    virtual ~AudioStreamDataCallback() = default;
    virtual DataCallbackResult onAudioReady(AudioStream *s, void *data, int32_t frames) = 0;
};
struct AudioStreamErrorCallback {
    virtual ~AudioStreamErrorCallback() = default;
    virtual void onErrorAfterClose(AudioStream *, Result) {}
};

class AudioStream {
public:
    ~AudioStream() { close(); }
    int getSampleRate() const { return rate_; }
    int getFramesPerBurst() const { return burst_; }
    int getBufferSizeInFrames() const { return burst_ * 2; }
    int getChannelCount() const { return 2; }
    SharingMode getSharingMode() const { return SharingMode::Shared; }
    AudioApi getAudioApi() const { return AudioApi::Unspecified; }
    Direction getDirection() const { return Direction::Output; }
    ResultWithValue<double> calculateLatencyMillis() const { return {true, 1000.0 * burst_ * 2 / rate_}; }
    ResultWithValue<int32_t> getXRunCount() const { return {}; }
    Result requestStart() { if (dev_) SDL_PauseAudioDevice(dev_, 0); return Result::OK; }
    Result stop() { if (dev_) SDL_PauseAudioDevice(dev_, 1); return Result::OK; }
    Result close() {
        if (dev_) { SDL_CloseAudioDevice(dev_); dev_ = 0; }
        return Result::OK;
    }

private:
    friend class AudioStreamBuilder;
    static void fill(void *self, Uint8 *buf, int len) {
        auto *s = static_cast<AudioStream *>(self);
        const int frames = len / static_cast<int>(sizeof(float) * 2);
        if (s->cb_) s->cb_->onAudioReady(s, buf, frames);
        else SDL_memset(buf, 0, len);
    }
    SDL_AudioDeviceID dev_ = 0;
    int rate_ = 48000;
    int burst_ = 512;
    AudioStreamDataCallback *cb_ = nullptr;
};

class AudioStreamBuilder {
public:
    AudioStreamBuilder *setDirection(Direction d) { dir_ = d; return this; }
    AudioStreamBuilder *setPerformanceMode(PerformanceMode) { return this; }
    AudioStreamBuilder *setSharingMode(SharingMode) { return this; }
    AudioStreamBuilder *setFormat(AudioFormat) { return this; }
    AudioStreamBuilder *setChannelCount(int) { return this; }
    AudioStreamBuilder *setUsage(Usage) { return this; }
    AudioStreamBuilder *setContentType(ContentType) { return this; }
    AudioStreamBuilder *setSampleRate(int) { return this; }
    AudioStreamBuilder *setSampleRateConversionQuality(SampleRateConversionQuality) { return this; }
    AudioStreamBuilder *setInputPreset(InputPreset) { return this; }
    AudioStreamBuilder *setDataCallback(AudioStreamDataCallback *c) { cb_ = c; return this; }
    AudioStreamBuilder *setErrorCallback(AudioStreamErrorCallback *) { return this; }

    Result openStream(std::shared_ptr<AudioStream> &out) {
        if (dir_ == Direction::Input) return Result::ErrorInternal;
        if (!(SDL_WasInit(SDL_INIT_AUDIO) & SDL_INIT_AUDIO) && SDL_InitSubSystem(SDL_INIT_AUDIO) != 0) return Result::ErrorInternal;
        auto s = std::make_shared<AudioStream>();
        SDL_AudioSpec want{}, have{};
        want.freq = 48000;
        want.format = AUDIO_F32SYS;
        want.channels = 2;
        // 512 frames ≈ 10.7 ms: safe on the H700's Cortex-A53 cores.
        want.samples = 512;
        want.callback = &AudioStream::fill;
        want.userdata = s.get();
        s->cb_ = cb_;
        s->dev_ = SDL_OpenAudioDevice(nullptr, 0, &want, &have, SDL_AUDIO_ALLOW_FREQUENCY_CHANGE | SDL_AUDIO_ALLOW_SAMPLES_CHANGE);
        if (!s->dev_) return Result::ErrorInternal;
        s->rate_ = have.freq;
        s->burst_ = have.samples;
        out = s;
        return Result::OK;
    }

private:
    Direction dir_ = Direction::Output;
    AudioStreamDataCallback *cb_ = nullptr;
};

class LatencyTuner {
public:
    explicit LatencyTuner(AudioStream &) {}
    Result tune() { return Result::OK; }
};

}  // namespace oboe
