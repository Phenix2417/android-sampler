#include "SoundFont.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <optional>

// Ogg Vorbis decoder for SF3 samples (public domain / MIT, github.com/nothings/stb).
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wall"
#pragma GCC diagnostic ignored "-Wextra"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wunused-value"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wmissing-field-initializers"
#pragma clang diagnostic ignored "-Weverything"
#define STB_VORBIS_NO_PUSHDATA_API
#define STB_VORBIS_NO_STDIO
#include "stb_vorbis.c"
#pragma GCC diagnostic pop

namespace daw {

namespace {

struct Reader {
    const uint8_t *b;
    size_t n;
    uint32_t u32(size_t o) const { return o + 4 <= n ? b[o] | b[o + 1] << 8 | b[o + 2] << 16 | uint32_t(b[o + 3]) << 24 : 0; }
    uint16_t u16(size_t o) const { return o + 2 <= n ? uint16_t(b[o] | b[o + 1] << 8) : 0; }
    int16_t i16(size_t o) const { return int16_t(u16(o)); }
    std::string str(size_t o, size_t len) const {
        std::string s;
        for (size_t i = 0; i < len && o + i < n && b[o + i]; ++i) s += char(b[o + i]);
        while (!s.empty() && s.back() == ' ') s.pop_back();
        return s;
    }
    bool is(size_t o, const char *id) const { return o + 4 <= n && std::memcmp(b + o, id, 4) == 0; }
};

struct Chunk { size_t o = 0, n = 0; };

enum Gen {
    kStartOffs = 0, kEndOffs = 1, kStartLoopOffs = 2, kEndLoopOffs = 3, kStartCoarse = 4, kEndCoarse = 12, kPan = 17,
    kDelayVol = 33, kAttackVol = 34, kHoldVol = 35, kDecayVol = 36, kSustainVol = 37, kReleaseVol = 38,
    kInstrument = 41, kKeyRange = 43, kVelRange = 44, kStartLoopCoarse = 45, kAttenuation = 48, kEndLoopCoarse = 50,
    kCoarseTune = 51, kFineTune = 52, kSampleId = 53, kSampleModes = 54, kScaleTuning = 56, kExclusive = 57, kRootKey = 58,
};

int defaultGen(int op) {
    switch (op) {
        case kDelayVol: case kAttackVol: case kHoldVol: case kDecayVol: case kReleaseVol: return -12000;
        case kScaleTuning: return 100;
        case kRootKey: return -1;
        default: return 0;
    }
}

struct GenRec { int op; int v; int lo; int hi; };
struct Ranged {
    std::map<int, int> gens;
    int keyLo = 0, keyHi = 127, velLo = 0, velHi = 127;
    std::optional<int> get(int op) const {
        auto it = gens.find(op);
        return it == gens.end() ? std::nullopt : std::optional<int>(it->second);
    }
};
struct Zones { std::optional<Ranged> global; std::vector<Ranged> zones; };

Zones zonesOf(int from, int to, const std::vector<int> &bags, const std::vector<GenRec> &gens, int terminal) {
    Zones out;
    for (int z = from; z < to; ++z) {
        Ranged r;
        const int g0 = bags[z], g1 = z + 1 < int(bags.size()) ? bags[z + 1] : int(gens.size());
        for (int g = g0; g < g1 && g < int(gens.size()); ++g) {
            const GenRec &x = gens[g];
            if (x.op == kKeyRange) { r.keyLo = x.lo; r.keyHi = x.hi; }
            else if (x.op == kVelRange) { r.velLo = x.lo; r.velHi = x.hi; }
            else r.gens[x.op] = x.v;
        }
        if (!r.gens.count(terminal)) {
            if (z == from) out.global = r;
            continue;
        }
        out.zones.push_back(std::move(r));
    }
    return out;
}

}  // namespace

SfBank *loadSf2(const char *path, std::string &error) {
    FILE *f = std::fopen(path, "rb");
    if (!f) { error = "Cannot open the file"; return nullptr; }
    std::fseek(f, 0, SEEK_END);
    const long size = std::ftell(f);
    std::fseek(f, 0, SEEK_SET);
    if (size < 12) { std::fclose(f); error = "Not a SoundFont 2 file"; return nullptr; }
    std::vector<uint8_t> data(static_cast<size_t>(size));
    const size_t got = std::fread(data.data(), 1, data.size(), f);
    std::fclose(f);
    Reader rd{data.data(), got};
    if (!rd.is(0, "RIFF") || !rd.is(8, "sfbk")) { error = "Not a SoundFont 2 file"; return nullptr; }

    std::map<std::string, Chunk> chunks;
    std::vector<std::pair<size_t, size_t>> stack{{12, got}};
    while (!stack.empty()) {
        auto [o, end] = stack.back();
        stack.pop_back();
        while (o + 8 <= end) {
            const std::string id = rd.str(o, 4);
            const size_t n = rd.u32(o + 4);
            if (id == "LIST") stack.push_back({o + 12, std::min(end, o + 8 + n)});
            else chunks[id] = {o + 8, n};
            o += 8 + n + (n & 1);
        }
    }
    for (const char *id : {"smpl", "phdr", "pbag", "pgen", "inst", "ibag", "igen", "shdr"}) {
        if (!chunks.count(id)) { error = std::string("SoundFont is missing its ") + id + " chunk"; return nullptr; }
    }
    const Chunk smpl = chunks["smpl"];
    if (smpl.o + smpl.n > got) { error = "SoundFont file is cut short"; return nullptr; }

    auto *bank = new SfBank();

    struct Phdr { std::string name; int program, bank, bag; };
    struct Inst { int bag; };
    struct Shdr { int64_t start, end, loopStart, loopEnd; int rate, root, correction, type; };
    auto recs = [&](const char *id, size_t size, auto read) {
        using T = decltype(read(size_t(0)));
        std::vector<T> out;
        const Chunk c = chunks[id];
        for (size_t o = c.o; o + size <= c.o + c.n && o + size <= got; o += size) out.push_back(read(o));
        return out;
    };
    auto phdr = recs("phdr", 38, [&](size_t o) { return Phdr{rd.str(o, 20), rd.u16(o + 20), rd.u16(o + 22), rd.u16(o + 24)}; });
    auto pbag = recs("pbag", 4, [&](size_t o) { return int(rd.u16(o)); });
    auto pgen = recs("pgen", 4, [&](size_t o) { return GenRec{rd.u16(o), rd.i16(o + 2), rd.b[o + 2], rd.b[o + 3]}; });
    auto inst = recs("inst", 22, [&](size_t o) { return Inst{rd.u16(o + 20)}; });
    auto ibag = recs("ibag", 4, [&](size_t o) { return int(rd.u16(o)); });
    auto igen = recs("igen", 4, [&](size_t o) { return GenRec{rd.u16(o), rd.i16(o + 2), rd.b[o + 2], rd.b[o + 3]}; });
    auto shdr = recs("shdr", 46, [&](size_t o) {
        return Shdr{rd.u32(o + 20), rd.u32(o + 24), rd.u32(o + 28), rd.u32(o + 32), int(rd.u32(o + 36)), rd.b[o + 40], int(int8_t(rd.b[o + 41])), rd.u16(o + 44)};
    });

    // One sample buffer: SF2 samples copied, SF3 (Ogg Vorbis, type bit 0x10) samples decoded;
    // headers rewritten to point into it (SF3 loop points are relative to the sample).
    const int16_t *raw = reinterpret_cast<const int16_t *>(data.data() + smpl.o);  // little-endian, as Android
    const int64_t rawLen = int64_t(smpl.n / 2);
    std::vector<int16_t> &pcm = bank->pcm;
    for (size_t i = 0; i + 1 < shdr.size(); ++i) {
        Shdr &s = shdr[i];
        int64_t ls = s.loopStart - s.start, le = s.loopEnd - s.start;
        const size_t base = pcm.size();
        if (s.type & 0x8000) { s.start = s.end = 0; continue; }  // ROM sample
        if (s.type & 0x10) {
            if (s.end <= s.start || smpl.o + size_t(s.end) > got) { s.start = s.end = 0; continue; }
            int ch = 0, rate = 0;
            short *out = nullptr;
            const int frames = stb_vorbis_decode_memory(data.data() + smpl.o + s.start, int(s.end - s.start), &ch, &rate, &out);
            if (frames <= 0 || !out || ch < 1) { std::free(out); s.start = s.end = 0; continue; }
            pcm.reserve(base + size_t(frames) + 46);
            for (int f2 = 0; f2 < frames; ++f2) pcm.push_back(out[size_t(f2) * size_t(ch)]);
            std::free(out);
            ls = s.loopStart;
            le = s.loopEnd;
            if (rate > 0 && s.rate > 0 && rate != s.rate) {
                ls = ls * rate / s.rate;
                le = le * rate / s.rate;
            }
            if (rate > 0) s.rate = rate;
        } else {
            if (s.end <= s.start || s.end > rawLen) { s.start = s.end = 0; continue; }
            pcm.insert(pcm.end(), raw + s.start, raw + s.end);
        }
        const int64_t len = int64_t(pcm.size() - base);
        s.start = int64_t(base);
        s.end = int64_t(base) + len;
        s.loopStart = int64_t(base) + ls;
        s.loopEnd = int64_t(base) + le;
        pcm.insert(pcm.end(), 46, 0);  // the spec's silence after each sample
    }

    for (size_t p = 0; p + 1 < phdr.size(); ++p) {
        const Phdr &h = phdr[p];
        if (h.bag >= int(pbag.size()) || phdr[p + 1].bag > int(pbag.size())) continue;
        const Zones pz = zonesOf(h.bag, phdr[p + 1].bag, pbag, pgen, kInstrument);
        SfPreset preset{h.bank, h.program, h.name.empty() ? "Preset " + std::to_string(h.program + 1) : h.name, {}};
        for (const Ranged &pr : pz.zones) {
            const int i = *pr.get(kInstrument);
            if (i < 0 || i + 1 >= int(inst.size()) || inst[i + 1].bag > int(ibag.size())) continue;
            const Zones iz = zonesOf(inst[i].bag, inst[i + 1].bag, ibag, igen, kSampleId);
            for (const Ranged &ir : iz.zones) {
                SfZone z;
                z.keyLo = std::max({ir.keyLo, pr.keyLo, iz.global ? iz.global->keyLo : 0, pz.global ? pz.global->keyLo : 0});
                z.keyHi = std::min({ir.keyHi, pr.keyHi, iz.global ? iz.global->keyHi : 127, pz.global ? pz.global->keyHi : 127});
                z.velLo = std::max({ir.velLo, pr.velLo, iz.global ? iz.global->velLo : 0, pz.global ? pz.global->velLo : 0});
                z.velHi = std::min({ir.velHi, pr.velHi, iz.global ? iz.global->velHi : 127, pz.global ? pz.global->velHi : 127});
                if (z.keyLo > z.keyHi || z.velLo > z.velHi) continue;
                auto ig = [&](int op) { return ir.get(op).value_or(iz.global ? iz.global->get(op).value_or(defaultGen(op)) : defaultGen(op)); };
                auto pg = [&](int op) { return pr.get(op).value_or(pz.global ? pz.global->get(op).value_or(0) : 0); };
                auto gen = [&](int op) { return ig(op) + pg(op); };
                const int sid = *ir.get(kSampleId);
                if (sid < 0 || sid >= int(shdr.size())) continue;
                const Shdr &s = shdr[sid];
                if (s.end <= s.start) continue;
                auto tc = [&](int op) { return std::pow(2.0f, std::clamp(gen(op), -12000, 8000) / 1200.0f); };
                z.start = s.start + ig(kStartOffs) + int64_t(ig(kStartCoarse)) * 32768;
                z.end = std::min<int64_t>(s.end + ig(kEndOffs) + int64_t(ig(kEndCoarse)) * 32768, int64_t(bank->pcm.size()));
                z.loopStart = s.loopStart + ig(kStartLoopOffs) + int64_t(ig(kStartLoopCoarse)) * 32768;
                z.loopEnd = s.loopEnd + ig(kEndLoopOffs) + int64_t(ig(kEndLoopCoarse)) * 32768;
                if (z.start < 0 || z.end <= z.start + 1) continue;
                z.loopMode = ig(kSampleModes) & 3;
                if (z.loopEnd <= z.loopStart + 1 || z.loopStart < z.start || z.loopEnd > z.end) z.loopMode = 0;
                const int rootGen = ig(kRootKey);
                z.root = rootGen >= 0 ? rootGen : (s.root > 127 ? 60 : s.root);
                z.tune = gen(kCoarseTune) * 100.0f + gen(kFineTune) + s.correction;
                z.scaleTuning = float(gen(kScaleTuning));
                z.rate = s.rate > 0 ? float(s.rate) : 44100.0f;
                z.gain = std::pow(10.0f, -std::max(0, gen(kAttenuation)) * 0.4f / 200.0f);
                z.pan = std::clamp(gen(kPan) / 500.0f, -1.0f, 1.0f);
                z.delay = tc(kDelayVol) < 0.002f ? 0.0f : tc(kDelayVol);
                z.attack = tc(kAttackVol);
                z.hold = tc(kHoldVol) < 0.002f ? 0.0f : tc(kHoldVol);
                z.decay = tc(kDecayVol);
                z.sustain = std::pow(10.0f, -std::clamp(gen(kSustainVol), 0, 1440) / 200.0f);
                z.release = std::max(0.01f, tc(kReleaseVol));
                z.exclusive = ig(kExclusive);
                preset.zones.push_back(z);
            }
        }
        if (!preset.zones.empty()) bank->presets.push_back(std::move(preset));
    }
    std::sort(bank->presets.begin(), bank->presets.end(), [](const SfPreset &a, const SfPreset &b) {
        return a.bank != b.bank ? a.bank < b.bank : a.program < b.program;
    });
    if (bank->presets.empty()) { delete bank; error = "No instruments in this SoundFont"; return nullptr; }
    return bank;
}

// ---- instrument (audio thread) ----

SfInstrument::~SfInstrument() { delete bank_; }

void SfInstrument::setBank(SfBank *bank) {
    for (auto &v : voices_) v.stage = kOff;
    if (bank_) garbage_->dispose(bank_);
    bank_ = bank;
    preset_ = 0;
}

void SfInstrument::setPreset(int index) {
    allNotesOff();
    preset_ = index;
}

void SfInstrument::noteOn(int pitch, float velocity, float pan, float cents, NoteMod) {
    if (!bank_ || preset_ < 0 || preset_ >= int(bank_->presets.size())) return;
    const int v127 = std::clamp(int(std::lround(velocity * 127.0f)), 1, 127);
    for (const SfZone &z : bank_->presets[preset_].zones) {
        if (pitch < z.keyLo || pitch > z.keyHi || v127 < z.velLo || v127 > z.velHi) continue;
        if (z.exclusive) {
            for (auto &o : voices_) if (o.stage != kOff && o.z->exclusive == z.exclusive) release(o, 0.01f);
        }
        // A free voice, else the oldest.
        Voice *slot = nullptr;
        for (auto &o : voices_) if (o.stage == kOff) { slot = &o; break; }
        if (!slot) {
            slot = &voices_[0];
            for (auto &o : voices_) if (o.age < slot->age) slot = &o;
        }
        Voice &v = *slot;
        v = Voice{};
        v.z = &z;
        v.key = pitch;
        v.pos = double(z.start);
        const float semis = ((pitch - z.root) * z.scaleTuning + z.tune + cents) / 100.0f;
        v.step = std::pow(2.0, semis / 12.0) * z.rate / sampleRate_;
        v.level = z.gain * velocity * velocity * 0.6f;
        const float angle = (std::clamp(z.pan + pan, -1.0f, 1.0f) + 1.0f) * 0.78539816f;
        v.gl = std::cos(angle) * 1.41421356f;
        v.gr = std::sin(angle) * 1.41421356f;
        v.stage = z.delay > 0 ? kDelay : kAttack;
        v.age = ++clock_;
    }
}

void SfInstrument::release(Voice &v, float seconds) {
    if (v.stage == kOff) return;
    v.released = true;
    // Exponential release: 100 dB over the release time.
    v.mul = std::pow(10.0f, -100.0f / 20.0f / (std::max(0.002f, seconds) * sampleRate_));
    v.stage = kRelease;
    v.t = 0;
}

void SfInstrument::noteOff(int pitch) {
    for (auto &v : voices_) if (v.stage != kOff && v.key == pitch && !v.released) release(v, v.z->release);
}

void SfInstrument::allNotesOff() {
    for (auto &v : voices_) if (v.stage != kOff) release(v, 0.02f);
}

int SfInstrument::activeVoices() const {
    int n = 0;
    for (const auto &v : voices_) n += v.stage != kOff;
    return n;
}

void SfInstrument::render(float *left, float *right, int n) {
    if (!bank_) return;
    const float dt = 1.0f / sampleRate_;
    const int16_t *pcm = bank_->pcm.data();
    const int64_t pcmLen = int64_t(bank_->pcm.size());
    for (auto &v : voices_) {
        if (v.stage == kOff) continue;
        const SfZone &z = *v.z;
        const bool looping = (z.loopMode == 1) || (z.loopMode == 3 && !v.released);
        for (int i = 0; i < n; ++i) {
            // envelope
            v.t += dt;
            switch (v.stage) {
                case kDelay: v.env = 0; if (v.t >= z.delay) { v.stage = kAttack; v.t = 0; } break;
                case kAttack:
                    v.env = z.attack > 0.001f ? std::min(1.0f, v.t / z.attack) : 1.0f;
                    if (v.env >= 1.0f) { v.stage = z.hold > 0 ? kHold : kDecay; v.t = 0; }
                    break;
                case kHold: v.env = 1; if (v.t >= z.hold) { v.stage = kDecay; v.t = 0; } break;
                case kDecay:
                    if (v.t <= dt * 1.5f) v.mul = std::pow(10.0f, -5.0f / (std::max(0.001f, z.decay) * sampleRate_));
                    v.env *= v.mul;
                    if (v.env <= z.sustain) { v.env = z.sustain; v.stage = kSustain; }
                    break;
                case kSustain: break;
                case kRelease:
                    v.env *= v.mul;
                    if (v.env < 1.6e-5f) v.stage = kOff;
                    break;
                default: break;
            }
            if (v.stage == kOff) break;
            // sample (linear interpolation)
            int64_t p = int64_t(v.pos);
            if (looping && p >= z.loopEnd) {
                v.pos -= double(z.loopEnd - z.loopStart);
                p = int64_t(v.pos);
            }
            if (p + 1 >= z.end || p + 1 >= pcmLen) { v.stage = kOff; break; }
            const float frac = float(v.pos - double(p));
            int64_t q = p + 1;
            if (looping && q >= z.loopEnd) q = z.loopStart;
            const float s = (pcm[p] + (pcm[q] - pcm[p]) * frac) * (1.0f / 32768.0f) * v.env * v.level;
            left[i] += s * v.gl;
            right[i] += s * v.gr;
            v.pos += v.step;
        }
    }
}

}  // namespace daw
