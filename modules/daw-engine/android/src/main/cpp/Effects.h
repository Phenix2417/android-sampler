#pragma once

#include <algorithm>
#include <cmath>
#include <vector>

namespace daw {

struct FxParams {
    bool filterOn = false;
    int filterType = 0;  // 0 low-pass, 1 high-pass, 2 band-pass
    float cutoff = 2000;
    float resonance = 0.2f;
    bool delayOn = false;
    float delayBeats = 0.75f;
    float delayFeedback = 0.35f;
    float delayMix = 0.3f;
    bool reverbOn = false;
    float reverbSize = 0.7f;
    float reverbMix = 0.25f;
};

// Stereo state-variable filter (Cytomic / Simper).
class StereoSvf {
public:
    void process(float *l, float *r, int n, int type, float cutoff, float res, int sr) {
        const float fc = std::clamp(cutoff, 20.0f, 0.45f * sr);
        const float g = std::tan(3.14159265f * fc / sr);
        const float k = 2.0f - 1.96f * std::clamp(res, 0.0f, 1.0f);
        const float a1 = 1.0f / (1.0f + g * (g + k)), a2 = g * a1, a3 = g * a2;
        float *ch[2] = {l, r};
        for (int c = 0; c < 2; ++c) {
            float &ic1 = s_[c][0], &ic2 = s_[c][1];
            for (int i = 0; i < n; ++i) {
                const float x = ch[c][i];
                const float v3 = x - ic2;
                const float v1 = a1 * ic1 + a2 * v3;
                const float v2 = ic2 + a2 * ic1 + a3 * v3;
                ic1 = 2.0f * v1 - ic1;
                ic2 = 2.0f * v2 - ic2;
                ch[c][i] = type == 0 ? v2 : type == 1 ? x - k * v1 - v2 : v1;
            }
        }
    }
    void reset() { s_[0][0] = s_[0][1] = s_[1][0] = s_[1][1] = 0; }

private:
    float s_[2][2] = {{0, 0}, {0, 0}};
};

// Tempo-synced stereo feedback delay.
class Delay {
public:
    void allocate(int maxFrames) {
        buf_[0].assign(maxFrames, 0.0f);
        buf_[1].assign(maxFrames, 0.0f);
        pos_ = 0;
    }
    void process(float *l, float *r, int n, float delayFrames, float feedback, float mix) {
        const int size = static_cast<int>(buf_[0].size());
        if (size == 0) return;
        const int d = std::clamp(static_cast<int>(delayFrames), 1, size - 1);
        const float fb = std::clamp(feedback, 0.0f, 0.95f);
        for (int i = 0; i < n; ++i) {
            int rp = pos_ - d;
            if (rp < 0) rp += size;
            const float dl = buf_[0][rp], dr = buf_[1][rp];
            buf_[0][pos_] = l[i] + dr * fb;  // ping-pong
            buf_[1][pos_] = r[i] + dl * fb;
            l[i] += dl * mix;
            r[i] += dr * mix;
            if (++pos_ >= size) pos_ = 0;
        }
    }
    void clear() {
        std::fill(buf_[0].begin(), buf_[0].end(), 0.0f);
        std::fill(buf_[1].begin(), buf_[1].end(), 0.0f);
    }

private:
    std::vector<float> buf_[2];
    int pos_ = 0;
};

// Freeverb (Jezar at Dreampoint, public domain), tunings scaled to the sample rate.
class Reverb {
public:
    void allocate(int sr) {
        static const int combT[8] = {1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617};
        static const int apT[4] = {556, 441, 341, 225};
        const double scale = sr / 44100.0;
        for (int c = 0; c < 2; ++c) {
            const int spread = c == 0 ? 0 : 23;
            for (int i = 0; i < 8; ++i) comb_[c][i].buf.assign(static_cast<size_t>((combT[i] + spread) * scale), 0.0f);
            for (int i = 0; i < 4; ++i) ap_[c][i].buf.assign(static_cast<size_t>((apT[i] + spread) * scale), 0.0f);
        }
    }
    void process(float *l, float *r, int n, float size, float mix) {
        const float feedback = 0.7f + 0.28f * std::clamp(size, 0.0f, 1.0f);
        const float damp = 0.4f;
        float *ch[2] = {l, r};
        for (int i = 0; i < n; ++i) {
            const float input = (l[i] + r[i]) * 0.015f;
            float out[2] = {0, 0};
            for (int c = 0; c < 2; ++c) {
                for (auto &cb : comb_[c]) out[c] += cb.process(input, feedback, damp);
                for (auto &a : ap_[c]) out[c] = a.process(out[c]);
            }
            ch[0][i] += out[0] * mix * 3.0f;
            ch[1][i] += out[1] * mix * 3.0f;
        }
    }
    void clear() {
        for (auto &side : comb_) for (auto &c : side) { std::fill(c.buf.begin(), c.buf.end(), 0.0f); c.store = 0; }
        for (auto &side : ap_) for (auto &a : side) std::fill(a.buf.begin(), a.buf.end(), 0.0f);
    }

private:
    struct Comb {
        std::vector<float> buf;
        size_t idx = 0;
        float store = 0;
        float process(float in, float fb, float damp) {
            if (buf.empty()) return 0;
            const float out = buf[idx];
            store = out * (1.0f - damp) + store * damp;
            buf[idx] = in + store * fb;
            if (++idx >= buf.size()) idx = 0;
            return out;
        }
    };
    struct Allpass {
        std::vector<float> buf;
        size_t idx = 0;
        float process(float in) {
            if (buf.empty()) return in;
            const float b = buf[idx];
            buf[idx] = in + b * 0.5f;
            if (++idx >= buf.size()) idx = 0;
            return b - in;
        }
    };
    Comb comb_[2][8];
    Allpass ap_[2][4];
};

}  // namespace daw
