#include "SynthInstrument.h"

#include <algorithm>
#include <cmath>

namespace daw {

namespace {
constexpr double kTwoPi = 6.283185307179586;
constexpr int kControlRate = 16;  // filter coefficients update every 16 frames

inline float polyBlep(double t, double dt) {
    if (t < dt) {
        t /= dt;
        return static_cast<float>(t + t - t * t - 1.0);
    }
    if (t > 1.0 - dt) {
        t = (t - 1.0) / dt;
        return static_cast<float>(t * t + t + t + 1.0);
    }
    return 0.0f;
}

// Band-limited oscillator sample at normalised phase t in [0,1).
inline float osc(int wave, double t, double dt) {
    switch (wave) {
        case 0:  // saw
            return static_cast<float>(2.0 * t - 1.0) - polyBlep(t, dt);
        case 1: {  // square
            float v = t < 0.5 ? 1.0f : -1.0f;
            v += polyBlep(t, dt);
            double t2 = t + 0.5;
            if (t2 >= 1.0) t2 -= 1.0;
            v -= polyBlep(t2, dt);
            return v;
        }
        case 2:  // triangle (naive is fine: harmonics fall off fast)
            return static_cast<float>(t < 0.5 ? 4.0 * t - 1.0 : 3.0 - 4.0 * t);
        default:
            return static_cast<float>(std::sin(kTwoPi * t));
    }
}

inline double noteHz(double pitch) { return 440.0 * std::pow(2.0, (pitch - 69.0) / 12.0); }
}  // namespace

void SynthParams::fromArray(const float *v, int n) {
    float *dst[kCount] = {&osc1Wave, &osc2Wave, &osc2Semitones, &osc2Detune, &oscMix,  &cutoff,
                          &resonance, &envAmount, &fAttack,     &fDecay,     &fSustain, &fRelease,
                          &aAttack,   &aDecay,    &aSustain,    &aRelease,   &gain,     &glide};
    for (int i = 0; i < kCount && i < n; ++i) *dst[i] = v[i];
}

float SynthInstrument::Env::process(float a, float d, float s, float r, float dt) {
    switch (stage) {
        case Attack:
            level += dt / std::max(0.001f, a);
            if (level >= 1.0f) { level = 1.0f; stage = Decay; }
            break;
        case Decay: {
            const float k = 1.0f - std::exp(-dt / std::max(0.001f, d * 0.3f));
            level += (s - level) * k;
            if (std::fabs(level - s) < 1e-4f) { level = s; stage = Sustain; }
            break;
        }
        case Sustain:
            level = s;
            break;
        case Release: {
            const float k = 1.0f - std::exp(-dt / std::max(0.001f, r * 0.3f));
            level -= level * k;
            if (level < 1e-4f) { level = 0; stage = Off; }
            break;
        }
        case Off:
            level = 0;
            break;
    }
    return level;
}

void SynthInstrument::noteOn(int pitch, float velocity, float pan, float cents, NoteMod mod) {
    // Retrigger the same pitch if it's sounding, else a free voice, else steal the oldest.
    Voice *slot = nullptr;
    for (auto &v : voices_) {
        if (v.active && v.pitch == pitch) { slot = &v; break; }
    }
    if (!slot) {
        for (auto &v : voices_) {
            if (!v.active) { slot = &v; break; }
        }
    }
    if (!slot) {
        slot = &voices_[0];
        for (auto &v : voices_) {
            if (v.startedAt < slot->startedAt) slot = &v;
        }
    }
    const bool fresh = !slot->active;
    slot->active = true;
    slot->pitch = pitch;
    slot->held = true;
    slot->velocity = velocity;
    slot->cents = cents;
    slot->relMul = std::exp2((std::clamp(mod.rel, 0.0f, 1.0f) - 0.5f) * 4.0f);
    slot->cutMul = std::exp2((std::clamp(mod.modx, 0.0f, 1.0f) - 0.5f) * 8.0f);
    slot->resAdd = std::clamp(mod.mody, 0.0f, 1.0f);
    const float angle = (std::clamp(pan, -1.0f, 1.0f) + 1.0f) * 0.78539816f;
    slot->gainL = std::cos(angle) * 1.41421356f;
    slot->gainR = std::sin(angle) * 1.41421356f;
    if (fresh) {
        slot->phase1 = 0;
        slot->phase2 = 0.25;
        slot->ic1L = slot->ic2L = 0;
        slot->amp.level = 0;
        slot->filter.level = 0;
    }
    slot->amp.stage = Env::Attack;
    slot->filter.stage = Env::Attack;
    slot->startedAt = ++counter_;
}

void SynthInstrument::noteOff(int pitch) {
    for (auto &v : voices_) {
        if (v.active && v.pitch == pitch && v.held) {
            v.held = false;
            v.amp.stage = Env::Release;
            v.filter.stage = Env::Release;
        }
    }
}

void SynthInstrument::allNotesOff() {
    for (auto &v : voices_) {
        if (v.active) {
            v.held = false;
            v.amp.stage = Env::Release;
            v.filter.stage = Env::Release;
        }
    }
}

void SynthInstrument::render(float *left, float *right, int n) {
    const SynthParams &p = params_;
    const float dt = 1.0f / sampleRate_;
    const int w1 = static_cast<int>(p.osc1Wave), w2 = static_cast<int>(p.osc2Wave);
    const float mix = std::clamp(p.oscMix, 0.0f, 1.0f);
    int active = 0;

    for (auto &v : voices_) {
        if (!v.active) continue;
        const double fine = v.cents / 100.0;
        const double f1 = noteHz(v.pitch + fine);
        const double f2 = noteHz(v.pitch + fine + p.osc2Semitones + p.osc2Detune / 100.0);
        const double dt1 = f1 / sampleRate_, dt2 = f2 / sampleRate_;
        float g = 0, a1 = 0, a2 = 0, a3 = 0;
        const float k = 2.0f - 1.96f * std::clamp(p.resonance + v.resAdd, 0.0f, 1.0f);  // SVF damping

        for (int i = 0; i < n; ++i) {
            const float fenv = v.filter.process(p.fAttack, p.fDecay, p.fSustain, p.fRelease * v.relMul, dt);
            const float aenv = v.amp.process(p.aAttack, p.aDecay, p.aSustain, p.aRelease * v.relMul, dt);
            if (i % kControlRate == 0) {
                float fc = p.cutoff * v.cutMul * std::exp2(p.envAmount * fenv);
                fc = std::clamp(fc, 20.0f, 0.45f * sampleRate_);
                g = std::tan(3.14159265f * fc / sampleRate_);
                a1 = 1.0f / (1.0f + g * (g + k));
                a2 = g * a1;
                a3 = g * a2;
            }
            const float s = osc(w1, v.phase1, dt1) * (1.0f - mix) + osc(w2, v.phase2, dt2) * mix;
            v.phase1 += dt1;
            if (v.phase1 >= 1.0) v.phase1 -= 1.0;
            v.phase2 += dt2;
            if (v.phase2 >= 1.0) v.phase2 -= 1.0;

            // Cytomic (Simper) state-variable filter, low-pass output.
            const float v3 = s - v.ic2L;
            const float v1 = a1 * v.ic1L + a2 * v3;
            const float v2 = v.ic2L + a2 * v.ic1L + a3 * v3;
            v.ic1L = 2.0f * v1 - v.ic1L;
            v.ic2L = 2.0f * v2 - v.ic2L;

            const float out = v2 * aenv * v.velocity * p.gain * 0.5f;
            left[i] += out * v.gainL;
            right[i] += out * v.gainR;
            if (v.amp.stage == Env::Off) {
                v.active = false;
                break;
            }
        }
        if (v.active) ++active;
    }
    active_ = active;
}

}  // namespace daw
