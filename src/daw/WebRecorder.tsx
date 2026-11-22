import { A, themed } from '../theme';
// Embedded browser that records the audio of whatever plays in it (YouTube, SoundCloud, ...).
// An injected script routes each <video>/<audio> element through a Web Audio graph inside the
// page, taps it with a ScriptProcessor and streams 16-bit PCM chunks back to React Native. On stop
// the chunks become a WAV file, which is imported as an audio clip at the playhead.
import { writeAsStringAsync, cacheDirectory } from 'expo-file-system/legacy';
import { ComponentType, Ref, useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView, WebViewMessageEvent, WebViewNavigation, WebViewProps } from 'react-native-webview';

import { Daw, IS_EXPO_GO } from '../../modules/daw-engine';
import { Button, C } from '../ui';
import { addAudioClip, AudioClip, framesToTicks, uid } from './model';
import { getTransportNow, useStore } from './store';
import { notify } from './Transport';

const WV = WebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebView> }>;
const HOME = 'https://m.youtube.com';

// ---- open from anywhere (Instrument panel, transport ●) ----
let opener: ((trackId: string) => void) | null = null;
export const openWebRecorder = (trackId: string) => opener?.(trackId);

// ---- script injected into every page ----
// Chunks are a multiple of 12 bytes (whole stereo 16-bit frames AND a multiple of 3), so their
// base64 strings can simply be concatenated.
const INJECT = `(function () {
  if (window.__dawRecInit) return; window.__dawRecInit = true;
  var post = function (o) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(o)); };
  var ctx = null, cap = null, hooked = [], recording = false, queue = new Uint8Array(0), peak = 0;
  function b64(bytes) {
    var s = '', step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    return btoa(s);
  }
  function send(final) {
    var n = final ? queue.length : queue.length - (queue.length % 12);
    if (n <= 0) return;
    post({ t: 'chunk', b64: b64(queue.subarray(0, n)), frames: n / 4 });
    queue = queue.slice(n);
  }
  function ensure() {
    if (ctx) return ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    cap = ctx.createScriptProcessor(4096, 2, 2);
    var mute = ctx.createGain(); mute.gain.value = 0;
    cap.connect(mute); mute.connect(ctx.destination);
    cap.onaudioprocess = function (e) {
      var ib = e.inputBuffer, L = ib.getChannelData(0), R = ib.numberOfChannels > 1 ? ib.getChannelData(1) : L, n = L.length, p = 0;
      for (var i = 0; i < n; i += 16) { var a = Math.abs(L[i]); if (a > p) p = a; }
      peak = Math.max(peak * 0.85, p);
      if (!recording) return;
      var out = new Uint8Array(queue.length + n * 4); out.set(queue);
      var dv = new DataView(out.buffer, queue.length);
      for (var k = 0; k < n; k++) {
        var l = Math.max(-1, Math.min(1, L[k])), r = Math.max(-1, Math.min(1, R[k]));
        dv.setInt16(k * 4, l * 32767, true); dv.setInt16(k * 4 + 2, r * 32767, true);
      }
      queue = out;
      if (queue.length >= 48000) send(false);
    };
    post({ t: 'ctx', sr: ctx.sampleRate });
    return ctx;
  }
  function hook(el) {
    if (hooked.indexOf(el) >= 0) return;
    try {
      var c = ensure();
      var src = c.createMediaElementSource(el);
      src.connect(c.destination); src.connect(cap);
      hooked.push(el);
      if (c.state === 'suspended') c.resume();
    } catch (e) { post({ t: 'err', msg: String(e) }); }
  }
  document.addEventListener('play', function (e) { if (e.target && e.target.tagName && /^(VIDEO|AUDIO)$/.test(e.target.tagName)) hook(e.target); }, true);
  setInterval(function () {
    var els = document.querySelectorAll('video,audio');
    for (var i = 0; i < els.length; i++) if (!els[i].paused) hook(els[i]);
    post({ t: 'level', peak: peak, sources: hooked.length, sr: ctx ? ctx.sampleRate : 0 });
  }, 200);
  window.__dawRec = function (on) {
    if (on) { ensure(); if (ctx.state === 'suspended') ctx.resume(); queue = new Uint8Array(0); recording = true; post({ t: 'started', sr: ctx.sampleRate }); }
    else { recording = false; send(true); post({ t: 'stopped' }); }
  };
})(); true;`;

// ---- WAV header (54 bytes: a multiple of 3 so its base64 joins the chunk strings cleanly) ----
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function bytesToB64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
  }
  return s;
}
function wavHeader(frames: number, sampleRate: number) {
  const dataBytes = frames * 4;
  const h = new Uint8Array(54);
  const dv = new DataView(h.buffer);
  const str = (o: number, t: string) => [...t].forEach((ch, i) => (h[o + i] = ch.charCodeAt(0)));
  str(0, 'RIFF');
  dv.setUint32(4, 46 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 2, true); // stereo
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 4, true);
  dv.setUint16(32, 4, true);
  dv.setUint16(34, 16, true);
  str(36, 'JUNK'); // 2-byte padding chunk -> header length 54
  dv.setUint32(40, 2, true);
  str(46, 'data');
  dv.setUint32(50, dataBytes, true);
  return h;
}

export function WebRecorderHost() {
  const { update } = useStore();
  const [trackId, setTrackId] = useState<string | null>(null);
  const [url, setUrl] = useState(HOME);
  const [input, setInput] = useState(HOME);
  const [nav, setNav] = useState({ back: false, fwd: false });
  const [rec, setRec] = useState(false);
  const [level, setLevel] = useState({ peak: 0, sources: 0 });
  const [secs, setSecs] = useState(0);
  const [saving, setSaving] = useState(false);
  const web = useRef<WebView>(null);
  const take = useRef<{ chunks: string[]; frames: number; sr: number; startTick: number }>({ chunks: [], frames: 0, sr: 48000, startTick: 0 });
  const stopped = useRef<(() => void) | null>(null);

  useEffect(() => {
    opener = (id) => {
      setTrackId(id);
      setRec(false);
      setSecs(0);
    };
    return () => {
      opener = null;
    };
  }, []);

  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [rec]);

  const onMessage = (e: WebViewMessageEvent) => {
    let m: { t: string; b64?: string; frames?: number; sr?: number; peak?: number; sources?: number; msg?: string };
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.t === 'chunk' && m.b64) {
      take.current.chunks.push(m.b64);
      take.current.frames += m.frames ?? 0;
    } else if (m.t === 'started' && m.sr) take.current.sr = m.sr;
    else if (m.t === 'level') setLevel({ peak: m.peak ?? 0, sources: m.sources ?? 0 });
    else if (m.t === 'stopped') stopped.current?.();
  };

  const start = () => {
    take.current = { chunks: [], frames: 0, sr: 48000, startTick: Math.round(getTransportNow().tick) };
    web.current?.injectJavaScript('window.__dawRec && window.__dawRec(true); true;');
    setSecs(0);
    setRec(true);
  };

  const stop = async () => {
    setRec(false);
    setSaving(true);
    // Wait for the page to flush its last chunk.
    await new Promise<void>((resolve) => {
      stopped.current = resolve;
      web.current?.injectJavaScript('window.__dawRec && window.__dawRec(false); true;');
      setTimeout(resolve, 1500);
    });
    stopped.current = null;
    const { chunks, frames, sr, startTick } = take.current;
    try {
      if (frames < sr / 10) {
        notify('Nothing recorded', level.sources ? 'The page played no sound while recording.' : 'Start a video or song in the page, then record.');
        return;
      }
      const wavB64 = bytesToB64(wavHeader(frames, sr)) + chunks.join('');
      take.current.chunks = [];
      let source: string;
      if (IS_EXPO_GO) {
        // The WebView engine decodes data URIs directly; skips Expo Go's file-access limits.
        source = `data:audio/wav;base64,${wavB64}`;
      } else {
        source = `${cacheDirectory}web-take-${Date.now()}.wav`;
        await writeAsStringAsync(source, wavB64, { encoding: 'base64' });
      }
      const a = await Daw.importAudio(source);
      const host = (() => {
        try {
          return new URL(url).hostname.replace(/^www\.|^m\./, '');
        } catch {
          return 'Web';
        }
      })();
      update((p) => {
        const clip: AudioClip = {
          id: uid('c'),
          kind: 'audio',
          start: startTick,
          length: framesToTicks(a.frames, p.bpm, a.sampleRate),
          assetId: a.assetId,
          offsetFrames: 0,
          frames: a.frames,
          sampleRate: a.sampleRate,
          name: host,
        };
        return trackId ? addAudioClip(p, trackId, clip, clip.start) : p;
      });
      setTrackId(null);
    } catch (err) {
      notify('Could not save the recording', String(err));
    } finally {
      setSaving(false);
    }
  };

  const go = () => {
    let u = input.trim();
    if (!u) return;
    if (!/^https?:\/\//.test(u)) u = /\s/.test(u) || !u.includes('.') ? `https://www.google.com/search?q=${encodeURIComponent(u)}` : `https://${u}`;
    setUrl(u);
  };

  if (!trackId) return null;
  const mm = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  return (
    <Modal visible animationType="slide" onRequestClose={() => {
      if (!rec && !saving) setTrackId(null);
    }} presentationStyle="fullScreen">
      <SafeAreaProvider>
        <SafeAreaView style={styles.root}>
          <View style={styles.bar}>
            <Button small label="✕" onPress={() => !rec && !saving && setTrackId(null)} disabled={rec || saving} />
            <Button small label="◀" onPress={() => web.current?.goBack()} disabled={!nav.back} />
            <Button small label="▶" onPress={() => web.current?.goForward()} disabled={!nav.fwd} />
            <TextInput
              style={styles.url}
              value={input}
              onChangeText={setInput}
              onSubmitEditing={go}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              selectTextOnFocus
              placeholder="Search or enter address"
              placeholderTextColor={C.dim}
            />
            <Button small label="↻" onPress={() => web.current?.reload()} />
          </View>

          <View style={{ flex: 1 }}>
            {Platform.OS === 'web' ? (
              <Text style={styles.na}>The recording browser works in the app and Expo Go, not in the web preview.</Text>
            ) : (
              <WV
                ref={web}
                source={{ uri: url }}
                injectedJavaScriptBeforeContentLoaded={INJECT}
                injectedJavaScript={INJECT}
                onMessage={onMessage}
                onNavigationStateChange={(n: WebViewNavigation) => {
                  setNav({ back: n.canGoBack, fwd: n.canGoForward });
                  if (!n.loading) setInput(n.url);
                }}
                javaScriptEnabled
                domStorageEnabled
                allowsInlineMediaPlayback
                mediaPlaybackRequiresUserAction={false}
                setSupportMultipleWindows={false}
                allowsFullscreenVideo={false}
              />
            )}
          </View>

          <View style={styles.recBar}>
            <View style={styles.meter}>
              <View style={[styles.meterFill, { width: `${Math.min(100, level.peak * 100)}%`, backgroundColor: level.peak > 0.95 ? C.rec : A('#4cd964') }]} />
            </View>
            <Text style={styles.status} numberOfLines={1}>
              {saving ? 'Saving…' : rec ? `Recording ${mm}` : level.sources ? 'Audio detected — press ● to record' : 'Play something in the page'}
            </Text>
            <Pressable
              onPress={() => (rec ? stop() : start())}
              disabled={saving || Platform.OS === 'web'}
              style={({ pressed }) => [styles.recBtn, rec && styles.recBtnOn, (pressed || saving) && { opacity: 0.6 }]}
              accessibilityLabel={rec ? 'Stop recording' : 'Record'}
            >
              <View style={rec ? styles.stopIcon : styles.recIcon} />
            </Pressable>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = themed(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 8, backgroundColor: C.panel },
  url: { flex: 1, height: 36, borderRadius: 8, backgroundColor: C.raised, color: C.text, paddingHorizontal: 10, fontSize: 14 },
  na: { color: C.dim, padding: 24, textAlign: 'center' },
  recBar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line },
  meter: { width: 70, height: 8, borderRadius: 4, backgroundColor: C.raised, overflow: 'hidden' },
  meterFill: { height: '100%' },
  status: { flex: 1, color: C.text, fontSize: 13 },
  recBtn: { width: 56, height: 56, borderRadius: 28, borderWidth: 3, borderColor: A('#fff'), alignItems: 'center', justifyContent: 'center' },
  recBtnOn: { borderColor: C.rec },
  recIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: C.rec },
  stopIcon: { width: 22, height: 22, borderRadius: 4, backgroundColor: C.rec },
}));
