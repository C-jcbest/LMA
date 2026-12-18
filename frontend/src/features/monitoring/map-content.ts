import { validCoordinates } from './coordinates';
import type { StationEvidence } from './investigation';
import type { MapStation, ReferenceStation } from './StationMap';
import { statusColorToken } from './status';
import { horizontalChange, seriesDuration } from './timeline';

export interface MapContent {
  stations: MapStation[];
  references: ReferenceStation[];
}

const referenceStationsOf = (stations: readonly StationEvidence[]): ReferenceStation[] => {
  const evidenceIds = new Set(stations.map((station) => station.uuid ?? station.id));
  const references = new Map<string, ReferenceStation>();
  for (const station of stations) {
    const candidates = [
      ...station.series.flatMap((item) => item.data.location?.group_stations ?? []),
      ...station.site.flatMap((item) => item.data.group_stations),
    ];
    for (const candidate of candidates) {
      if (!candidate.station_uuid || evidenceIds.has(candidate.station_uuid) || references.has(candidate.station_uuid)
          || !validCoordinates(candidate)) {
        continue;
      }
      references.set(candidate.station_uuid, {
        id: candidate.station_uuid,
        name: candidate.station_name,
        stationType: candidate.station_type ?? null,
        latitude: candidate.latitude,
        longitude: candidate.longitude,
      });
    }
  }
  return [...references.values()];
};

export const mapContentOf = (
  stations: readonly StationEvidence[],
  conclusionsByStation: ReadonlyMap<string, { status: string; reason: string }>,
): MapContent => {
  const located = stations.filter((station) => station.coordinates);
  if (located.length === 0) {
    return { stations: [], references: [] };
  }
  const mapStations = located.map((station) => {
    const longest = [...station.series].sort((a, b) => seriesDuration(b.data) - seriesDuration(a.data))[0];
    const horizontal = longest ? horizontalChange(longest.data) : null;
    const conclusion = conclusionsByStation.get(station.id);
    return {
      id: station.id,
      name: station.name,
      stationType: station.stationType ?? null,
      latitude: station.coordinates!.latitude,
      longitude: station.coordinates!.longitude,
      northMillimeters: horizontal?.north ?? null,
      eastMillimeters: horizontal?.east ?? null,
      period: horizontal?.period,
      status: conclusion?.status ?? null,
      reason: conclusion?.reason ?? null,
      colorToken: statusColorToken(conclusion?.status),
    };
  });
  return { stations: mapStations, references: referenceStationsOf(located) };
};
