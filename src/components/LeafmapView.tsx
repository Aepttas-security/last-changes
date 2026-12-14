import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useAppTheme } from '../contexts/ThemeContext';
import { buildClientLeafmapHtml, LeafmapPoint } from '../utils/leafmapFallback';
import { Icon } from './Icon';

let WebViewComponent: any = null;
if (Platform.OS !== 'web') {
  try {
    const wv = require('react-native-webview');
    WebViewComponent = wv.WebView || wv.default || wv;
  } catch {
    WebViewComponent = null;
  }
}

export type LeafmapBasemap = 'street' | 'satellite';

interface LeafmapViewProps {
  html: string | null;
  isLoading?: boolean;
  errorMessage?: string | null;
  isOffline?: boolean;
  isStale?: boolean;
  lastUpdated?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  accuracy?: number | null;
  basemap: LeafmapBasemap;
  onBasemapChange: (basemap: LeafmapBasemap) => void;
  onRefresh?: () => void;
  height?: number;
  emptyTitle?: string;
  emptySubtitle?: string;
  history?: any[];
  previous?: LeafmapPoint | null;
  geofenceRadius?: number | null;
  markerLabel?: string;
}

export const LeafmapView: React.FC<LeafmapViewProps> = ({
  html,
  isLoading = false,
  errorMessage = null,
  isOffline = false,
  isStale = false,
  lastUpdated = null,
  latitude = null,
  longitude = null,
  accuracy = null,
  basemap,
  onBasemapChange,
  onRefresh,
  height = 240,
  emptyTitle = 'Leafmap Geospatial View',
  emptySubtitle = 'Waiting for authentic GPS coordinates...',
  history,
  previous,
  geofenceRadius = null,
  markerLabel,
}) => {
  const { colors } = useAppTheme();
  const webViewRef = useRef<any>(null);
  const [webViewLoading, setWebViewLoading] = useState(false);
  const [webViewError, setWebViewError] = useState<string | null>(null);

  const handleZoomIn = () => {
    webViewRef.current?.injectJavaScript('window.aepttasMap && window.aepttasMap.zoomIn(); true;');
  };

  const handleZoomOut = () => {
    webViewRef.current?.injectJavaScript('window.aepttasMap && window.aepttasMap.zoomOut(); true;');
  };

  const handleRecenter = () => {
    if (typeof latitude === 'number' && typeof longitude === 'number') {
      webViewRef.current?.injectJavaScript(
        `window.aepttasMap && window.aepttasMap.recenter(${latitude}, ${longitude}, 15); true;`
      );
    } else {
      webViewRef.current?.injectJavaScript('window.aepttasMap && window.aepttasMap.recenter(); true;');
    }
  };

  const hasCoords =
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    !(latitude === 0 && longitude === 0);

  const resolvedHtml = useMemo(() => {
    if (html) return html;
    if (!hasCoords) return null;
    return buildClientLeafmapHtml({
      latitude: latitude!,
      longitude: longitude!,
      accuracy,
      timestamp: lastUpdated,
      basemap,
      zoom: 15,
      markerLabel: markerLabel || emptyTitle,
      geofenceRadius,
      previous,
      history,
    });
  }, [html, hasCoords, latitude, longitude, accuracy, lastUpdated, basemap, markerLabel, emptyTitle, geofenceRadius, previous, history]);

  return (
    <View style={[styles.container, { height, borderColor: colors.border, backgroundColor: colors.cardBackground }]}>
      {/* Top Status Strip (Offline / Stale / Error) */}
      {(isOffline || isStale || errorMessage || webViewError) && (
        <View
          style={[
            styles.statusBanner,
            {
              backgroundColor:
                errorMessage || webViewError
                  ? colors.redDanger + 'E6'
                  : colors.orangeWarning + 'E6',
            },
          ]}
        >
          <Text style={styles.statusBannerText} numberOfLines={1}>
            {errorMessage || webViewError
              ? errorMessage || webViewError
              : isOffline
              ? `Offline • Showing cached location${lastUpdated ? ` (${new Date(lastUpdated).toLocaleTimeString()})` : ''}`
              : `Stale Location • Updated ${lastUpdated ? new Date(lastUpdated).toLocaleString() : 'earlier'}`}
          </Text>
        </View>
      )}

      {/* Map Body */}
      {resolvedHtml && WebViewComponent && !webViewError ? (
        <WebViewComponent
          ref={webViewRef}
          source={{ html: resolvedHtml }}
          style={styles.webview}
          originWhitelist={['*']}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          mixedContentMode="always"
          cacheEnabled={true}
          androidLayerType="hardware"
          scrollEnabled={false}
          nestedScrollEnabled={true}
          onLoadStart={() => setWebViewLoading(true)}
          onLoadEnd={() => setWebViewLoading(false)}
          onError={(syntheticEvent: any) => {
            setWebViewLoading(false);
            setWebViewError(syntheticEvent?.nativeEvent?.description || 'Map rendering failed');
          }}
        />
      ) : (
        <View style={[styles.fallbackBox, { backgroundColor: colors.cardBackground }]}>
          <Icon name="my-location" color={colors.cyanAccent} size={32} />
          <Text style={[styles.fallbackTitle, { color: colors.text }]}>{emptyTitle}</Text>
          <Text style={[styles.fallbackSub, { color: colors.textMuted }]}>
            {hasCoords
              ? `${latitude!.toFixed(5)}°, ${longitude!.toFixed(5)}°${accuracy !== null ? ` (±${Math.round(accuracy)}m)` : ''}`
              : emptySubtitle}
          </Text>
          {lastUpdated && (
            <Text style={[styles.fallbackMeta, { color: colors.textMuted }]}>
              Updated: {new Date(lastUpdated).toLocaleString()}
            </Text>
          )}
        </View>
      )}

      {/* Coordinate & Accuracy Overlay Pill */}
      {hasCoords && resolvedHtml && (
        <View
          style={[
            styles.coordChip,
            { bottom: isOffline || isStale || errorMessage || webViewError ? 38 : 10 },
          ]}
          pointerEvents="none"
        >
          <Text style={styles.coordChipText} numberOfLines={1}>
            {`${latitude!.toFixed(5)}°, ${longitude!.toFixed(5)}°${accuracy !== null ? ` • ±${Math.round(accuracy)}m` : ''}`}
          </Text>
        </View>
      )}

      {/* Basemap Switcher (Top Left) */}
      <View style={[styles.basemapRow, { backgroundColor: 'rgba(15, 23, 42, 0.85)' }]}>
        {(['street', 'satellite'] as const).map(mode => {
          const active = basemap === mode;
          return (
            <TouchableOpacity
              key={mode}
              testID={`leafmap-basemap-${mode}`}
              style={[styles.basemapPill, active && { backgroundColor: colors.purpleAccent }]}
              onPress={() => {
                setWebViewError(null);
                onBasemapChange(mode);
              }}
            >
              <Text style={[styles.basemapText, active && styles.basemapTextActive]}>
                {mode === 'street' ? 'Street' : 'Satellite'}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Navigation & Zoom Controls (Bottom Right) */}
      <View style={styles.controlsCol}>
        <TouchableOpacity
          testID="leafmap-zoom-in"
          style={styles.ctrlBtn}
          onPress={handleZoomIn}
          accessibilityLabel="Zoom in"
        >
          <Text style={styles.ctrlBtnText}>+</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID="leafmap-zoom-out"
          style={styles.ctrlBtn}
          onPress={handleZoomOut}
          accessibilityLabel="Zoom out"
        >
          <Text style={styles.ctrlBtnText}>-</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID="leafmap-recenter"
          style={styles.ctrlBtn}
          onPress={handleRecenter}
          accessibilityLabel="Recenter map"
        >
          <Icon name="my-location" color="#fff" size={14} />
        </TouchableOpacity>
        {onRefresh && (
          <TouchableOpacity
            testID="leafmap-refresh"
            style={[styles.ctrlBtn, { backgroundColor: colors.purpleAccent }]}
            onPress={() => {
              setWebViewError(null);
              onRefresh();
            }}
            accessibilityLabel="Refresh location"
          >
            <Icon name="refresh" color="#fff" size={14} />
          </TouchableOpacity>
        )}
      </View>

      {/* Loading Overlay */}
      {(isLoading || webViewLoading) && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator size="small" color={colors.cyanAccent} />
          <Text style={styles.loadingText}>Updating Leafmap...</Text>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  webview: {
    flex: 1,
    backgroundColor: '#0b1120',
    opacity: 0.99,
  },
  coordChip: {
    position: 'absolute',
    left: 10,
    bottom: 38,
    zIndex: 18,
    backgroundColor: 'rgba(15, 23, 42, 0.84)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.3)',
  },
  coordChipText: {
    color: '#e2e8f0',
    fontSize: 10,
    fontWeight: '600',
  },
  fallbackBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  fallbackTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 8,
  },
  fallbackSub: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 4,
  },
  fallbackMeta: {
    fontSize: 10,
    marginTop: 4,
  },
  statusBanner: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    right: 54,
    zIndex: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  statusBannerText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
  },
  basemapRow: {
    position: 'absolute',
    top: 10,
    left: 10,
    zIndex: 20,
    flexDirection: 'row',
    borderRadius: 10,
    padding: 3,
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.35)',
  },
  basemapPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 7,
  },
  basemapText: {
    color: '#cbd5e1',
    fontSize: 11,
    fontWeight: '600',
  },
  basemapTextActive: {
    color: '#fff',
    fontWeight: '700',
  },
  controlsCol: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    zIndex: 20,
    gap: 6,
  },
  ctrlBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.35)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  ctrlBtnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 18,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 10,
    right: 10,
    zIndex: 25,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  loadingText: {
    color: '#e2e8f0',
    fontSize: 10,
    fontWeight: '600',
    marginLeft: 6,
  },
});
