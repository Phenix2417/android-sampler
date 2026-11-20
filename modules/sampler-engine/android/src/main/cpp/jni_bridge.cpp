// JNI entry points for expo.modules.samplerengine.SamplerNative (a Kotlin object with
// @JvmStatic external functions). Every call here is non-blocking: it either pushes a command
// onto the lock-free queue or reads stream info.
#include <jni.h>

#include <cstring>  // must precede Oboe.h (FullDuplexStream.h uses memset)
#include <oboe/Oboe.h>

#include "SamplerEngine.h"

using sampler::SamplerEngine;

#define JNI_FN(name) Java_expo_modules_samplerengine_SamplerNative_##name

extern "C" {

JNIEXPORT void JNICALL JNI_FN(nativeSetDefaultStreamValues)(JNIEnv *, jclass, jint sampleRate,
                                                            jint framesPerBurst) {
    // Only used on the OpenSL ES path (Android 7.x) to get the fast mixer track.
    oboe::DefaultStreamValues::SampleRate = sampleRate;
    oboe::DefaultStreamValues::FramesPerBurst = framesPerBurst;
}

JNIEXPORT jboolean JNICALL JNI_FN(nativeStart)(JNIEnv *, jclass) {
    return SamplerEngine::instance().start() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL JNI_FN(nativeStop)(JNIEnv *, jclass) { SamplerEngine::instance().stop(); }

// [running, sampleRate, framesPerBurst, bufferSizeFrames, aaudio, exclusive, latencyMs, xruns, activeVoices]
JNIEXPORT jdoubleArray JNICALL JNI_FN(nativeGetInfo)(JNIEnv *env, jclass) {
    auto i = SamplerEngine::instance().info();
    jdouble values[9] = {i.running ? 1.0 : 0.0,
                         static_cast<double>(i.sampleRate),
                         static_cast<double>(i.framesPerBurst),
                         static_cast<double>(i.bufferSizeFrames),
                         i.aaudio ? 1.0 : 0.0,
                         i.exclusive ? 1.0 : 0.0,
                         i.latencyMs,
                         static_cast<double>(i.xruns),
                         static_cast<double>(i.activeVoices)};
    jdoubleArray arr = env->NewDoubleArray(9);
    env->SetDoubleArrayRegion(arr, 0, 9, values);
    return arr;
}

JNIEXPORT jboolean JNICALL JNI_FN(nativeLoadPcm)(JNIEnv *env, jclass, jint pad,
                                                 jfloatArray stereoInterleaved, jint sampleRate) {
    jsize len = env->GetArrayLength(stereoInterleaved);
    if (len < 4 || sampleRate <= 0) return JNI_FALSE;
    auto *s = new sampler::Sample();
    s->data.resize(static_cast<size_t>(len));
    env->GetFloatArrayRegion(stereoInterleaved, 0, len, s->data.data());
    s->frames = len / 2;
    s->sampleRate = sampleRate;
    return SamplerEngine::instance().setSample(pad, s) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL JNI_FN(nativeClearPad)(JNIEnv *, jclass, jint pad) {
    SamplerEngine::instance().setSample(pad, nullptr);
}

JNIEXPORT void JNICALL JNI_FN(nativeNoteOn)(JNIEnv *, jclass, jint pad, jfloat velocity) {
    SamplerEngine::instance().noteOn(pad, velocity);
}

JNIEXPORT void JNICALL JNI_FN(nativeNoteOff)(JNIEnv *, jclass, jint pad) {
    SamplerEngine::instance().noteOff(pad);
}

JNIEXPORT void JNICALL JNI_FN(nativeSetPadParams)(JNIEnv *, jclass, jint pad, jfloat gain,
                                                  jfloat pitch, jboolean gate, jboolean mono) {
    sampler::PadParams p;
    p.gain = gain;
    p.pitchSemitones = pitch;
    p.gate = gate == JNI_TRUE;
    p.mono = mono == JNI_TRUE;
    SamplerEngine::instance().setPadParams(pad, p);
}

JNIEXPORT void JNICALL JNI_FN(nativeStopAll)(JNIEnv *, jclass) { SamplerEngine::instance().stopAll(); }

JNIEXPORT void JNICALL JNI_FN(nativeCollectGarbage)(JNIEnv *, jclass) {
    SamplerEngine::instance().collectGarbage();
}

}  // extern "C"
