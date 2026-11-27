// JNI entry points for expo.modules.dawengine.DawNative (Kotlin object, @JvmStatic externals).
// Everything here either pushes a command onto the engine's lock-free queue or reads state.
#include <jni.h>

#include <algorithm>
#include <memory>
#include <vector>

#include "DawEngine.h"

using daw::DawEngine;

#define JNI_FN(name) Java_expo_modules_dawengine_DawNative_##name

namespace {
DawEngine &E() { return DawEngine::instance(); }

std::shared_ptr<daw::SampleData> toSampleData(JNIEnv *env, jfloatArray stereo, jint sampleRate) {
    const jsize len = env->GetArrayLength(stereo);
    if (len < 4 || sampleRate <= 0) return nullptr;
    auto d = std::make_shared<daw::SampleData>();
    d->data.resize(static_cast<size_t>(len));
    env->GetFloatArrayRegion(stereo, 0, len, d->data.data());
    d->frames = len / 2;
    d->sampleRate = sampleRate;
    return d;
}

jfloatArray peaksArray(JNIEnv *env, const std::shared_ptr<const daw::SampleData> &d, jlong start, jlong end, jint buckets) {
    if (!d || buckets <= 0 || buckets > 200000) return env->NewFloatArray(0);
    std::vector<float> out(static_cast<size_t>(buckets) * 2);
    daw::computePeaks(*d, start, end, buckets, out.data());
    jfloatArray arr = env->NewFloatArray(buckets * 2);
    env->SetFloatArrayRegion(arr, 0, buckets * 2, out.data());
    return arr;
}

jdoubleArray doubles(JNIEnv *env, const std::vector<double> &v) {
    jdoubleArray arr = env->NewDoubleArray(static_cast<jsize>(v.size()));
    if (!v.empty()) env->SetDoubleArrayRegion(arr, 0, static_cast<jsize>(v.size()), v.data());
    return arr;
}
}  // namespace

extern "C" {

JNIEXPORT void JNICALL JNI_FN(nativeSetDefaultStreamValues)(JNIEnv *, jclass, jint sampleRate, jint framesPerBurst) {
    oboe::DefaultStreamValues::SampleRate = sampleRate;
    oboe::DefaultStreamValues::FramesPerBurst = framesPerBurst;
}

JNIEXPORT jboolean JNICALL JNI_FN(nativeStart)(JNIEnv *, jclass) { return E().start(); }
JNIEXPORT void JNICALL JNI_FN(nativeShutdown)(JNIEnv *, jclass) { E().shutdown(); }
JNIEXPORT void JNICALL JNI_FN(nativeCollectGarbage)(JNIEnv *, jclass) { E().collectGarbage(); }

// [running, sampleRate, framesPerBurst, bufferSize, aaudio, exclusive, latencyMs, xruns, voices]
JNIEXPORT jdoubleArray JNICALL JNI_FN(nativeGetInfo)(JNIEnv *env, jclass) {
    auto i = E().info();
    return doubles(env, {i.running ? 1.0 : 0.0, double(i.sampleRate), double(i.framesPerBurst), double(i.bufferSizeFrames),
                         i.aaudio ? 1.0 : 0.0, i.exclusive ? 1.0 : 0.0, i.latencyMs, double(i.xruns), double(i.activeVoices)});
}

// ---- arrangement ----

JNIEXPORT jboolean JNICALL JNI_FN(nativeSetSong)(JNIEnv *env, jclass, jdoubleArray data) {
    const jsize n = env->GetArrayLength(data);
    std::vector<double> v(static_cast<size_t>(n));
    env->GetDoubleArrayRegion(data, 0, n, v.data());
    return E().setSong(v.data(), v.size());
}

JNIEXPORT jboolean JNICALL JNI_FN(nativeSetTrackInstrument)(JNIEnv *, jclass, jint slot, jint type) {
    return E().setTrackInstrument(slot, type);
}

JNIEXPORT void JNICALL JNI_FN(nativeSetSynthParams)(JNIEnv *env, jclass, jint slot, jfloatArray values) {
    const jsize n = env->GetArrayLength(values);
    std::vector<float> v(static_cast<size_t>(n));
    env->GetFloatArrayRegion(values, 0, n, v.data());
    E().setSynthParams(slot, v.data(), n);
}

// ---- sampler plugin ----

JNIEXPORT jboolean JNICALL JNI_FN(nativeSamplerLoadPcm)(JNIEnv *env, jclass, jint slot, jint pad, jfloatArray stereo, jint sr) {
    auto d = toSampleData(env, stereo, sr);
    return d && E().samplerLoad(slot, pad, std::move(d));
}

JNIEXPORT void JNICALL JNI_FN(nativeSamplerClearPad)(JNIEnv *, jclass, jint slot, jint pad) { E().samplerLoad(slot, pad, nullptr); }

JNIEXPORT void JNICALL JNI_FN(nativeSamplerCopyPad)(JNIEnv *, jclass, jint slot, jint src, jint dst) { E().samplerCopyPad(slot, src, dst); }

JNIEXPORT void JNICALL JNI_FN(nativeSamplerSetPadParams)(JNIEnv *, jclass, jint slot, jint pad, jfloat gain, jfloat pitch,
                                                         jboolean gate, jboolean mono, jlong start, jlong end) {
    daw::PadParams p;
    p.gain = gain;
    p.pitchSemitones = pitch;
    p.gate = gate == JNI_TRUE;
    p.mono = mono == JNI_TRUE;
    p.startFrame = start < 0 ? 0 : start;
    p.endFrame = end;
    E().samplerSetPadParams(slot, pad, p);
}

JNIEXPORT void JNICALL JNI_FN(nativeSamplerSetTimeLock)(JNIEnv *, jclass, jint slot, jint pad, jboolean on) {
    E().samplerSetTimeLock(slot, pad, on == JNI_TRUE);
}

JNIEXPORT void JNICALL JNI_FN(nativeSamplerPreview)(JNIEnv *, jclass, jint slot, jint pad, jlong start, jlong end) {
    E().samplerPreview(slot, pad, start, end);
}

// [frames, sampleRate]; frames 0 if empty
JNIEXPORT jdoubleArray JNICALL JNI_FN(nativeSamplerGetSampleInfo)(JNIEnv *env, jclass, jint slot, jint pad) {
    auto d = E().samplerPadData(slot, pad);
    return doubles(env, {d ? double(d->frames) : 0.0, d ? double(d->sampleRate) : 0.0});
}

JNIEXPORT jfloatArray JNICALL JNI_FN(nativeSamplerGetPeaks)(JNIEnv *env, jclass, jint slot, jint pad, jlong start, jlong end, jint buckets) {
    return peaksArray(env, E().samplerPadData(slot, pad), start, end, buckets);
}

// ---- live playing ----

JNIEXPORT void JNICALL JNI_FN(nativeNoteOn)(JNIEnv *, jclass, jint slot, jint pitch, jfloat velocity) { E().noteOn(slot, pitch, velocity); }
JNIEXPORT void JNICALL JNI_FN(nativePreviewNote)(JNIEnv *, jclass, jint slot, jint pitch, jfloat velocity, jfloat pan, jfloat cents) {
    E().noteOn(slot, pitch, velocity, pan, cents);
}
JNIEXPORT void JNICALL JNI_FN(nativeNoteOff)(JNIEnv *, jclass, jint slot, jint pitch) { E().noteOff(slot, pitch); }
JNIEXPORT void JNICALL JNI_FN(nativeAllNotesOff)(JNIEnv *, jclass) { E().allNotesOff(); }

// ---- transport ----

JNIEXPORT void JNICALL JNI_FN(nativePlay)(JNIEnv *, jclass) { E().play(); }
JNIEXPORT void JNICALL JNI_FN(nativeStop)(JNIEnv *, jclass) { E().stop(); }
JNIEXPORT void JNICALL JNI_FN(nativeSetPosition)(JNIEnv *, jclass, jdouble tick) { E().setPosition(tick); }
JNIEXPORT void JNICALL JNI_FN(nativeSetMetronome)(JNIEnv *, jclass, jboolean on) { E().setMetronome(on == JNI_TRUE); }

// [playing, recording, tick]
JNIEXPORT jdoubleArray JNICALL JNI_FN(nativeGetTransport)(JNIEnv *env, jclass) {
    auto t = E().transport();
    return doubles(env, {t.playing ? 1.0 : 0.0, t.recording ? 1.0 : 0.0, t.tick});
}

JNIEXPORT jboolean JNICALL JNI_FN(nativeStartRecording)(JNIEnv *, jclass, jint source) {
    return E().startRecording(source);
}

// Phone audio frames from the playback-capture thread (interleaved stereo float).
JNIEXPORT void JNICALL JNI_FN(nativeWriteCapture)(JNIEnv *env, jclass, jfloatArray stereo, jint frames) {
    const jsize len = env->GetArrayLength(stereo);
    frames = std::min<jint>(frames, len / 2);
    if (frames <= 0) return;
    float *p = static_cast<float *>(env->GetPrimitiveArrayCritical(stereo, nullptr));
    if (!p) return;
    E().writeCapture(p, frames);
    env->ReleasePrimitiveArrayCritical(stereo, p, JNI_ABORT);
}

// [assetId, startTick, frames, sampleRate]
JNIEXPORT jdoubleArray JNICALL JNI_FN(nativeStopRecording)(JNIEnv *env, jclass) {
    auto r = E().stopRecording();
    return doubles(env, {double(r.assetId), r.startTick, double(r.frames), double(r.sampleRate)});
}

// flat [slot, pitch, velocity, tick, on] * n
JNIEXPORT jdoubleArray JNICALL JNI_FN(nativeTakeRecordedNotes)(JNIEnv *env, jclass) {
    std::vector<double> v;
    for (const auto &n : E().takeRecordedNotes()) {
        v.insert(v.end(), {double(n.slot), double(n.pitch), double(n.velocity), n.tick, n.on ? 1.0 : 0.0});
    }
    return doubles(env, v);
}

// ---- SoundFont ----

// Returns "bank\tprogram\tname" per preset, or a single "!error message".
JNIEXPORT jobjectArray JNICALL JNI_FN(nativeLoadSoundFont)(JNIEnv *env, jclass, jint slot, jstring path) {
    const char *p = env->GetStringUTFChars(path, nullptr);
    std::vector<daw::DawEngine::SfPresetInfo> presets;
    std::string error;
    const bool ok = E().sfLoad(slot, p, presets, error);
    env->ReleaseStringUTFChars(path, p);
    std::vector<std::string> lines;
    if (!ok) lines.push_back("!" + error);
    else for (const auto &x : presets) lines.push_back(std::to_string(x.bank) + "\t" + std::to_string(x.program) + "\t" + x.name);
    jobjectArray arr = env->NewObjectArray(jsize(lines.size()), env->FindClass("java/lang/String"), nullptr);
    for (size_t i = 0; i < lines.size(); ++i) {
        // Names are Latin-1 in SoundFonts: keep ASCII so NewStringUTF never sees bad UTF-8.
        std::string s;
        for (char ch : lines[i]) s += (static_cast<unsigned char>(ch) < 128) ? ch : '?';
        jstring js = env->NewStringUTF(s.c_str());
        env->SetObjectArrayElement(arr, jsize(i), js);
        env->DeleteLocalRef(js);
    }
    return arr;
}

JNIEXPORT void JNICALL JNI_FN(nativeSetSoundFontPreset)(JNIEnv *, jclass, jint slot, jint index) { E().sfSetPreset(slot, index); }

// ---- playback lights ----

JNIEXPORT jlongArray JNICALL JNI_FN(nativeGetSequencedNotes)(JNIEnv *env, jclass, jint slot) {
    uint64_t lo, hi;
    E().sequencedNotes(slot, lo, hi);
    jlong v[2] = {jlong(lo), jlong(hi)};
    jlongArray a = env->NewLongArray(2);
    env->SetLongArrayRegion(a, 0, 2, v);
    return a;
}

// ---- MIDI out ----

JNIEXPORT jint JNICALL JNI_FN(nativeDrainMidi)(JNIEnv *env, jclass, jintArray out) {
    const jsize len = env->GetArrayLength(out);
    jint *p = env->GetIntArrayElements(out, nullptr);
    const int n = E().drainMidi(reinterpret_cast<int32_t *>(p), len / 4);
    env->ReleaseIntArrayElements(out, p, 0);
    return n;
}

// ---- audio assets ----

JNIEXPORT jint JNICALL JNI_FN(nativeAddAsset)(JNIEnv *env, jclass, jfloatArray stereo, jint sr) {
    auto d = toSampleData(env, stereo, sr);
    return d ? E().addAsset(std::move(d)) : -1;
}

JNIEXPORT jfloatArray JNICALL JNI_FN(nativeGetAssetPeaks)(JNIEnv *env, jclass, jint id, jlong start, jlong end, jint buckets) {
    return peaksArray(env, E().asset(id), start, end, buckets);
}

}  // extern "C"
