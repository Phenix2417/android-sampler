#include "DawEngine.h"

#include <android/log.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <thread>

#define LOG_TAG "DawEngine"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace daw {

namespace {
inline bool validSlot(int s) { return s >= 0 && s < kMaxTracks; }
inline bool validPad(int p) { return p >= 0 && p < kNumPads; }
constexpr float kDelayMaxSeconds = 2.0f;
}  // namespace

DawEngine &DawEngine::instance() {
    static DawEngine engine;
    return engine;
}

DawEngine::DawEngine() {
    for (int &t : instType_) t = -1;
    for (auto &row : lockedFor_) for (float &f : row) f = NAN;
    for (auto &row : lockGen_) for (auto &g : row) g.store(0);
    for (auto &d : delays_) d.allocate(static_cast<int>(kDelayMaxSeconds * 48000));
    for (auto &r : reverbs_) r.allocate(48000);
}

DawEngine::Command DawEngine::make(Cmd type, int slot, int a, int b, double d0, double d1, Deletable *ptr) {
    Command c{};
    c.type = type;
    c.slot = slot;
    c.a = a;
    c.b = b;
    c.d0 = d0;
    c.d1 = d1;
    c.ptr = ptr;
    return c;
}

bool DawEngine::push(const Command &c) { return commands_.push(c); }

void DawEngine::dispose(Deletable *d) {
    if (d) garbage_.push(d);  // if full we leak rather than free on the audio thread
}

void DawEngine::collectGarbage() {
    Deletable *d = nullptr;
    while (garbage_.pop(d)) delete d;
}

// =============================================================================================
// Streams
// =============================================================================================

bool DawEngine::start() {
    std::lock_guard<std::mutex> lock(streamMutex_);
    wantRunning_ = true;
    if (out_) return true;
    return openOutputLocked();
}

bool DawEngine::openOutputLocked() {
    oboe::AudioStreamBuilder b;
    b.setDirection(oboe::Direction::Output)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)
        ->setFormat(oboe::AudioFormat::Float)
        ->setChannelCount(oboe::ChannelCount::Stereo)
        ->setUsage(oboe::Usage::Game)
        ->setContentType(oboe::ContentType::Music)
        ->setDataCallback(this)
        ->setErrorCallback(this);
    oboe::Result r = b.openStream(out_);
    if (r != oboe::Result::OK || !out_) {
        LOGE("open output failed: %s", oboe::convertToText(r));
        out_.reset();
        return false;
    }
    const int sr = out_->getSampleRate();
    if (sr != sampleRate_.load()) {
        // The callback isn't running yet, so the fx buffers can be resized here.
        for (auto &d : delays_) d.allocate(static_cast<int>(kDelayMaxSeconds * sr));
        for (auto &rv : reverbs_) rv.allocate(sr);
    }
    sampleRate_ = sr;
    push(make(Cmd::UpdateSampleRate));
    tuner_ = std::make_unique<oboe::LatencyTuner>(*out_);
    r = out_->requestStart();
    if (r != oboe::Result::OK) {
        LOGE("start output failed: %s", oboe::convertToText(r));
        out_->close();
        tuner_.reset();
        out_.reset();
        return false;
    }
    LOGI("output %d Hz burst %d %s", sr, out_->getFramesPerBurst(),
         out_->getSharingMode() == oboe::SharingMode::Exclusive ? "exclusive" : "shared");
    return true;
}

void DawEngine::shutdown() {
    std::lock_guard<std::mutex> lock(streamMutex_);
    wantRunning_ = false;
    capturing_ = false;
    closeInputLocked();
    if (out_) {
        out_->stop();
        out_->close();
        tuner_.reset();
        out_.reset();
    }
}

void DawEngine::onErrorAfterClose(oboe::AudioStream *stream, oboe::Result error) {
    LOGI("stream closed: %s", oboe::convertToText(error));
    if (stream->getDirection() == oboe::Direction::Input) return;  // recording just ends
    std::thread([this] {
        std::lock_guard<std::mutex> lock(streamMutex_);
        tuner_.reset();
        out_.reset();
        if (wantRunning_) openOutputLocked();
    }).detach();
}

EngineInfo DawEngine::info() {
    std::lock_guard<std::mutex> lock(streamMutex_);
    EngineInfo i;
    i.activeVoices = activeVoices_.load(std::memory_order_relaxed);
    if (!out_) return i;
    i.running = true;
    i.sampleRate = out_->getSampleRate();
    i.framesPerBurst = out_->getFramesPerBurst();
    i.bufferSizeFrames = out_->getBufferSizeInFrames();
    i.aaudio = out_->getAudioApi() == oboe::AudioApi::AAudio;
    i.exclusive = out_->getSharingMode() == oboe::SharingMode::Exclusive;
    if (auto l = out_->calculateLatencyMillis()) i.latencyMs = l.value();
    if (auto x = out_->getXRunCount()) i.xruns = x.value();
    return i;
}

// =============================================================================================
// Control API
// =============================================================================================

bool DawEngine::setSong(const double *data, size_t n) {
    Song *s = Song::parse(data, n, [this](int id) { return asset(id); });
    if (!s) return false;
    if (!push(make(Cmd::SetSong, 0, 0, 0, 0, 0, s))) {
        delete s;
        return false;
    }
    collectGarbage();
    return true;
}

bool DawEngine::sfLoad(int slot, const char *path, std::vector<SfPresetInfo> &presets, std::string &error) {
    if (!validSlot(slot)) { error = "Bad track"; return false; }
    SfBank *bank = loadSf2(path, error);
    if (!bank) return false;
    presets.clear();
    for (const auto &p : bank->presets) presets.push_back({p.bank, p.program, p.name});
    if (!push(make(Cmd::SfSetBank, slot, 0, 0, 0, 0, bank))) {
        delete bank;
        error = "Engine busy";
        return false;
    }
    return true;
}

void DawEngine::sfSetPreset(int slot, int index) {
    if (validSlot(slot)) push(make(Cmd::SfPreset, slot, index));
}

int DawEngine::drainMidi(int32_t *out, int maxMessages) {
    int n = 0;
    MidiMsg m;
    while (n < maxMessages && midiOut_.pop(m)) {
        out[n * 4] = m.slot;
        out[n * 4 + 1] = m.status;
        out[n * 4 + 2] = m.data1;
        out[n * 4 + 3] = m.data2;
        ++n;
    }
    return n;
}

bool DawEngine::setTrackInstrument(int slot, int type) {
    if (!validSlot(slot)) return false;
    Instrument *inst = nullptr;
    if (type == kSampler) inst = new SamplerInstrument(this);
    else if (type == kSynth) inst = new SynthInstrument();
    else if (type == kMidi) inst = new MidiOutInstrument(slot, &midiOut_);
    else if (type == kSoundFont) inst = new SfInstrument(this);
    if (!push(make(Cmd::SetInstrument, slot, type, 0, 0, 0, inst))) {
        delete inst;
        return false;
    }
    std::lock_guard<std::mutex> lock(dataMutex_);
    instType_[slot] = type;
    for (auto &p : padData_[slot]) p.reset();
    for (int i = 0; i < kNumPads; ++i) {
        lockedFor_[slot][i] = NAN;  // the new instrument starts without stretched copies
        lockGen_[slot][i]++;
    }
    return true;
}

void DawEngine::setSynthParams(int slot, const float *values, int n) {
    if (!validSlot(slot)) return;
    Command c = make(Cmd::SynthParams, slot);
    for (int i = 0; i < SynthParams::kCount && i < n; ++i) c.f[i] = values[i];
    c.a = std::min(n, SynthParams::kCount);
    push(c);
}

bool DawEngine::samplerLoad(int slot, int pad, std::shared_ptr<const SampleData> data) {
    if (!validSlot(slot) || !validPad(pad)) return false;
    Sample *s = nullptr;
    if (data && data->frames >= 2) {
        s = new Sample();
        s->keep = data;
        s->data = data->data.data();
        s->frames = data->frames;
        s->sampleRate = data->sampleRate;
    } else {
        data.reset();
    }
    if (!push(make(Cmd::SamplerSetSample, slot, pad, 0, 0, 0, s))) {
        delete s;
        return false;
    }
    {
        std::lock_guard<std::mutex> lock(dataMutex_);
        padData_[slot][pad] = std::move(data);
    }
    updateTimeLock(slot, pad, true);  // new audio: rebuild the stretched copy
    collectGarbage();
    return true;
}

bool DawEngine::samplerCopyPad(int slot, int src, int dst) {
    if (!validSlot(slot) || !validPad(src) || !validPad(dst)) return false;
    if (!push(make(Cmd::SamplerCopyPad, slot, src, dst))) return false;
    {
        std::lock_guard<std::mutex> lock(dataMutex_);
        padData_[slot][dst] = padData_[slot][src];
    }
    updateTimeLock(slot, dst, true);
    return true;
}

void DawEngine::samplerSetPadParams(int slot, int pad, const PadParams &p) {
    Command c = make(Cmd::SamplerParams, slot, pad, 0, static_cast<double>(p.startFrame), static_cast<double>(p.endFrame));
    c.f[0] = p.gain;
    c.f[1] = p.pitchSemitones;
    c.f[2] = p.gate ? 1.0f : 0.0f;
    c.f[3] = p.mono ? 1.0f : 0.0f;
    c.f[4] = p.loop ? 1.0f : 0.0f;
    push(c);
    if (validSlot(slot) && validPad(pad)) {
        padPitch_[slot][pad] = p.pitchSemitones;
        updateTimeLock(slot, pad, false);
    }
}

void DawEngine::samplerSetTimeLock(int slot, int pad, bool on) {
    if (!validSlot(slot) || !validPad(pad)) return;
    timeLock_[slot][pad] = on;
    updateTimeLock(slot, pad, false);
}

// Makes (in the background) the pad's sample stretched for its tune, so TIME LOCK keeps the
// length; the audio thread swaps it in. Tune 0 or lock off: no copy.
void DawEngine::updateTimeLock(int slot, int pad, bool force) {
    const float semis = timeLock_[slot][pad] ? padPitch_[slot][pad] : 0.0f;
    const float cur = lockedFor_[slot][pad];
    if (!force && (semis == cur || (semis == 0.0f && std::isnan(cur)))) return;
    const int gen = ++lockGen_[slot][pad];
    if (semis == 0.0f) {
        lockedFor_[slot][pad] = NAN;
        Command c = make(Cmd::SamplerSetLocked, slot, pad);
        push(c);
        return;
    }
    lockedFor_[slot][pad] = semis;
    std::shared_ptr<const SampleData> data = samplerPadData(slot, pad);
    if (!data) return;
    std::thread([this, slot, pad, gen, semis, data]() {
        auto out = stretchWsola(*data, std::pow(2.0, semis / 12.0));
        if (lockGen_[slot][pad].load() != gen) return;  // tune/audio changed meanwhile
        auto *s = new Sample();
        s->keep = out;
        s->data = out->data.data();
        s->frames = out->frames;
        s->sampleRate = out->sampleRate;
        Command c = make(Cmd::SamplerSetLocked, slot, pad, 0, 0, 0, s);
        c.f[0] = semis;
        if (!push(c)) delete s;
        collectGarbage();
    }).detach();
}

void DawEngine::samplerPreview(int slot, int pad, int64_t start, int64_t end) {
    push(make(Cmd::SamplerPreview, slot, pad, 0, static_cast<double>(start), static_cast<double>(end)));
}

std::shared_ptr<const SampleData> DawEngine::samplerPadData(int slot, int pad) {
    if (!validSlot(slot) || !validPad(pad)) return nullptr;
    std::lock_guard<std::mutex> lock(dataMutex_);
    return padData_[slot][pad];
}

void DawEngine::noteOn(int slot, int pitch, float velocity, float pan, float cents) {
    if (!validSlot(slot) || pitch < 0 || pitch > 127) return;
    Command c = make(Cmd::NoteOn, slot, pitch);
    c.f[0] = std::clamp(velocity, 0.0f, 1.0f);
    c.f[1] = std::clamp(pan, -1.0f, 1.0f);
    c.f[2] = cents;
    push(c);
}

void DawEngine::noteOff(int slot, int pitch) {
    if (!validSlot(slot) || pitch < 0 || pitch > 127) return;
    push(make(Cmd::NoteOff, slot, pitch));
}

void DawEngine::allNotesOff() { push(make(Cmd::AllNotesOff)); }
void DawEngine::play() { push(make(Cmd::Play)); }
void DawEngine::stop() { push(make(Cmd::Stop)); }
void DawEngine::setPosition(double tick) { push(make(Cmd::SetPosition, 0, 0, 0, std::max(0.0, tick))); }
void DawEngine::setMetronome(bool on) { metronome_ = on; }
void DawEngine::click(bool accent) { pendingClick_ = accent ? 2 : 1; }
void DawEngine::setVoice(int index, std::shared_ptr<const SampleData> data) {
    if (index >= 0 && index < 4) voices_[index] = std::move(data);  // before any voice() call
}
void DawEngine::voice(int index) {
    if (index >= 0 && index < 4 && voices_[index]) pendingVoice_ = index + 1;
}

TransportState DawEngine::transport() const {
    return {playing_.load(), recording_.load(), tick_.load()};
}

int DawEngine::addAsset(std::shared_ptr<const SampleData> data) {
    if (!data || data->frames < 1) return -1;
    std::lock_guard<std::mutex> lock(dataMutex_);
    const int id = nextAssetId_++;
    assets_[id] = std::move(data);
    return id;
}

std::shared_ptr<const SampleData> DawEngine::asset(int id) {
    std::lock_guard<std::mutex> lock(dataMutex_);
    auto it = assets_.find(id);
    return it == assets_.end() ? nullptr : it->second;
}

// ---- recording ----

oboe::DataCallbackResult DawEngine::InputCallback::onAudioReady(oboe::AudioStream *, void *data, int32_t n) {
    if (e_->capturing_.load(std::memory_order_acquire)) {
        // The ring holds interleaved stereo; a mono mic is copied to both sides.
        const auto *in = static_cast<const float *>(data);
        const int ch = e_->inputChannels_;
        float st[512];
        for (int32_t i = 0; i < n;) {
            const int chunk = std::min<int32_t>(256, n - i);
            for (int k = 0; k < chunk; ++k) {
                const float *f = in + (i + k) * ch;
                st[k * 2] = f[0];
                st[k * 2 + 1] = ch > 1 ? f[1] : f[0];
            }
            e_->ring_.write(st, static_cast<size_t>(chunk) * 2);
            i += chunk;
        }
    }
    return oboe::DataCallbackResult::Continue;
}

bool DawEngine::openInputLocked() {
    oboe::AudioStreamBuilder b;
    b.setDirection(oboe::Direction::Input)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)
        ->setFormat(oboe::AudioFormat::Float)
        ->setChannelCount(oboe::ChannelCount::Mono)
        ->setSampleRate(sampleRate_.load())
        ->setSampleRateConversionQuality(oboe::SampleRateConversionQuality::Medium)
        ->setInputPreset(oboe::InputPreset::Unprocessed)
        ->setDataCallback(&inputCallback_)
        ->setErrorCallback(this);
    oboe::Result r = b.openStream(in_);
    if (r != oboe::Result::OK || !in_) {
        LOGE("open input failed: %s", oboe::convertToText(r));
        in_.reset();
        return false;
    }
    inputChannels_ = in_->getChannelCount();
    if (in_->requestStart() != oboe::Result::OK) {
        in_->close();
        in_.reset();
        return false;
    }
    return true;
}

void DawEngine::closeInputLocked() {
    if (in_) {
        in_->stop();
        in_->close();
        in_.reset();
    }
    if (draining_) {
        draining_ = false;
        if (drainThread_.joinable()) drainThread_.join();
    }
}

bool DawEngine::startRecording(int source) {
    const bool recordAudio = source == kSourceMic || source == kSourceExternal;
    {
        std::lock_guard<std::mutex> lock(streamMutex_);
        if (!out_) return false;
        recordingAudio_ = false;
        if (recordAudio) {
            latencyCompFrames_ = 0;
            if (source == kSourceMic) {
                if (!in_ && !openInputLocked()) return false;
                // What the player heard was late by the output latency, and what the mic captured
                // is late by the input latency: shift the take earlier by both.
                double ms = 0;
                if (auto l = out_->calculateLatencyMillis()) ms += l.value();
                else ms += 1000.0 * out_->getBufferSizeInFrames() / out_->getSampleRate();
                if (auto l = in_->calculateLatencyMillis()) ms += l.value();
                else ms += 1000.0 * in_->getFramesPerBurst() * 2 / in_->getSampleRate();
                latencyCompFrames_ = static_cast<int64_t>(ms * 0.001 * sampleRate_.load());
            }
            // kSourceExternal: frames arrive through writeCapture() (Android playback capture).
            recorded_.clear();
            recorded_.reserve(static_cast<size_t>(sampleRate_.load()) * 2 * 60);
            ring_.reset();
            draining_ = true;
            drainThread_ = std::thread([this] {
                while (draining_.load()) {
                    ring_.read(recorded_);
                    std::this_thread::sleep_for(std::chrono::milliseconds(10));
                }
                ring_.read(recorded_);
            });
            recordingAudio_ = true;
        }
    }
    RecordedNote dummy;
    while (recordedNotes_.pop(dummy)) {}
    return push(make(Cmd::StartRecord, 0, recordAudio ? 1 : 0));
}

RecordResult DawEngine::stopRecording(bool keepPlaying) {
    push(make(Cmd::StopRecord, 0, keepPlaying ? 1 : 0));
    // Wait (briefly) for the audio thread to take the command.
    for (int i = 0; i < 100 && recording_.load(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(2));
    capturing_ = false;

    RecordResult res;
    res.startTick = recordStartTick_.load();
    std::lock_guard<std::mutex> lock(streamMutex_);
    if (!recordingAudio_) return res;
    recordingAudio_ = false;
    closeInputLocked();  // joins the drain thread after a final drain

    const int64_t total = static_cast<int64_t>(recorded_.size()) / 2;
    const int64_t skip = std::min<int64_t>(latencyCompFrames_, total);
    const int64_t frames = total - skip;
    if (frames < 2) return res;
    auto d = std::make_shared<SampleData>();
    d->frames = frames;
    d->sampleRate = sampleRate_.load();
    d->data.resize(static_cast<size_t>(frames) * 2);
    std::copy(recorded_.begin() + skip * 2, recorded_.begin() + (skip + frames) * 2, d->data.begin());
    recorded_.clear();
    recorded_.shrink_to_fit();
    res.frames = frames;
    res.sampleRate = d->sampleRate;
    res.assetId = addAsset(std::move(d));
    return res;
}

void DawEngine::writeCapture(const float *stereo, int frames) {
    if (capturing_.load(std::memory_order_acquire)) ring_.write(stereo, static_cast<size_t>(frames) * 2);
}

std::vector<RecordedNote> DawEngine::takeRecordedNotes() {
    std::vector<RecordedNote> out;
    RecordedNote n;
    while (recordedNotes_.pop(n)) out.push_back(n);
    return out;
}

// =============================================================================================
// Audio thread
// =============================================================================================

void DawEngine::sequencedNotes(int slot, uint64_t &lo, uint64_t &hi) const {
    lo = hi = 0;
    if (slot < 0 || slot >= kMaxTracks) return;
    lo = seqLo_[slot].load(std::memory_order_relaxed);
    hi = seqHi_[slot].load(std::memory_order_relaxed);
}

void DawEngine::releaseSequencedNotes(int slot) {
    if (!seqNotes_[slot].any()) return;
    if (Instrument *inst = inst_[slot]) {
        for (int p = 0; p < 128; ++p) {
            if (seqNotes_[slot][p]) inst->noteOff(p);
        }
    }
    seqNotes_[slot].reset();
}

void DawEngine::handle(const Command &c) {
    switch (c.type) {
        case Cmd::SetSong: {
            // Notes held by the old arrangement may have no note-off in the new one.
            if (playing_.load(std::memory_order_relaxed)) {
                for (int s = 0; s < kMaxTracks; ++s) releaseSequencedNotes(s);
            }
            Song *old = song_;
            song_ = static_cast<Song *>(c.ptr);
            dispose(old);
            break;
        }
        case Cmd::SetInstrument: {
            releaseSequencedNotes(c.slot);
            Instrument *old = inst_[c.slot];
            inst_[c.slot] = static_cast<Instrument *>(c.ptr);
            if (inst_[c.slot]) inst_[c.slot]->setSampleRate(sampleRateAudio_);
            filters_[c.slot].reset();
            delays_[c.slot].clear();
            reverbs_[c.slot].clear();
            dispose(old);
            break;
        }
        case Cmd::UpdateSampleRate:
            sampleRateAudio_ = sampleRate_.load();
            for (auto *i : inst_) {
                if (i) i->setSampleRate(sampleRateAudio_);
            }
            break;
        case Cmd::SynthParams:
            if (inst_[c.slot] && inst_[c.slot]->type() == kSynth) {
                SynthParams p;
                p.fromArray(c.f, c.a);
                static_cast<SynthInstrument *>(inst_[c.slot])->setParams(p);
            }
            break;
        case Cmd::NoteOn:
        case Cmd::NoteOff: {
            const bool on = c.type == Cmd::NoteOn;
            if (Instrument *inst = inst_[c.slot]) {
                if (on) inst->noteOn(c.a, c.f[0], c.f[1], c.f[2]);
                else inst->noteOff(c.a);
            }
            if (c.a >= 0 && c.a < 128) liveNotes_[c.slot].set(c.a, on);
            if (recording_.load(std::memory_order_relaxed)) {
                recordedNotes_.push(RecordedNote{c.slot, c.a, on ? c.f[0] : 0.0f, tick_.load(std::memory_order_relaxed), on});
            }
            break;
        }
        case Cmd::AllNotesOff:
            for (int s = 0; s < kMaxTracks; ++s) {
                seqNotes_[s].reset();
                liveNotes_[s].reset();
                if (inst_[s]) inst_[s]->allNotesOff();
            }
            break;
        case Cmd::Play:
            playing_ = true;
            break;
        case Cmd::Stop:
            playing_ = false;
            recording_ = false;
            capturing_ = false;
            for (int s = 0; s < kMaxTracks; ++s) {
                seqNotes_[s].reset();
                if (inst_[s]) inst_[s]->allNotesOff();
            }
            break;
        case Cmd::SetPosition:
            for (int s = 0; s < kMaxTracks; ++s) releaseSequencedNotes(s);
            tick_ = c.d0;
            break;
        case Cmd::StartRecord:
            recordStartTick_ = tick_.load();
            recording_ = true;
            playing_ = true;
            if (c.a) capturing_.store(true, std::memory_order_release);
            break;
        case Cmd::StopRecord:
            capturing_ = false;
            recording_ = false;
            if (c.a) break;  // keep playing (only the recording ends)
            playing_ = false;
            for (int s = 0; s < kMaxTracks; ++s) {
                seqNotes_[s].reset();
                if (inst_[s]) inst_[s]->allNotesOff();
            }
            break;
        case Cmd::SamplerSetSample: {
            auto *s = static_cast<Sample *>(c.ptr);
            if (inst_[c.slot] && inst_[c.slot]->type() == kSampler) {
                static_cast<SamplerInstrument *>(inst_[c.slot])->setSample(c.a, s);
            } else {
                dispose(s);
            }
            break;
        }
        case Cmd::SfSetBank: {
            auto *b = static_cast<SfBank *>(c.ptr);
            if (inst_[c.slot] && inst_[c.slot]->type() == kSoundFont) static_cast<SfInstrument *>(inst_[c.slot])->setBank(b);
            else dispose(b);
            break;
        }
        case Cmd::SfPreset:
            if (inst_[c.slot] && inst_[c.slot]->type() == kSoundFont) static_cast<SfInstrument *>(inst_[c.slot])->setPreset(c.a);
            break;
        case Cmd::SamplerSetLocked: {
            auto *s = static_cast<Sample *>(c.ptr);
            if (inst_[c.slot] && inst_[c.slot]->type() == kSampler) {
                static_cast<SamplerInstrument *>(inst_[c.slot])->setLocked(c.a, s, c.f[0]);
            } else if (s) {
                dispose(s);
            }
            break;
        }
        case Cmd::SamplerCopyPad:
            if (inst_[c.slot] && inst_[c.slot]->type() == kSampler)
                static_cast<SamplerInstrument *>(inst_[c.slot])->copyPad(c.a, c.b);
            break;
        case Cmd::SamplerParams:
            if (inst_[c.slot] && inst_[c.slot]->type() == kSampler) {
                PadParams p;
                p.gain = c.f[0];
                p.pitchSemitones = c.f[1];
                p.gate = c.f[2] != 0;
                p.mono = c.f[3] != 0;
                p.loop = c.f[4] != 0;
                p.startFrame = static_cast<int64_t>(c.d0);
                p.endFrame = static_cast<int64_t>(c.d1);
                static_cast<SamplerInstrument *>(inst_[c.slot])->setPadParams(c.a, p);
            }
            break;
        case Cmd::SamplerPreview:
            if (inst_[c.slot] && inst_[c.slot]->type() == kSampler)
                static_cast<SamplerInstrument *>(inst_[c.slot])->preview(c.a, static_cast<int64_t>(c.d0), static_cast<int64_t>(c.d1));
            break;
    }
}

oboe::DataCallbackResult DawEngine::onAudioReady(oboe::AudioStream *, void *audioData, int32_t numFrames) {
    if (tuner_) tuner_->tune();
    Command c;
    for (int i = 0; i < 1024 && commands_.pop(c); ++i) handle(c);

    auto *out = static_cast<float *>(audioData);
    for (int32_t done = 0; done < numFrames;) {
        const int n = std::min<int32_t>(kMaxBlock, numFrames - done);
        processChunk(out + done * 2, n);
        done += n;
    }
    return oboe::DataCallbackResult::Continue;
}

void DawEngine::renderAudioClips(const TrackData &t, float *l, float *r, int frameStart, int frames, double tick,
                                 double ticksPerFrame) {
    const double tickEnd = tick + frames * ticksPerFrame;
    for (const AudioClip &clip : t.clips) {
        if (clip.startTick >= tickEnd) break;
        if (clip.endTick <= tick) continue;
        const SampleData &d = *clip.data;
        const double ratio = static_cast<double>(d.sampleRate) / sampleRateAudio_;
        const double framesPerTick = 1.0 / ticksPerFrame;
        for (int f = 0; f < frames; ++f) {
            const double tk = tick + f * ticksPerFrame;
            if (tk < clip.startTick || tk >= clip.endTick) continue;
            const double pos = clip.offsetFrames + (tk - clip.startTick) * framesPerTick * ratio;
            const auto idx = static_cast<int64_t>(pos);
            if (idx < 0 || idx >= d.frames - 1) continue;
            const float frac = static_cast<float>(pos - static_cast<double>(idx));
            const float *a = d.data.data() + idx * 2;
            l[frameStart + f] += a[0] + (a[2] - a[0]) * frac;
            r[frameStart + f] += a[1] + (a[3] - a[1]) * frac;
        }
    }
}

void DawEngine::processChunk(float *out, int n) {
    std::fill(mixL_, mixL_ + n, 0.0f);
    std::fill(mixR_, mixR_ + n, 0.0f);
    for (int &c : evCount_) c = 0;
    clickStart_ = -1;
    if (const int pc = pendingClick_.exchange(0)) {
        clickStart_ = 0;
        clickFreq_ = pc == 2 ? 1600.0f : 1000.0f;
    }
    if (const int pv = pendingVoice_.exchange(0)) voicePlay_ = voices_[pv - 1].get(), voicePos_ = 0;

    Song *song = song_;
    const int sr = sampleRateAudio_;
    const double bpm = song ? song->bpm : 120.0;
    const double tpf = bpm * kPPQ / (60.0 * sr);
    const bool playing = playing_.load(std::memory_order_relaxed);

    // ---- sequencing: split the chunk at the loop point, collect sample-accurate events ----
    Segment segs[4];
    int numSegs = 0;
    if (playing) {
        double t = tick_.load(std::memory_order_relaxed);
        const bool loop = song && song->loopOn;
        int cursor = 0;
        while (cursor < n && numSegs < 4) {
            int frames = n - cursor;
            double tEnd = t + frames * tpf;
            bool wrap = false;
            if (loop && t < song->loopEnd && tEnd >= song->loopEnd) {
                frames = std::clamp(static_cast<int>(std::ceil((song->loopEnd - t) / tpf)), 1, n - cursor);
                tEnd = song->loopEnd;
                wrap = true;
            }
            segs[numSegs++] = {cursor, frames, t};

            if (song) {
                for (const TrackData &tr : song->tracks) {
                    const auto &evs = tr.events;
                    auto it = std::lower_bound(evs.begin(), evs.end(), t,
                                               [](const NoteEvent &e, double v) { return e.tick < v; });
                    for (; it != evs.end() && it->tick < tEnd; ++it) {
                        int &cnt = evCount_[tr.slot];
                        if (cnt >= kMaxEv) break;
                        const int off = cursor + std::clamp(static_cast<int>((it->tick - t) / tpf), 0, frames - 1);
                        evs_[tr.slot][cnt++] = {off, it->pitch, it->velocity, it->on ? 1 : 0, it->pan, it->cents, it->mod};
                    }
                    if (wrap && evCount_[tr.slot] < kMaxEv) {
                        evs_[tr.slot][evCount_[tr.slot]++] = {cursor + frames - 1, -1, 0, 2, 0, 0, {}};
                    }
                }
            }
            // Metronome: schedule a click if a beat falls inside this segment (at most one
            // per chunk at any sane tempo), sample-accurately.
            if (metronome_.load(std::memory_order_relaxed)) {
                const double beat = std::ceil(t / kPPQ) * kPPQ;
                if (beat < tEnd) {
                    clickStart_ = cursor + std::clamp(static_cast<int>((beat - t) / tpf), 0, frames - 1);
                    clickFreq_ = (static_cast<long long>(beat / kPPQ) % 4 == 0) ? 1600.0f : 1000.0f;
                }
            }
            cursor += frames;
            t = wrap ? song->loopStart : tEnd;
        }
        tick_.store(t, std::memory_order_relaxed);
    }

    // ---- render tracks ----
    int voices = 0;
    if (song) {
        for (const TrackData &tr : song->tracks) {
            const int slot = tr.slot;
            std::fill(trackL_, trackL_ + n, 0.0f);
            std::fill(trackR_, trackR_ + n, 0.0f);

            if (tr.type == kAudio) {
                for (int s = 0; s < numSegs; ++s) {
                    renderAudioClips(tr, trackL_, trackR_, segs[s].frameStart, segs[s].frames, segs[s].tick, tpf);
                }
            } else if (Instrument *inst = inst_[slot]) {
                if (inst->type() == kMidi) static_cast<MidiOutInstrument *>(inst)->muted = tr.mute || (song->anySolo && !tr.solo);
                int pos = 0;
                for (int e = 0; e < evCount_[slot]; ++e) {
                    const Ev &ev = evs_[slot][e];
                    if (ev.offset > pos) {
                        inst->render(trackL_ + pos, trackR_ + pos, ev.offset - pos);
                        pos = ev.offset;
                    }
                    if (ev.kind == 1) {
                        inst->noteOn(ev.pitch, ev.vel, ev.pan, ev.cents, ev.mod);
                        seqNotes_[slot].set(ev.pitch);
                    } else if (ev.kind == 0) {
                        if (seqNotes_[slot][ev.pitch]) inst->noteOff(ev.pitch);
                        seqNotes_[slot].reset(ev.pitch);
                    } else {
                        releaseSequencedNotes(slot);
                    }
                }
                if (pos < n) inst->render(trackL_ + pos, trackR_ + pos, n - pos);
                voices += inst->activeVoices();
            }

            const FxParams &fx = tr.fx;
            if (fx.filterOn) filters_[slot].process(trackL_, trackR_, n, fx.filterType, fx.cutoff, fx.resonance, sr);
            if (fx.delayOn) {
                const float frames = fx.delayBeats * 60.0f / static_cast<float>(bpm) * sr;
                delays_[slot].process(trackL_, trackR_, n, frames, fx.delayFeedback, fx.delayMix);
            }
            if (fx.reverbOn) reverbs_[slot].process(trackL_, trackR_, n, fx.reverbSize, fx.reverbMix);

            const bool audible = !tr.mute && (!song->anySolo || tr.solo);
            if (!audible) continue;
            const float angle = (std::clamp(tr.pan, -1.0f, 1.0f) + 1.0f) * 0.78539816f;
            const float gl = std::cos(angle) * 1.41421356f * tr.volume;
            const float gr = std::sin(angle) * 1.41421356f * tr.volume;
            for (int i = 0; i < n; ++i) {
                mixL_[i] += trackL_[i] * gl;
                mixR_[i] += trackR_[i] * gr;
            }
        }
    }
    activeVoices_.store(voices, std::memory_order_relaxed);
    // The sequencer's sounding notes, for the pad and key lights (read by the UI thread).
    {
        static const std::bitset<128> low(~0ULL);
        for (int s = 0; s < kMaxTracks; ++s) {
            const std::bitset<128> all = seqNotes_[s] | liveNotes_[s];  // playback + played now
            seqLo_[s].store((all & low).to_ullong(), std::memory_order_relaxed);
            seqHi_[s].store((all >> 64).to_ullong(), std::memory_order_relaxed);
        }
    }

    // ---- metronome click ----
    for (int i = 0; i < n; ++i) {
        if (i == clickStart_) {
            clickRemaining_ = static_cast<int>(0.03f * sr);
            clickPhase_ = 0;
        }
        if (clickRemaining_ <= 0) continue;
        --clickRemaining_;
        const float env = static_cast<float>(clickRemaining_) / (0.03f * sr);
        const float s = std::sin(static_cast<float>(clickPhase_)) * env * 0.35f;
        clickPhase_ += 2.0 * 3.14159265 * clickFreq_ / sr;
        mixL_[i] += s;
        mixR_[i] += s;
    }

    // ---- spoken count-in ----
    if (const SampleData *v = voicePlay_) {
        const double step = static_cast<double>(v->sampleRate) / sr;
        for (int i = 0; i < n; ++i) {
            const int64_t k = static_cast<int64_t>(voicePos_);
            if (k + 1 >= v->frames) { voicePlay_ = nullptr; break; }
            const float f = static_cast<float>(voicePos_ - k);
            const float *a = &v->data[k * 2];
            mixL_[i] += (a[0] + (a[2] - a[0]) * f) * 0.8f;
            mixR_[i] += (a[1] + (a[3] - a[1]) * f) * 0.8f;
            voicePos_ += step;
        }
    }

    const float master = song ? song->masterVolume : 0.9f;
    for (int i = 0; i < n; ++i) {
        out[i * 2] = std::clamp(mixL_[i] * master, -1.0f, 1.0f);
        out[i * 2 + 1] = std::clamp(mixR_[i] * master, -1.0f, 1.0f);
    }
}

}  // namespace daw
