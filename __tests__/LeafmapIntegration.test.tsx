import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LeafmapView } from '../src/components/LeafmapView';
import { ThemeProvider } from '../src/contexts/ThemeContext';
import { locationService } from '../src/services/LocationService';
import { GeolocationRepository } from '../src/data/repository';
import { ParentalRepository } from '../src/data/parentalRepository';
import { Storage } from '../src/utils/storage';
import { buildClientLeafmapHtml } from '../src/utils/leafmapFallback';
import { GeoTrackingScreen } from '../src/screens/GeoTrackingScreen';

describe('LeafmapView & Geospatial Integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('renders map controls, basemap toggle, and offline/stale metadata', async () => {
    const onBasemapChange = jest.fn();
    const onRefresh = jest.fn();

    let tree: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ThemeProvider>
          <LeafmapView
            html="<html><body><div id='map'></div></body></html>"
            basemap="street"
            onBasemapChange={onBasemapChange}
            onRefresh={onRefresh}
            latitude={19.082}
            longitude={72.881}
            accuracy={10}
            isStale={true}
            lastUpdated="2026-12-08T08:00:00Z"
          />
        </ThemeProvider>
      );
    });

    const satBtn = tree!.root.findByProps({ testID: 'leafmap-basemap-satellite' });
    await ReactTestRenderer.act(async () => {
      satBtn.props.onPress();
    });
    expect(onBasemapChange).toHaveBeenCalledWith('satellite');

    const refreshBtn = tree!.root.findByProps({ testID: 'leafmap-refresh' });
    await ReactTestRenderer.act(async () => {
      refreshBtn.props.onPress();
    });
    expect(onRefresh).toHaveBeenCalled();

    const texts = tree!.root
      .findAllByType(require('react-native').Text)
      .map(n => n.props.children)
      .flat()
      .join(' ');
    expect(texts).toContain('Stale Location');
  });

  test('renders fallback coordinates when offline without HTML', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ThemeProvider>
          <LeafmapView
            html={null}
            basemap="street"
            onBasemapChange={jest.fn()}
            latitude={28.6139}
            longitude={77.209}
            accuracy={15}
            isOffline={true}
            lastUpdated="2026-12-08T08:00:00Z"
          />
        </ThemeProvider>
      );
    });

    const texts = tree!.root
      .findAllByType(require('react-native').Text)
      .map(n => n.props.children)
      .flat()
      .join(' ');
    expect(texts).toContain('28.61390');
    expect(texts).toContain('77.20900');
    expect(texts).toContain('±15m');
    expect(texts).toContain('Offline');
  });

  test('LocationService caches authentic coordinates and refuses hardcoded fallback', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(
      JSON.stringify({
        latitude: 19.076,
        longitude: 72.8777,
        accuracy: 12,
        timestamp: '2026-12-08T08:15:00.000Z',
        city: 'Mumbai',
        country: 'India',
      })
    );

    const cached = await locationService.getCachedLastKnownLocation();
    expect(cached).not.toBeNull();
    expect(cached?.latitude).toBe(19.076);
    expect(cached?.longitude).toBe(72.8777);
    expect(cached?.isStale).toBe(true);
    expect(cached?.source).toBe('cached');

    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(null);
    const empty = await locationService.getCachedLastKnownLocation();
    expect(empty).toBeNull();
  });

  test('GeolocationRepository fetches GeoJSON and Leafmap HTML payloads', async () => {
    const fetchMock = (globalThis as any).fetch as jest.Mock;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'success', geojson: { type: 'FeatureCollection', features: [] } }),
    } as any);
    const geojsonRes = await GeolocationRepository.getGeoJson({ limit: 25 });
    expect(geojsonRes.geojson.type).toBe('FeatureCollection');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/geolocation/geojson?limit=25'),
      expect.any(Object)
    );

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'success', basemap: 'satellite', html: '<div>leafmap</div>', geojson: {} }),
    } as any);
    const mapRes = await GeolocationRepository.getLeafmapMap({ basemap: 'satellite', zoom: 16 });
    expect(mapRes.basemap).toBe('satellite');
    expect(mapRes.html).toContain('leafmap');
  });

  test('ParentalRepository includes parent auth headers on location, history, GeoJSON, and Leafmap requests', async () => {
    jest.spyOn(Storage, 'getAuthToken').mockResolvedValue('jwt-parent-token');
    jest.spyOn(Storage, 'getUserProfile').mockResolvedValue({ user_id: 42, email: 'parent@example.com' } as any);

    const fetchMock = (globalThis as any).fetch as jest.Mock;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'success', child_id: 'child_1', history: [], geojson: { type: 'FeatureCollection', features: [] }, html: '<div/>' }),
    } as any);

    await ParentalRepository.getLiveLocation('child_1');
    await ParentalRepository.getChildLocationHistory('child_1', 20);
    await ParentalRepository.getChildLocationGeoJson('child_1', 150);
    await ParentalRepository.getChildLeafmapMap('child_1', { basemap: 'street', zoom: 15 });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const call of fetchMock.mock.calls) {
      const headers = (call[1] as any).headers;
      expect(headers.Authorization).toBe('Bearer jwt-parent-token');
      expect(headers['X-Parent-Id']).toBe('42');
      expect(headers['X-Parent-Email']).toBe('parent@example.com');
    }
  });

  test('buildClientLeafmapHtml generates interactive GeoJSON map HTML without hardcoded coordinates', () => {
    expect(buildClientLeafmapHtml({ latitude: 0, longitude: 0, basemap: 'street' })).toBeNull();
    const html = buildClientLeafmapHtml({
      latitude: 13.0827,
      longitude: 80.2707,
      accuracy: 12,
      basemap: 'satellite',
      geofenceRadius: 150,
      markerLabel: 'Test Child',
      history: [{ latitude: 13.081, longitude: 80.27, timestamp: '2026-12-08T07:55:00Z' }],
    });
    expect(html).not.toBeNull();
    expect(html).toContain('leaflet');
    expect(html).toContain('13.0827');
    expect(html).toContain('aepttasMap');
  });

  test('GeoTrackingScreen renders safely without throwing on mount', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ThemeProvider>
          <GeoTrackingScreen onBack={jest.fn()} />
        </ThemeProvider>
      );
    });
    const texts = tree!.root
      .findAllByType(require('react-native').Text)
      .map(n => n.props.children)
      .flat()
      .join(' ');
    expect(texts).toContain('Live Geo Tracking');
    await ReactTestRenderer.act(async () => {
      tree!.unmount();
    });
  });
});
