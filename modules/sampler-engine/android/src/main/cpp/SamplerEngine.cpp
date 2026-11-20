#include "SamplerEngine.h"

#include <android/log.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <thread>

#define LOG_TAG "SamplerEngine"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace sampler {

namespace {
constexpr float kReleaseMs = 4.0f;  // fade used for choke / gate release / stop, avoids clicks
constexpr int kMaxCommandsPerCallback = 512;

inline bool validPad(int pad) { return pad >= 0 && pad < kNumPads; }
}  // namespace

SamplerEngine &SamplerEngine::instance() {
    static SamplerEngine engine;
    return engine;
}

// ---------------------------------------------------------------------------------------------
// Stream lifecycle (control threads only)
// ---------------------------------------------------------------------------------------------

bool SamplerEngine::start() {
    std::lock_guard<std::mutex> lock(streamMutex_);
    wantRunning_ = true;
    if (stream_) return true;
    return openAndStartLocked();
}

bool SamplerEngine::openAndStartLocked() {
    oboe::AudioStreamBuilder builder;
    builder.setDirection(oboe::Direction::Output)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)  // MMAP path when the device supports it
        ->setFormat(oboe::AudioFormat::Float)
        ->setChannelCount(oboe::ChannelCount::Stereo)
        ->setUsage(oboe::Usage::Game)
        ->setContentType(oboe::ContentType::Music)
        // Don't request a sample rate: the device's native rate avoids a resampler in the
        // output path. Samples are resampled at playback time instead.
        ->setDataCallback(this)
        ->setErrorCallback(this);

    oboe::Result result = builder.openStream(stream_);
    if (result != oboe::Result::OK || !stream_) {
        LOGE("openStream failed: %s", oboe::convertToText(result));
        stream_.reset();
        return false;
    }

    sampleRate_ = stream_->getSampleRate();
    tuner_ = std::make_unique<oboe::LatencyTuner>(*stream_);

    result = stream_->requestStart();
    if (result != oboe::Result::OK) {
        LOGE("requestStart failed: %s", oboe::convertToText(result));
        stream_->close();
        tuner_.reset();
        stream_.reset();
        return false;
    }
    LOGI("stream started: %d Hz, burst %d, %s, %s", stream_->getSampleRate(),
         stream_->getFramesPerBurst(),
         stream_->getAudioApi() == oboe::AudioApi::AAudio ? "AAudio" : "OpenSL ES",
         stream_->getSharingMode() == oboe::SharingMode::Exclusive ? "exclusive" : "shared");
    return true;
}

void SamplerEngine::stop() {
    std::lock_guard<std::mutex> lock(streamMutex_);
    wantRunning_ = false;
    if (stream_) {
        stream_->stop();
        stream_->close();
        tuner_.reset();
        stream_.reset();
    }
}

void SamplerEngine::onErrorAfterClose(oboe::AudioStream * /*stream*/, oboe::Result error) {
    // Typically ErrorDisconnected: headphones plugged/unplugged, BT route change, etc.
    // Oboe has already closed the stream. Reopen on a fresh thread so we never block the
    // callback thread on our mutex.
    LOGI("stream closed with %s, reopening", oboe::convertToText(error));
    std::thread([this] {
        std::lock_guard<std::mutex> lock(streamMutex_);
        tuner_.reset();
        stream_.reset();
        if (wantRunning_) openAndStartLocked();
    }).detach();
}

EngineInfo SamplerEngine::info() {
    std::lock_guard<std::mutex> lock(streamMutex_);
    EngineInfo i;
    i.activeVoices = activeVoices_.load(std::memory_order_relaxed);
    if (!stream_) return i;
    i.running = true;
    i.sampleRate = stream_->getSampleRate();
    i.framesPerBurst = stream_->getFramesPerBurst();
    i.bufferSizeFrames = stream_->getBufferSizeInFrames();
    i.aaudio = stream_->getAudioApi() == oboe::AudioApi::AAudio;
    i.exclusive = stream_->getSharingMode() == oboe::SharingMode::Exclusive;
    auto latency = stream_->calculateLatencyMillis();
    if (latency) i.latencyMs = latency.value();
    auto xruns = stream_->getXRunCount();
    if (xruns) i.xruns = xruns.value();
    return i;
}

// ---------------------------------------------------------------------------------------------
// Lock-free control API (any thread)
// ---------------------------------------------------------------------------------------------

bool SamplerEngine::setSample(int pad, std::shared_ptr<const SampleData> data) {
    if (!validPad(pad)) return false;
    Sample *sample = nullptr;
    if (data && data->frames >= 2) {
        sample = new Sample();
        sample->keep = data;
        sample->data = data->data.data();
        sample->frames = data->frames;
        sample->sampleRate = data->sampleRate;
    } else {
        data.reset();
    }
    if (!commands_.push(Command{CmdType::SetSample, pad, 0.0f, {}, sample, -1})) {
        delete sample;
        return false;
    }
    {
        std::lock_guard<std::mutex> lock(dataMutex_);
        padData_[pad] = std::move(data);
    }
    collectGarbage();
    return true;
}

bool SamplerEngine::copyPad(int srcPad, int dstPad) {
    if (!validPad(srcPad) || !validPad(dstPad)) return false;
    if (srcPad == dstPad) return true;
    if (!commands_.push(Command{CmdType::CopyPad, dstPad, 0.0f, {}, nullptr, srcPad})) return false;
    std::lock_guard<std::mutex> lock(dataMutex_);
    padData_[dstPad] = padData_[srcPad];
    return true;
}

void SamplerEngine::noteOn(int pad, float velocity) {
    if (!validPad(pad)) return;
    PadParams region;
    region.startFrame = -1;
    region.endFrame = -1;
    commands_.push(Command{CmdType::NoteOn, pad, std::clamp(velocity, 0.0f, 1.0f), region, nullptr, -1});
}

void SamplerEngine::previewRegion(int pad, int64_t startFrame, int64_t endFrame) {
    if (!validPad(pad)) return;
    PadParams region;
    region.startFrame = std::max<int64_t>(0, startFrame);
    region.endFrame = endFrame;
    commands_.push(Command{CmdType::NoteOn, pad, 1.0f, region, nullptr, -1});
}

void SamplerEngine::noteOff(int pad) {
    if (!validPad(pad)) return;
    commands_.push(Command{CmdType::NoteOff, pad, 0.0f, {}, nullptr, -1});
}

void SamplerEngine::setPadParams(int pad, const PadParams &params) {
    if (!validPad(pad)) return;
    commands_.push(Command{CmdType::SetParams, pad, 0.0f, params, nullptr, -1});
}

void SamplerEngine::stopAll() {
    commands_.push(Command{CmdType::StopAll, 0, 0.0f, {}, nullptr, -1});
}

std::shared_ptr<const SampleData> SamplerEngine::padData(int pad) {
    if (!validPad(pad)) return nullptr;
    std::lock_guard<std::mutex> lock(dataMutex_);
    return padData_[pad];
}

void SamplerEngine::computePeaks(const SampleData &d, int64_t start, int64_t end, int buckets, float *out) {
    start = std::clamp<int64_t>(start, 0, d.frames);
    end = std::clamp<int64_t>(end < 0 ? d.frames : end, start, d.frames);
    const double perBucket = buckets > 0 ? static_cast<double>(end - start) / buckets : 0.0;
    for (int b = 0; b < buckets; ++b) {
        int64_t from = start + static_cast<int64_t>(b * perBucket);
        int64_t to = std::max(from + 1, start + static_cast<int64_t>((b + 1) * perBucket));
        to = std::min(to, end);
        float lo = 0.0f, hi = 0.0f;
        // Very wide buckets are sampled with a stride; the waveform looks the same and a
        // full redraw of a long sample stays well under a millisecond.
        const int64_t step = std::max<int64_t>(1, (to - from) / 2048);
        for (int64_t f = from; f < to; f += step) {
            float m = 0.5f * (d.data[f * 2] + d.data[f * 2 + 1]);
            lo = std::min(lo, m);
            hi = std::max(hi, m);
        }
        out[b * 2] = lo;
        out[b * 2 + 1] = hi;
    }
}

void SamplerEngine::collectGarbage() {
    Sample *s = nullptr;
    while (garbage_.pop(s)) delete s;
}

// ---------------------------------------------------------------------------------------------
// Audio thread. No locks, no allocation, no logging, no JNI in here.
// ---------------------------------------------------------------------------------------------

void SamplerEngine::releaseRef(Sample *s) {
    if (s && --s->refs == 0) {
        // Hand the buffer back to a normal thread for deletion. If the queue is somehow
        // full we leak it rather than free memory on the real-time thread.
        garbage_.push(s);
    }
}

void SamplerEngine::finishVoice(Voice &v) {
    releaseRef(v.sample);
    v = Voice{};
}

void SamplerEngine::releaseVoice(Voice &v) {
    if (!v.active || v.releasing) return;
    v.releasing = true;
    float fadeFrames = std::max(1.0f, kReleaseMs * 0.001f * sampleRate_.load(std::memory_order_relaxed));
    v.envelopeStep = v.envelope / fadeFrames;
}

void SamplerEngine::startVoice(int pad, float velocity, int64_t startOverride, int64_t endOverride) {
    PadState &p = pads_[pad];
    if (!p.sample || p.sample->frames < 2) return;

    const int64_t frames = p.sample->frames;
    int64_t start = startOverride >= 0 ? startOverride : p.params.startFrame;
    int64_t end = startOverride >= 0 ? endOverride : p.params.endFrame;
    if (end < 0 || end > frames) end = frames;
    start = std::clamp<int64_t>(start, 0, frames - 1);
    if (end - start < 2) return;

    if (p.params.mono) {
        for (auto &v : voices_) {
            if (v.active && v.pad == pad) releaseVoice(v);
        }
    }

    // Free voice, else steal the oldest one.
    Voice *slot = nullptr;
    for (auto &v : voices_) {
        if (!v.active) { slot = &v; break; }
    }
    if (!slot) {
        slot = &voices_[0];
        for (auto &v : voices_) {
            if (v.startedAt < slot->startedAt) slot = &v;
        }
        finishVoice(*slot);
    }

    p.sample->refs++;
    slot->active = true;
    slot->releasing = false;
    slot->pad = pad;
    slot->sample = p.sample;
    slot->position = static_cast<double>(start);
    slot->endFrame = end;
    slot->rate = (static_cast<double>(p.sample->sampleRate) / sampleRate_.load(std::memory_order_relaxed)) *
                 std::pow(2.0, p.params.pitchSemitones / 12.0);
    slot->gain = p.params.gain * velocity;
    slot->envelope = 1.0f;
    slot->envelopeStep = 0.0f;
    slot->startedAt = ++voiceCounter_;
}

void SamplerEngine::handleCommand(const Command &cmd) {
    switch (cmd.type) {
        case CmdType::NoteOn:
            startVoice(cmd.pad, cmd.value, cmd.params.startFrame, cmd.params.endFrame);
            break;
        case CmdType::NoteOff:
            if (pads_[cmd.pad].params.gate) {
                for (auto &v : voices_) {
                    if (v.active && v.pad == cmd.pad) releaseVoice(v);
                }
            }
            break;
        case CmdType::SetSample: {
            PadState &p = pads_[cmd.pad];
            if (cmd.sample) cmd.sample->refs++;
            releaseRef(p.sample);
            p.sample = cmd.sample;
            break;
        }
        case CmdType::CopyPad: {
            PadState &dst = pads_[cmd.pad];
            Sample *src = pads_[cmd.srcPad].sample;
            if (src) src->refs++;
            releaseRef(dst.sample);
            dst.sample = src;
            break;
        }
        case CmdType::SetParams:
            pads_[cmd.pad].params = cmd.params;
            break;
        case CmdType::StopAll:
            for (auto &v : voices_) releaseVoice(v);
            break;
    }
}

oboe::DataCallbackResult SamplerEngine::onAudioReady(oboe::AudioStream * /*stream*/, void *audioData,
                                                     int32_t numFrames) {
    if (tuner_) tuner_->tune();  // grows the buffer only if underruns actually happen

    Command cmd;
    for (int i = 0; i < kMaxCommandsPerCallback && commands_.pop(cmd); ++i) handleCommand(cmd);

    auto *out = static_cast<float *>(audioData);
    std::memset(out, 0, sizeof(float) * 2 * numFrames);

    int active = 0;
    for (auto &v : voices_) {
        if (!v.active) continue;
        const float *d = v.sample->data;
        const int64_t frames = v.endFrame;  // interpolation reads frame idx+1 < endFrame <= sample frames

        for (int32_t f = 0; f < numFrames; ++f) {
            const auto idx = static_cast<int64_t>(v.position);
            if (idx >= frames - 1) { finishVoice(v); break; }
            const float frac = static_cast<float>(v.position - static_cast<double>(idx));
            const float *a = d + idx * 2;
            const float l = a[0] + (a[2] - a[0]) * frac;
            const float r = a[1] + (a[3] - a[1]) * frac;
            const float g = v.gain * v.envelope;
            out[f * 2] += l * g;
            out[f * 2 + 1] += r * g;

            v.position += v.rate;
            if (v.releasing) {
                v.envelope -= v.envelopeStep;
                if (v.envelope <= 0.0f) { finishVoice(v); break; }
            }
        }
        if (v.active) ++active;
    }

    // Safety clip so stacked hits can't exceed full scale.
    for (int32_t i = 0; i < numFrames * 2; ++i) out[i] = std::clamp(out[i], -1.0f, 1.0f);

    activeVoices_.store(active, std::memory_order_relaxed);
    return oboe::DataCallbackResult::Continue;
}

}  // namespace sampler
