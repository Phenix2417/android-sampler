#pragma once

#include <algorithm>
#include <functional>
#include <memory>
#include <vector>

#include "Effects.h"
#include "Instrument.h"
#include "Types.h"

namespace daw {

struct NoteEvent {
    double tick;
    int pitch;
    float velocity;
    bool on;
    float pan;    // -1..1
    float cents;  // fine tune
    NoteMod mod;
};

struct AudioClip {
    double startTick;
    double endTick;
    int64_t offsetFrames;
    std::shared_ptr<const SampleData> data;
};

struct TrackData {
    int slot = 0;
    int type = kSampler;
    float volume = 0.8f;
    float pan = 0.0f;
    bool mute = false;
    bool solo = false;
    FxParams fx;
    std::vector<NoteEvent> events;  // absolute ticks, sorted (note-offs before note-ons at a tick)
    std::vector<AudioClip> clips;   // sorted by start
};

// Immutable snapshot of the arrangement. Built on a control thread from the flat array JS sends
// (layout documented in src/daw/serialize.ts), swapped in atomically, deleted off the audio thread.
struct Song : Deletable {
    double bpm = 120;
    bool loopOn = false;
    double loopStart = 0;
    double loopEnd = kPPQ * 16;
    float masterVolume = 0.9f;
    bool anySolo = false;
    std::vector<TrackData> tracks;

    using AssetLookup = std::function<std::shared_ptr<const SampleData>(int)>;

    static Song *parse(const double *v, size_t n, const AssetLookup &lookup) {
        size_t i = 0;
        auto next = [&](double fallback = 0) { return i < n ? v[i++] : (i++, fallback); };
        if (n < 7) return nullptr;
        const int version = static_cast<int>(next());
        if (version < 1 || version > 3) return nullptr;
        auto *s = new Song();
        s->bpm = std::clamp(next(120), 20.0, 400.0);
        s->loopOn = next() != 0;
        s->loopStart = std::max(0.0, next());
        s->loopEnd = next();
        s->masterVolume = static_cast<float>(next(0.9));
        if (s->loopEnd <= s->loopStart + kPPQ / 4) s->loopOn = false;
        const int numTracks = std::clamp(static_cast<int>(next()), 0, kMaxTracks);
        for (int t = 0; t < numTracks && i < n; ++t) {
            TrackData tr;
            tr.slot = std::clamp(static_cast<int>(next()), 0, kMaxTracks - 1);
            tr.type = static_cast<int>(next());
            tr.volume = static_cast<float>(next(0.8));
            tr.pan = static_cast<float>(next());
            tr.mute = next() != 0;
            tr.solo = next() != 0;
            tr.fx.filterOn = next() != 0;
            tr.fx.filterType = static_cast<int>(next());
            tr.fx.cutoff = static_cast<float>(next(2000));
            tr.fx.resonance = static_cast<float>(next(0.2));
            tr.fx.delayOn = next() != 0;
            tr.fx.delayBeats = static_cast<float>(next(0.75));
            tr.fx.delayFeedback = static_cast<float>(next(0.35));
            tr.fx.delayMix = static_cast<float>(next(0.3));
            tr.fx.reverbOn = next() != 0;
            tr.fx.reverbSize = static_cast<float>(next(0.7));
            tr.fx.reverbMix = static_cast<float>(next(0.25));
            const int numClips = std::max(0, static_cast<int>(next()));
            for (int c = 0; c < numClips && i < n; ++c) {
                const double start = next();
                const double length = std::max(1.0, next(1));
                const int kind = static_cast<int>(next());
                if (kind == 0) {
                    const int numNotes = std::max(0, static_cast<int>(next()));
                    for (int k = 0; k < numNotes && i < n; ++k) {
                        const double nt = next(), nl = next(1);
                        const int pitch = static_cast<int>(next(60));
                        const float vel = static_cast<float>(std::clamp(next(0.8), 0.0, 1.0));
                        const float pan = version >= 2 ? static_cast<float>(std::clamp(next(), -1.0, 1.0)) : 0.0f;
                        const float cents = version >= 2 ? static_cast<float>(std::clamp(next(), -100.0, 100.0)) : 0.0f;
                        NoteMod mod;
                        if (version >= 3) {
                            mod.rel = static_cast<float>(std::clamp(next(0.5), 0.0, 1.0));
                            mod.modx = static_cast<float>(std::clamp(next(0.5), 0.0, 1.0));
                            mod.mody = static_cast<float>(std::clamp(next(), 0.0, 1.0));
                        }
                        if (nt < 0 || nt >= length || pitch < 0 || pitch > 127) continue;
                        const double end = std::min(nt + std::max(1.0, nl), length);
                        tr.events.push_back({start + nt, pitch, vel, true, pan, cents, mod});
                        tr.events.push_back({start + end, pitch, 0.0f, false, 0.0f, 0.0f, mod});
                    }
                } else {
                    const int assetId = static_cast<int>(next(-1));
                    const auto offset = static_cast<int64_t>(std::max(0.0, next()));
                    auto data = lookup(assetId);
                    if (data) tr.clips.push_back({start, start + length, offset, std::move(data)});
                }
            }
            std::stable_sort(tr.events.begin(), tr.events.end(), [](const NoteEvent &a, const NoteEvent &b) {
                if (a.tick != b.tick) return a.tick < b.tick;
                return !a.on && b.on;
            });
            std::sort(tr.clips.begin(), tr.clips.end(),
                      [](const AudioClip &a, const AudioClip &b) { return a.startTick < b.startTick; });
            if (tr.solo) s->anySolo = true;
            s->tracks.push_back(std::move(tr));
        }
        return s;
    }
};

}  // namespace daw
