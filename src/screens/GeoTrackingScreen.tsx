import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  FlatList,
  StatusBar,
  ActivityIndicator,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAppTheme } from '../contexts/ThemeContext';
import { useLanguage } from '../contexts/LanguageContext';
import { colors } from '../styles/theme';
import { Icon } from '../components/Icon';
import { LeafmapView, LeafmapBasemap } from '../components/LeafmapView';

import { GeolocationRepository } from '../data/repository';
import { locationService, UserLiveLocation } from '../services/LocationService';

const GEO_LEAFMAP_CACHE_KEY = 'aepttas_geo_leafmap_cache';

const haversineMeters = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

interface GeoRequest {
  ip: string;
  threatLevel: 'Safe' | 'Suspicious' | 'High Risk';
  country: string;
  city: string;
  isp: string;
  latency: string;
  timeAgo: string;
  timeCategory: '1H' | '24H' | '7D';
  xPercent: number;
  yPercent: number;
  latitude: string;
  longitude: string;
  rawLat: number;
  rawLon: number;
  timestamp?: string;
  isUserLiveLocation?: boolean;
  accuracy?: number;
  provider?: string;
  isMock?: boolean;
}

interface GeoTrackingScreenProps {
  onBack: () => void;
}

interface NearbyPlace {
  name: string;
  distance: string;
}

const mapBackendRecordToGeoRequest = (rec: any): GeoRequest => {
  const lat = typeof rec.latitude === 'number' ? rec.latitude : parseFloat(rec.latitude) || 0;
  const lon = typeof rec.longitude === 'number' ? rec.longitude : parseFloat(rec.longitude) || 0;

  const xPercent = Math.max(0.08, Math.min(0.92, (lon + 180) / 360));
  const yPercent = Math.max(0.1, Math.min(0.9, (90 - lat) / 180));

  let threatLevel: 'Safe' | 'Suspicious' | 'High Risk' = 'Safe';
  if (rec.is_spoofed && (rec.spoof_confidence === 'high' || rec.is_mock_location)) {
    threatLevel = 'High Risk';
  } else if (rec.is_spoofed || rec.spoof_confidence === 'medium') {
    threatLevel = 'Suspicious';
  }

  return {
    ip: rec.ip || `GPS-${Math.abs(Math.floor(lat * 100)) % 999}`,
    threatLevel,
    country: rec.country || 'Detected Region',
    city: rec.city || 'Live GPS Node',
    isp: rec.provider || rec.isp || 'Mobile Cellular / GPS',
    latency: rec.accuracy ? `±${Math.round(rec.accuracy)}m` : 'GPS',
    timeAgo: rec.timestamp ? new Date(rec.timestamp).toLocaleTimeString() : 'Recorded',
    timeCategory: '1H',
    xPercent,
    yPercent,
    latitude: `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}`,
    longitude: `${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? 'E' : 'W'}`,
    rawLat: lat,
    rawLon: lon,
    timestamp: rec.timestamp || rec.created_at,
    accuracy: rec.accuracy,
    provider: rec.provider,
    isMock: rec.is_mock_location,
  };
};

const getNearbyPlaces = (ip: string, city?: string): NearbyPlace[] => {
  const area = city && !city.includes('Node') && city !== 'Detected City' ? `${city} ` : '';
  return [
    { name: `${area}Medical Center`, distance: '0.8 km' },
    { name: `${area}Police Patrol Post`, distance: '1.2 km' },
    { name: `${area}Civil Safe Haven Hub`, distance: '1.7 km' }
  ];
};


export const GeoTrackingScreen: React.FC<GeoTrackingScreenProps> = ({ onBack }) => {
  const { colors, mode, toggleTheme } = useAppTheme();
  const { t } = useLanguage();
  const styles = React.useMemo(() => getStyles(colors), [colors]);

  const [requestsList, setRequestsList] = useState<GeoRequest[]>([]);
  const [selectedFilter, setSelectedFilter] = useState<'All' | '1H' | '24H' | '7D'>('All');
  const [selectedRequest, setSelectedRequest] = useState<GeoRequest | null>(null);
  const [dynamicNearbyPlaces, setDynamicNearbyPlaces] = useState<NearbyPlace[]>([]);

  // User live location & Leafmap states
  const [isDetectingLocation, setIsDetectingLocation] = useState(false);
  const [locationStatus, setLocationStatus] = useState<string>('Initializing live location detector...');
  const [userLiveLocation, setUserLiveLocation] = useState<UserLiveLocation | null>(null);
  const [basemap, setBasemap] = useState<LeafmapBasemap>('street');
  const [leafmapHtml, setLeafmapHtml] = useState<string | null>(null);
  const [isMapLoading, setIsMapLoading] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [isOfflineMap, setIsOfflineMap] = useState(false);
  const [geoHistory, setGeoHistory] = useState<any[]>([]);
  const isMountedRef = useRef(true);
  const basemapRef = useRef<LeafmapBasemap>('street');
  const geoHistoryRef = useRef<any[]>([]);

  useEffect(() => {
    basemapRef.current = basemap;
  }, [basemap]);

  useEffect(() => {
    geoHistoryRef.current = geoHistory;
  }, [geoHistory]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const renderLeafmap = useCallback(async (liveLoc: UserLiveLocation | null, historyItems: any[], activeBasemap: LeafmapBasemap) => {
    if (!isMountedRef.current) return;
    setIsMapLoading(true);
    setMapError(null);

    const currentPayload = liveLoc
      ? {
          latitude: liveLoc.latitude,
          longitude: liveLoc.longitude,
          accuracy: liveLoc.accuracy,
          timestamp: liveLoc.timestamp,
          provider: liveLoc.provider,
          city: liveLoc.city,
          country: liveLoc.country,
          address: `${liveLoc.latitudeStr}, ${liveLoc.longitudeStr}`,
          is_mock_location: liveLoc.isMock,
          is_spoofed: liveLoc.threatLevel !== 'Safe',
          is_stale: Boolean(liveLoc.isStale),
          label: 'Your Live Device',
        }
      : undefined;

    try {
      const mapRes = await GeolocationRepository.getLeafmapMap({
        basemap: activeBasemap,
        zoom: 15,
        include_history: true,
        current: currentPayload,
        history: historyItems,
      });
      if (!isMountedRef.current) return;
      if (mapRes?.html) {
        setLeafmapHtml(mapRes.html);
        setIsOfflineMap(false);
        AsyncStorage.setItem(
          `${GEO_LEAFMAP_CACHE_KEY}_${activeBasemap}`,
          JSON.stringify({
            html: mapRes.html,
            current: currentPayload || mapRes.current || null,
            history: historyItems,
            savedAt: new Date().toISOString(),
          })
        ).catch(() => {});
      }
    } catch (err: any) {
      if (!isMountedRef.current) return;
      try {
        const cachedRaw = await AsyncStorage.getItem(`${GEO_LEAFMAP_CACHE_KEY}_${activeBasemap}`);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (cached?.html) {
            setLeafmapHtml(cached.html);
            setIsOfflineMap(Boolean(liveLoc?.isStale));
            setMapError(null);
            setIsMapLoading(false);
            return;
          }
        }
      } catch {}
      setLeafmapHtml(null);
      if (liveLoc) {
        // LeafmapView renders client Leaflet GeoJSON directly from live/cached coordinates
        setIsOfflineMap(Boolean(liveLoc.isStale));
        setMapError(null);
      } else {
        setIsOfflineMap(true);
        setMapError('Offline — unable to reach Leafmap server');
      }
    } finally {
      if (isMountedRef.current) {
        setIsMapLoading(false);
      }
    }
  }, []);

  /**
   * Detects the user's real live location (via native GPS or network/IP)
   */
  const detectLiveLocation = useCallback(async (isManual = false) => {
    if (!isMountedRef.current) return;
    setIsDetectingLocation(true);
    setLocationStatus('Acquiring real-time GPS & network coordinates...');

    try {
      const live = await locationService.detectLiveLocation();
      if (!isMountedRef.current) return;
      setUserLiveLocation(live);
      setIsOfflineMap(Boolean(live.isStale));

      const validLon = live.longitude;
      const validLat = live.latitude;
      const xPercent = Math.max(0.08, Math.min(0.92, (validLon + 180) / 360));
      const yPercent = Math.max(0.1, Math.min(0.9, (90 - validLat) / 180));

      const liveRequest: GeoRequest = {
        ip: live.ip,
        threatLevel: live.threatLevel,
        country: live.country,
        city: live.city,
        isp: `${live.isp} (${live.provider})`,
        latency: `±${live.accuracy}m`,
        timeAgo: live.isStale ? `Cached (${new Date(live.timestamp).toLocaleTimeString()})` : 'Live Now',
        timeCategory: '1H',
        xPercent,
        yPercent,
        latitude: live.latitudeStr,
        longitude: live.longitudeStr,
        rawLat: validLat,
        rawLon: validLon,
        timestamp: live.timestamp,
        isUserLiveLocation: true,
        accuracy: live.accuracy,
        provider: live.provider,
        isMock: live.isMock,
      };

      setRequestsList(prev => {
        const withoutUser = prev.filter(r => !r.isUserLiveLocation);
        return [liveRequest, ...withoutUser];
      });

      setSelectedRequest(liveRequest);
      setLocationStatus(
        live.isStale
          ? `Cached Location (${new Date(live.timestamp).toLocaleString()}): ${live.city}, ${live.country}`
          : `Live Location Fix: ${live.city}, ${live.country} (±${live.accuracy}m)`
      );

      renderLeafmap(live, geoHistoryRef.current, basemapRef.current);
    } catch (err: any) {
      console.log('[GeoTrackingScreen] Live location detection notice:', err);
      if (isMountedRef.current) {
        setLocationStatus(err?.message || 'Could not acquire live GPS. Tap Detect Live to retry.');
      }
    } finally {
      if (isMountedRef.current) {
        setIsDetectingLocation(false);
      }
    }
  }, [renderLeafmap]);

  // Initial trigger for live location detection: delayed slightly to allow screen transition
  useEffect(() => {
    const timer = setTimeout(() => {
      if (isMountedRef.current) {
        detectLiveLocation(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [detectLiveLocation]);

  // Fetch backend geolocation history
  useEffect(() => {
    let isMounted = true;
    const fetchGeoData = async () => {
      try {
        const [liveRes, historyRes] = await Promise.allSettled([
          GeolocationRepository.getCurrentLocation(),
          GeolocationRepository.getLocationHistory(),
        ]);

        const fetchedRequests: GeoRequest[] = [];

        if (liveRes.status === 'fulfilled' && liveRes.value?.data) {
          fetchedRequests.push(mapBackendRecordToGeoRequest(liveRes.value.data));
        }

        if (historyRes.status === 'fulfilled' && Array.isArray(historyRes.value) && historyRes.value.length > 0) {
          if (isMounted) {
            setGeoHistory(historyRes.value);
          }
          historyRes.value.forEach((item: any) => {
            fetchedRequests.push(mapBackendRecordToGeoRequest(item));
          });
        }

        if (isMounted && fetchedRequests.length > 0) {
          setRequestsList(prev => {
            const userLive = prev.find(r => r.isUserLiveLocation);
            const others = prev.filter(r => !r.isUserLiveLocation);
            const combined = [...fetchedRequests, ...others];
            return userLive ? [userLive, ...combined] : combined;
          });
        }
      } catch (err) {
        console.log('Using default geolocation data:', err);
      }
    };

    fetchGeoData();
    return () => {
      isMounted = false;
    };
  }, []);

  // Fetch nearby places dynamically for the selected request
  useEffect(() => {
    let isMounted = true;
    if (!selectedRequest) return;

    const lat = selectedRequest.rawLat;
    const lon = selectedRequest.rawLon;

    if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
      GeolocationRepository.getNearbyPlaces({ latitude: lat, longitude: lon, radius_km: 10 })
        .then((places) => {
          if (isMounted && Array.isArray(places) && places.length > 0) {
            setDynamicNearbyPlaces(
              places.map((p: any) => ({
                name: p.place_name || p.name || 'Local Network Node',
                distance: `${p.distance_km || p.distance || 1.5} km`,
              }))
            );
          } else if (isMounted) {
            setDynamicNearbyPlaces(getNearbyPlaces(selectedRequest.ip, selectedRequest.city));
          }
        })
        .catch(() => {
          if (isMounted) {
            setDynamicNearbyPlaces(getNearbyPlaces(selectedRequest.ip, selectedRequest.city));
          }
        });
    } else {
      setDynamicNearbyPlaces(getNearbyPlaces(selectedRequest.ip, selectedRequest.city));
    }


    return () => {
      isMounted = false;
    };
  }, [selectedRequest]);

  // Re-render Leafmap when basemap or history updates
  useEffect(() => {
    if (userLiveLocation || geoHistory.length > 0) {
      renderLeafmap(userLiveLocation, geoHistory, basemap);
    }
  }, [basemap, geoHistory, userLiveLocation, renderLeafmap]);

  // Previous vs current location comparison
  const locationComparison = useMemo(() => {
    if (!userLiveLocation || geoHistory.length === 0) return null;
    const prev = geoHistory.find(h => {
      if (typeof h?.latitude !== 'number' || typeof h?.longitude !== 'number') return false;
      const d = haversineMeters(userLiveLocation.latitude, userLiveLocation.longitude, h.latitude, h.longitude);
      return d > 1 || (h.timestamp && h.timestamp !== userLiveLocation.timestamp);
    });
    if (!prev) return null;
    const distMeters = Math.round(
      haversineMeters(userLiveLocation.latitude, userLiveLocation.longitude, prev.latitude, prev.longitude)
    );
    const distLabel = distMeters >= 1000 ? `${(distMeters / 1000).toFixed(2)} km` : `${distMeters} m`;
    return {
      previousLat: prev.latitude,
      previousLon: prev.longitude,
      previousTimestamp: prev.timestamp || prev.created_at,
      distanceLabel: distLabel,
    };
  }, [userLiveLocation, geoHistory]);

  const filteredRequests = requestsList.filter(req => {
    if (req.isUserLiveLocation) return true; // Always show user live location
    if (selectedFilter === 'All') return true;
    if (selectedFilter === '1H') return req.timeCategory === '1H';
    if (selectedFilter === '24H') return req.timeCategory === '1H' || req.timeCategory === '24H';
    if (selectedFilter === '7D') return true;
    return true;
  });

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={colors.background} />
      <View style={styles.contentWrapper}>

      {/* 1. TOP HEADER APP BAR WITH BACK & DETECT BUTTON */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={onBack}>
          <Icon name="arrow-back" color={colors.text} size={20} />
        </TouchableOpacity>
        <View style={styles.headerTitleContainer}>
          <Text style={styles.headerTitle}>{t('Live Geo Tracking')}</Text>
          <Text style={styles.headerSubtitle}>{t('Real-time GPS & network threat map')}</Text>
        </View>
        <TouchableOpacity
          style={[styles.detectBtn, isDetectingLocation && styles.detectBtnActive]}
          onPress={() => detectLiveLocation(true)}
          disabled={isDetectingLocation}
        >
          {isDetectingLocation ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <View style={styles.detectBtnInner}>
              <Icon name="my-location" color="#fff" size={13} />
              <Text style={styles.detectBtnText}>{t('Detect Live')}</Text>
            </View>
          )}
        </TouchableOpacity>
      </View>

      {/* 2. USER LIVE LOCATION STATUS BANNER */}
      <View style={[styles.liveStatusCard, userLiveLocation?.isMock && styles.liveStatusCardWarning]}>
        <View style={styles.liveStatusHeader}>
          <View style={styles.liveStatusTitleRow}>
            <View style={[styles.liveBeaconDot, { backgroundColor: isDetectingLocation ? colors.orangeWarning : colors.cyanAccent }]} />
            <Text style={styles.liveStatusTitle}>
              {isDetectingLocation ? t('DETECTING LIVE LOCATION...') : userLiveLocation ? t('YOUR LIVE LOCATION') : t('LOCATION TRACKER')}
            </Text>
          </View>
          {userLiveLocation && (
            <View style={[styles.accuracyBadge, { backgroundColor: colors.cyanAccent + '22' }]}>
              <Text style={[styles.accuracyBadgeText, { color: colors.cyanAccent }]}>
                {userLiveLocation.provider} • ±{userLiveLocation.accuracy}m
              </Text>
            </View>
          )}
        </View>

        <Text style={styles.livePlaceText}>
          {userLiveLocation
            ? `${userLiveLocation.city}, ${userLiveLocation.region ? userLiveLocation.region + ', ' : ''}${userLiveLocation.country}`
            : locationStatus}
        </Text>

        {userLiveLocation && (
          <View style={styles.liveMetaRow}>
            <View style={styles.liveMetaCol}>
              <Icon name="location-on" color={colors.purpleAccent} size={12} />
              <Text style={styles.liveMetaText}>
                {userLiveLocation.latitudeStr}, {userLiveLocation.longitudeStr}
              </Text>
            </View>
            <View style={[
              styles.spoofStatusPill,
              { backgroundColor: userLiveLocation.isMock ? colors.redDanger + '25' : colors.greenSuccess + '25' }
            ]}>
              <Icon
                name={userLiveLocation.isMock ? 'warning' : 'verified-user'}
                color={userLiveLocation.isMock ? colors.redDanger : colors.greenSuccess}
                size={11}
              />
              <Text style={[
                styles.spoofStatusText,
                { color: userLiveLocation.isMock ? colors.redDanger : colors.greenSuccess }
              ]}>
                {userLiveLocation.isMock ? t('Mock GPS Detected') : t('Authentic GPS Fix')}
              </Text>
            </View>
          </View>
        )}
      </View>

      {/* 3. TIME RANGE FILTER BUTTONS */}
      <View style={styles.filterRow}>
        {(['1H', '24H', '7D', 'All'] as const).map(filter => {
          const isActive = selectedFilter === filter;
          return (
            <TouchableOpacity
              key={filter}
              style={[styles.filterBtn, isActive && styles.filterBtnActive]}
              onPress={() => {
                setSelectedFilter(filter);
                const matching = requestsList.filter(req => {
                  if (req.isUserLiveLocation) return true;
                  if (filter === 'All') return true;
                  if (filter === '1H') return req.timeCategory === '1H';
                  if (filter === '24H') return req.timeCategory === '1H' || req.timeCategory === '24H';
                  if (filter === '7D') return true;
                  return true;
                });
                if (matching.length > 0) {
                  setSelectedRequest(matching[0]);
                }
              }}
            >
              <Text style={[styles.filterBtnText, isActive && styles.filterBtnTextActive]}>
                {filter}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* 4. INTERACTIVE LEAFMAP GEOSPATIAL MAP */}
      <View style={styles.leafmapWrapper}>
        <LeafmapView
          html={leafmapHtml}
          isLoading={isMapLoading || isDetectingLocation}
          errorMessage={mapError}
          isOffline={isOfflineMap}
          isStale={Boolean(userLiveLocation?.isStale)}
          lastUpdated={userLiveLocation?.timestamp || null}
          latitude={userLiveLocation?.latitude ?? selectedRequest?.rawLat ?? null}
          longitude={userLiveLocation?.longitude ?? selectedRequest?.rawLon ?? null}
          accuracy={userLiveLocation?.accuracy ?? selectedRequest?.accuracy ?? null}
          basemap={basemap}
          onBasemapChange={setBasemap}
          onRefresh={() => detectLiveLocation(true)}
          height={235}
          emptyTitle="Leafmap Geospatial Tracker"
          emptySubtitle={locationStatus}
          history={geoHistory}
          previous={
            locationComparison
              ? {
                  latitude: locationComparison.previousLat,
                  longitude: locationComparison.previousLon,
                  timestamp: locationComparison.previousTimestamp,
                }
              : null
          }
          markerLabel="Your Live Device"
        />
      </View>

      {/* Previous vs Current Location Comparison Strip */}
      {locationComparison && (
        <View style={[styles.comparisonCard, { backgroundColor: colors.cardBackground, borderColor: colors.border }]}>
          <Icon name="my-location" color={colors.orangeWarning} size={14} />
          <View style={{ flex: 1, marginLeft: 8 }}>
            <Text style={[styles.comparisonTitle, { color: colors.text }]}>
              Movement Delta: {locationComparison.distanceLabel} from previous fix
            </Text>
            <Text style={[styles.comparisonSub, { color: colors.textMuted }]}>
              Previous: {locationComparison.previousLat.toFixed(4)}°, {locationComparison.previousLon.toFixed(4)}°
              {locationComparison.previousTimestamp ? ` • ${new Date(locationComparison.previousTimestamp).toLocaleTimeString()}` : ''}
            </Text>
          </View>
        </View>
      )}

      {/* 5. LOCATION / IP DETAILS PANEL */}
      {selectedRequest && (
        <View
          style={[
            styles.detailsCard,
            selectedRequest.isUserLiveLocation
              ? { borderColor: colors.cyanAccent + '70', backgroundColor: colors.cardBackground }
              : selectedRequest.threatLevel === 'High Risk' && { borderColor: colors.redDanger + '55' },
          ]}
        >
          <View style={styles.detailsHeader}>
            <View style={styles.ipRow}>
              <Icon
                name={selectedRequest.isUserLiveLocation ? 'my-location' : 'dns'}
                color={selectedRequest.isUserLiveLocation ? colors.cyanAccent : colors.cyanAccent}
                size={18}
              />
              <Text style={styles.ipText}>
                {selectedRequest.isUserLiveLocation ? t('Your Live Device') : selectedRequest.ip}
              </Text>
            </View>

            {/* Badge */}
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: selectedRequest.isUserLiveLocation
                    ? colors.cyanAccent + '25'
                    : selectedRequest.threatLevel === 'High Risk'
                    ? colors.redDanger + '26'
                    : selectedRequest.threatLevel === 'Suspicious'
                    ? colors.orangeWarning + '26'
                    : colors.greenSuccess + '26',
                  borderColor: selectedRequest.isUserLiveLocation
                    ? colors.cyanAccent
                    : selectedRequest.threatLevel === 'High Risk'
                    ? colors.redDanger
                    : selectedRequest.threatLevel === 'Suspicious'
                    ? colors.orangeWarning
                    : colors.greenSuccess,
                },
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  {
                    color: selectedRequest.isUserLiveLocation
                      ? colors.cyanAccent
                      : selectedRequest.threatLevel === 'High Risk'
                      ? colors.redDanger
                      : selectedRequest.threatLevel === 'Suspicious'
                      ? colors.orangeWarning
                      : colors.greenSuccess,
                  },
                ]}
              >
                {selectedRequest.isUserLiveLocation ? 'LIVE FIX' : selectedRequest.threatLevel.toUpperCase()}
              </Text>
            </View>
          </View>

          <View style={styles.cardDivider} />

          <View style={styles.detailsGrid}>
            <View style={styles.gridColumn}>
              <Text style={styles.detailsLabel}>{t('LOCATION')}</Text>
              <View style={styles.locationRow}>
                <Icon name="globe" color={colors.textMuted} size={13} />
                <Text style={styles.detailsValue}>
                  {selectedRequest.city}, {selectedRequest.country}
                </Text>
              </View>
            </View>
            <View style={styles.gridColumn}>
              <Text style={styles.detailsLabel}>
                {selectedRequest.isUserLiveLocation ? t('NETWORK / PROVIDER') : t('ORGANIZATION')}
              </Text>
              <Text style={styles.detailsValue} numberOfLines={1}>
                {selectedRequest.isp}
              </Text>
            </View>
          </View>

          <View style={[styles.detailsGrid, { marginTop: 12 }]}>
            <View style={styles.gridColumn}>
              <Text style={styles.detailsLabel}>
                {selectedRequest.isUserLiveLocation ? t('ACCURACY / LATENCY') : t('LATENCY')}
              </Text>
              <View style={styles.latencyRow}>
                <Icon name="speed" color={colors.greenSuccess} size={13} />
                <Text style={styles.detailsValue}>
                  {selectedRequest.accuracy ? `±${selectedRequest.accuracy}m (${selectedRequest.latency})` : selectedRequest.latency}
                </Text>
              </View>
            </View>
            <View style={styles.gridColumn}>
              <Text style={styles.detailsLabel}>
                {selectedRequest.isUserLiveLocation ? t('SECURITY AUDIT') : t('TIME DETECTED')}
              </Text>
              <View style={styles.timeRow}>
                <Icon
                  name={selectedRequest.isUserLiveLocation ? 'verified-user' : 'clock'}
                  color={selectedRequest.isMock ? colors.redDanger : colors.textMuted}
                  size={13}
                />
                <Text style={[styles.detailsValue, selectedRequest.isMock && { color: colors.redDanger }]}>
                  {selectedRequest.isUserLiveLocation
                    ? (selectedRequest.isMock ? t('Mock GPS Alert') : t('Verified Authentic'))
                    : selectedRequest.timeAgo}
                </Text>
              </View>
            </View>
          </View>

          <View style={[styles.detailsGrid, { marginTop: 12 }]}>
            <View style={styles.gridColumn}>
              <Text style={styles.detailsLabel}>{t('LATITUDE')}</Text>
              <View style={styles.locationRow}>
                <Icon name="location-on" color={colors.purpleAccent} size={13} />
                <Text style={styles.detailsValue}>{selectedRequest.latitude}</Text>
              </View>
            </View>
            <View style={styles.gridColumn}>
              <Text style={styles.detailsLabel}>{t('LONGITUDE')}</Text>
              <View style={styles.locationRow}>
                <Icon name="location-on" color={colors.purpleAccent} size={13} />
                <Text style={styles.detailsValue}>{selectedRequest.longitude}</Text>
              </View>
            </View>
          </View>

          {/* Nearby Network Places List */}
          <View style={styles.cardDivider} />
          <Text style={styles.detailsLabel}>
            {selectedRequest.isUserLiveLocation ? 'NEARBY EMERGENCY & NETWORK HUBS' : 'NEARBY NETWORK PLACES'}
          </Text>
          <View style={styles.nearbyContainer}>
            {(dynamicNearbyPlaces.length > 0 ? dynamicNearbyPlaces : getNearbyPlaces(selectedRequest.ip)).map((place, idx) => (
              <View key={idx} style={styles.nearbyPlaceRow}>
                <View style={styles.nearbyPlaceLeft}>
                  <Icon name="location-on" color={colors.purpleAccent} size={14} />
                  <Text style={styles.nearbyPlaceName}>{place.name}</Text>
                </View>
                <Text style={styles.nearbyPlaceDistance}>{place.distance}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* 6. API REQUESTS SCROLLING LIST */}
      <Text style={styles.listTitle}>Tracked Geolocation Points ({filteredRequests.length})</Text>

      <FlatList
        data={filteredRequests}
        keyExtractor={(item, index) => `${item.ip}-${item.isUserLiveLocation ? 'user' : index}`}
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) => {
          const isSelected = selectedRequest?.ip === item.ip;
          const alertColor = item.isUserLiveLocation
            ? colors.cyanAccent
            : item.threatLevel === 'High Risk'
            ? colors.redDanger
            : item.threatLevel === 'Suspicious'
            ? colors.orangeWarning
            : colors.greenSuccess;

          return (
            <TouchableOpacity
              style={[
                styles.logItem,
                isSelected ? styles.logItemActive : styles.logItemInactive,
                item.isUserLiveLocation && styles.logItemUser,
              ]}
              onPress={() => setSelectedRequest(item)}
            >
              <View style={[styles.logIndicator, { backgroundColor: alertColor }]} />
              <View style={styles.logTexts}>
                <View style={styles.logIpRow}>
                  <Text style={[styles.logIp, item.isUserLiveLocation && { color: colors.cyanAccent }]}>
                    {item.isUserLiveLocation ? t('Your Live Location') : item.ip}
                  </Text>
                  {item.isUserLiveLocation && (
                    <View style={styles.liveTag}>
                      <Text style={styles.liveTagText}>{t('YOU')}</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.logSub}>
                  {item.city}, {item.country}
                </Text>
              </View>
              <View style={styles.logRightCol}>
                <Text style={styles.logTime}>{item.timeAgo}</Text>
                <Text style={styles.logLatency}>
                  {item.isUserLiveLocation && item.accuracy ? `±${item.accuracy}m` : item.latency}
                </Text>
              </View>
            </TouchableOpacity>
          );
        }}
      />
      </View>
    </View>
  );
};

const getStyles = (colors: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  contentWrapper: {
    flex: 1,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.cardBackground,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitleContainer: {
    flex: 1,
    marginLeft: 14,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: 'bold',
  },
  headerSubtitle: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  detectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.purpleAccent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
  },
  detectBtnActive: {
    opacity: 0.8,
  },
  detectBtnInner: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  detectBtnText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
    marginLeft: 5,
  },
  liveStatusCard: {
    backgroundColor: colors.cardBackground,
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 6,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cyanAccent + '40',
  },
  liveStatusCardWarning: {
    borderColor: colors.redDanger + '60',
  },
  liveStatusHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  liveStatusTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  liveBeaconDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 6,
  },
  liveStatusTitle: {
    color: colors.cyanAccent,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  accuracyBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  accuracyBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  livePlaceText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 4,
  },
  liveMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 6,
  },
  liveMetaCol: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  liveMetaText: {
    color: colors.textMuted,
    fontSize: 11,
    marginLeft: 4,
  },
  spoofStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  spoofStatusText: {
    fontSize: 10,
    fontWeight: '700',
    marginLeft: 3,
  },
  filterRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 6,
    justifyContent: 'space-between',
  },
  filterBtn: {
    flex: 0.23,
    height: 34,
    borderRadius: 8,
    backgroundColor: colors.cardBackground,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterBtnActive: {
    backgroundColor: colors.purpleAccent,
    borderColor: 'transparent',
  },
  filterBtnText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: 'bold',
  },
  filterBtnTextActive: {
    color: '#fff',
  },
  leafmapWrapper: {
    marginHorizontal: 16,
    marginTop: 6,
    marginBottom: 8,
  },
  comparisonCard: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  comparisonTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  comparisonSub: {
    fontSize: 10,
    marginTop: 2,
  },
  mapContainer: {
    width: 320,
    height: 220,
    alignSelf: 'center',
    marginTop: 6,
    marginBottom: 8,
    borderRadius: 20,
    backgroundColor: colors.cardBackground,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    position: 'relative',
  },
  markerContainer: {
    position: 'absolute',
    width: 30,
    height: 30,
    justifyContent: 'center',
    alignItems: 'center',
  },
  markerAnchor: {
    width: 20,
    height: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pulsingRing: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
  },
  markerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  markerDotSelected: {
    borderWidth: 1.5,
    borderColor: colors.text,
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  userPinLabel: {
    position: 'absolute',
    top: -14,
    backgroundColor: colors.cyanAccent,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  userPinLabelText: {
    color: '#000',
    fontSize: 8,
    fontWeight: '900',
  },
  liveTrackingText: {
    position: 'absolute',
    top: 10,
    left: 10,
    fontSize: 9,
    fontWeight: 'bold',
    color: colors.greenSuccess,
    opacity: 0.9,
  },
  gridCoordsText: {
    position: 'absolute',
    bottom: 8,
    right: 10,
    fontSize: 9,
    color: colors.textMuted,
    opacity: 0.7,
  },
  detailsCard: {
    backgroundColor: colors.cardBackground,
    marginHorizontal: 16,
    marginVertical: 4,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
  },
  detailsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ipRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  ipText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: 'bold',
    marginLeft: 8,
  },
  badge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: 'bold',
  },
  cardDivider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 10,
  },
  detailsGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  gridColumn: {
    flex: 1,
  },
  detailsLabel: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: '600',
    marginBottom: 3,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  latencyRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  detailsValue: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '500',
    marginLeft: 4,
  },
  listTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: 'bold',
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 6,
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  logItem: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    marginBottom: 6,
  },
  logItemActive: {
    backgroundColor: colors.cardBackground + '80',
    borderColor: colors.purpleAccent,
  },
  logItemInactive: {
    backgroundColor: colors.cardBackground,
    borderColor: colors.border,
  },
  logItemUser: {
    borderColor: colors.cyanAccent + '60',
    backgroundColor: colors.cardBackground,
  },
  logIndicator: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  logTexts: {
    flex: 1,
    marginLeft: 10,
  },
  logIpRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  logIp: {
    color: colors.text,
    fontSize: 13,
    fontWeight: 'bold',
  },
  liveTag: {
    backgroundColor: colors.cyanAccent,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    marginLeft: 6,
  },
  liveTagText: {
    color: '#000',
    fontSize: 8,
    fontWeight: '900',
  },
  logSub: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  logRightCol: {
    alignItems: 'flex-end',
  },
  logTime: {
    color: colors.textMuted,
    fontSize: 10,
  },
  logLatency: {
    color: colors.greenSuccess,
    fontSize: 10,
    fontWeight: '500',
    marginTop: 2,
  },
  nearbyContainer: {
    marginTop: 4,
  },
  nearbyPlaceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 3,
  },
  nearbyPlaceLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  nearbyPlaceName: {
    color: colors.text,
    fontSize: 11,
    marginLeft: 6,
  },
  nearbyPlaceDistance: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '500',
  },
});
