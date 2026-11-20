// Hidden WebView that runs the Web Audio engine in Expo Go. Mount once at the app root.
import { ComponentType, Ref, useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, WebViewMessageEvent, WebViewProps } from 'react-native-webview';

// react-native-webview's class typings resolve to `never` props under React 19.3's types.
const WV = WebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebView> }>;

import { ENGINE_HTML } from './engineHtml';
import { goBridge } from './GoDaw';

export function EngineHost() {
  const ref = useRef<WebView>(null);
  useEffect(() => {
    goBridge.attach((js) => ref.current?.injectJavaScript(js));
    return () => goBridge.detach();
  }, []);
  return (
    <View pointerEvents="none" style={styles.hidden}>
      <WV
        ref={ref}
        source={{ html: ENGINE_HTML, baseUrl: 'https://localhost/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        // Lets Web Audio start without a tap inside the WebView (touches happen in React Native).
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback
        // getUserMedia for mic recording, once the app has the RECORD_AUDIO permission.
        mediaCapturePermissionGrantType="grant"
        onMessage={(e: WebViewMessageEvent) => goBridge.receive(e.nativeEvent.data)}
        onContentProcessDidTerminate={() => ref.current?.reload()}
        onRenderProcessGone={() => ref.current?.reload()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, left: -10, top: -10, overflow: 'hidden' },
});
