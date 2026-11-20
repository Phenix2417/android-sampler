#include "SamplerInstrument.h"

#include <algorithm>
#include <cmath>

namespace daw {

namespace {
constexpr float kReleaseMs = 4.0f;
}

SamplerInstrument::~SamplerInstrument() {
    // Detached from the audio thread by now, so refs can be dropped here.
    for (auto &v : voices_) {
        if (v.active) unref(v.sample);
    }
    for (auto &p : pads_) unref(p.sample);
}

void SamplerInstrument::unref(Sample *s) {
    if (s && --s->refs == 0) sink_->dispose(s);
}

void SamplerInstrument::finish(Voice &v) {
    unref(v.sample);
    v = Voice{};
}

void SamplerInstrument::release(Voice &v) {
    if (!v.active || v.releasing) return;
    v.releasing = true;
    v.envelopeStep = v.envelope / std::max(1.0f, kReleaseMs * 0.001f * sampleRate_);
}

void SamplerInstrument::setSample(int pad, Sample *sample) {
    if (pad < 0 || pad >= kNumPads) {
        if (sample && sample->refs == 0) sink_->dispose(sample);
        return;
    }
    if (sample) sample->refs++;
    unref(pads_[pad].sample);
    pads_[pad].sample = sample;
}

void SamplerInstrument::copyPad(int src, int dst) {
    if (src < 0 || src >= kNumPads || dst < 0 || dst >= kNumPads || src == dst) return;
    Sample *s = pads_[src].sample;
    if (s) s->refs++;
    unref(pads_[dst].sample);
    pads_[dst].sample = s;
}

void SamplerInstrument::setPadParams(int pad, const PadParams &p) {
    if (pad >= 0 && pad < kNumPads) pads_[pad].params = p;
}

void SamplerInstrument::noteOn(int pitch, float velocity, float pan, float cents) {
    start(pitch - kPadBaseNote, velocity, -1, -1, pan, cents);
}

void SamplerInstrument::preview(int pad, int64_t s, int64_t e) {
    start(pad, 1.0f, std::max<int64_t>(0, s), e);
}

void SamplerInstrument::noteOff(int pitch) {
    const int pad = pitch - kPadBaseNote;
    if (pad < 0 || pad >= kNumPads || !pads_[pad].params.gate) return;
    for (auto &v : voices_) {
        if (v.active && v.pad == pad) release(v);
    }
}

void SamplerInstrument::allNotesOff() {
    for (auto &v : voices_) release(v);
}

void SamplerInstrument::start(int pad, float velocity, int64_t startOverride, int64_t endOverride, float pan, float cents) {
    if (pad < 0 || pad >= kNumPads) return;
    Pad &p = pads_[pad];
    if (!p.sample || p.sample->frames < 2) return;

    const int64_t frames = p.sample->frames;
    int64_t s = startOverride >= 0 ? startOverride : p.params.startFrame;
    int64_t e = startOverride >= 0 ? endOverride : p.params.endFrame;
    if (e < 0 || e > frames) e = frames;
    s = std::clamp<int64_t>(s, 0, frames - 1);
    if (e - s < 2) return;

    if (p.params.mono) {
        for (auto &v : voices_) {
            if (v.active && v.pad == pad) release(v);
        }
    }
    Voice *slot = nullptr;
    for (auto &v : voices_) {
        if (!v.active) { slot = &v; break; }
    }
    if (!slot) {
        slot = &voices_[0];
        for (auto &v : voices_) {
            if (v.startedAt < slot->startedAt) slot = &v;
        }
        finish(*slot);
    }
    p.sample->refs++;
    slot->active = true;
    slot->releasing = false;
    slot->pad = pad;
    slot->sample = p.sample;
    slot->position = static_cast<double>(s);
    slot->endFrame = e;
    slot->rate = (static_cast<double>(p.sample->sampleRate) / sampleRate_) * std::pow(2.0, (p.params.pitchSemitones + cents / 100.0) / 12.0);
    // Equal-power pan, unity at centre.
    const float angle = (std::clamp(pan, -1.0f, 1.0f) + 1.0f) * 0.78539816f;
    slot->gainL = p.params.gain * velocity * std::cos(angle) * 1.41421356f;
    slot->gainR = p.params.gain * velocity * std::sin(angle) * 1.41421356f;
    slot->envelope = 1.0f;
    slot->envelopeStep = 0.0f;
    slot->startedAt = ++counter_;
}

void SamplerInstrument::render(float *left, float *right, int n) {
    int active = 0;
    for (auto &v : voices_) {
        if (!v.active) continue;
        const float *d = v.sample->data;
        const int64_t end = v.endFrame;
        for (int f = 0; f < n; ++f) {
            const auto idx = static_cast<int64_t>(v.position);
            if (idx >= end - 1) { finish(v); break; }
            const float frac = static_cast<float>(v.position - static_cast<double>(idx));
            const float *a = d + idx * 2;
            left[f] += (a[0] + (a[2] - a[0]) * frac) * v.gainL * v.envelope;
            right[f] += (a[1] + (a[3] - a[1]) * frac) * v.gainR * v.envelope;
            v.position += v.rate;
            if (v.releasing) {
                v.envelope -= v.envelopeStep;
                if (v.envelope <= 0.0f) { finish(v); break; }
            }
        }
        if (v.active) ++active;
    }
    active_ = active;
}

void computePeaks(const SampleData &d, int64_t start, int64_t end, int buckets, float *out) {
    start = std::clamp<int64_t>(start, 0, d.frames);
    end = std::clamp<int64_t>(end < 0 ? d.frames : end, start, d.frames);
    const double per = buckets > 0 ? static_cast<double>(end - start) / buckets : 0.0;
    for (int b = 0; b < buckets; ++b) {
        int64_t from = start + static_cast<int64_t>(b * per);
        int64_t to = std::min(end, std::max(from + 1, start + static_cast<int64_t>((b + 1) * per)));
        float lo = 0.0f, hi = 0.0f;
        const int64_t step = std::max<int64_t>(1, (to - from) / 2048);
        for (int64_t f = from; f < to; f += step) {
            const float m = 0.5f * (d.data[f * 2] + d.data[f * 2 + 1]);
            lo = std::min(lo, m);
            hi = std::max(hi, m);
        }
        out[b * 2] = lo;
        out[b * 2 + 1] = hi;
    }
}

}  // namespace daw
