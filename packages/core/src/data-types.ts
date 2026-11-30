/**
 * Shapes of the committed data files under /data. These are our own data layers:
 * the Events API has no coordinates, hotels, transit or logistics.
 */

export type LngLat = [lng: number, lat: number];

/** Where a fact came from. Anything not `official` is shown with an "estimate" marker. */
export type Provenance = {
  source: 'official' | 'prior-year' | 'assumption' | 'osm' | 'computed';
  sourceUrl?: string;
  /** ISO date the fact was last checked. */
  asOf: string;
  note?: string;
};

// ---------------------------------------------------------------------------
// data/campus.geo.json
// ---------------------------------------------------------------------------

export type PropertyRole =
  /** Session venue with no sleeping rooms (Caesars Forum). */
  | 'venue'
  /** Session venue that is also a campus hotel (and a shuttle stop). */
  | 'venue-hotel'
  /** Sleeping-room-only campus hotel (no shuttle). */
  | 'hotel';

export type PropertyProps = {
  kind: 'property';
  /** Stable kebab-case id, e.g. "venetian", "caesars-forum", "park-mgm". */
  id: string;
  name: string;
  /** Other spellings seen in the catalog or official pages, e.g. "The Venetian Resort". */
  aliases: string[];
  /** Number on the official 2026 campus map (1–20). */
  officialNumber: number;
  role: PropertyRole;
  shuttleStop: boolean;
  /** Routing point: convention/session entrance for venues, main lobby for hotels. */
  hub: LngLat;
  /** Nearest monorail station id, if within a reasonable walk. */
  nearestMonorailStationId?: string;
  /** Where meals are served inside the property, when known. Empty until published. */
  mealArea: string;
  provenance: Provenance;
};

export type PlaceProps = {
  kind: 'place';
  id: string;
  name: string;
  /** e.g. airport terminal, re:Play grounds, meeting spot. */
  category: 'airport' | 'event-grounds' | 'meeting-spot' | 'other';
  /** Owning property for meeting spots. */
  propertyId?: string;
  note?: string;
  provenance: Provenance;
};

export type CampusFeature =
  | GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon, PropertyProps>
  | GeoJSON.Feature<GeoJSON.Point, PlaceProps>;

export type CampusCollection = GeoJSON.FeatureCollection<
  GeoJSON.Polygon | GeoJSON.MultiPolygon | GeoJSON.Point,
  PropertyProps | PlaceProps
> & {
  metadata: { attribution: string; asOf: string; description: string };
};

// ---------------------------------------------------------------------------
// data/transit/*.geo.json
// ---------------------------------------------------------------------------

export type TransitLineProps = {
  kind: 'line';
  id: string;
  mode: 'monorail' | 'shuttle';
  name: string;
  color: string;
  provenance: Provenance;
};

export type TransitStopProps = {
  kind: 'stop';
  id: string;
  lineId: string;
  mode: 'monorail' | 'shuttle';
  name: string;
  /** Campus properties this stop reasonably serves on foot. */
  servesPropertyIds: string[];
  /** Order along the line (monorail), for ride-time estimates. */
  sequence?: number;
  provenance: Provenance;
};

export type TransitCollection = GeoJSON.FeatureCollection<
  GeoJSON.LineString | GeoJSON.MultiLineString | GeoJSON.Point,
  TransitLineProps | TransitStopProps
> & {
  metadata: { attribution: string; asOf: string; description: string };
};

// ---------------------------------------------------------------------------
// data/logistics-2026.json
// ---------------------------------------------------------------------------

/** Local wall-clock window on a conference date, in the event timezone. */
export type LocalWindow = {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24h */
  start: string;
  /** HH:MM, 24h. "24:00"-style values are not used; after-midnight ends use nextDay. */
  end: string;
  nextDay?: boolean;
};

export type ProgramBlock = LocalWindow & {
  id: string;
  kind: 'badge-pickup' | 'keynote' | 'expo' | 'reception' | 'party' | 'kickoff' | 'help-desk' | 'sessions';
  title: string;
  /** Property ids or place ids where this happens. */
  locations: string[];
  virtual?: boolean;
  provenance: Provenance;
};

export type MealWindow = LocalWindow & {
  meal: 'breakfast' | 'lunch' | 'snacks';
  /** Property ids serving this meal in this window. */
  venues: string[];
  provenance: Provenance;
};

export type ServiceWindow = LocalWindow & {
  /** Limited service: only these place ids are served (e.g. Sunday's three venues). Default: every stop. */
  stops?: string[];
  provenance: Provenance;
};

export type Logistics = {
  eventId: string;
  timezone: string;
  program: ProgramBlock[];
  meals: MealWindow[];
  shuttle: {
    /** Minutes between departures (assumed continuous service). */
    headwayMin: number;
    /** Minutes to board/alight and walk to the curb at each end. */
    boardingMin: number;
    windows: ServiceWindow[];
    /** re:Play service windows (shuttle to/from the party grounds). */
    replayWindows: ServiceWindow[];
    provenance: Provenance;
  };
  monorail: {
    freeWithBadge: boolean;
    headwayMin: number;
    /** Minutes of ride per station hop. */
    minutesPerHop: number;
    /** Operating hours by weekday (0=Sun … 6=Sat), local time. */
    hours: Record<string, { open: string; close: string; closeNextDay: boolean }>;
    provenance: Provenance;
  };
  walking: {
    /** Pace on casino floors and sidewalks, km/h. */
    speedKmh: number;
    /** Multiplier over straight-line distance for Strip walking. */
    detourFactor: number;
    stepsPerKm: number;
    provenance: Provenance;
  };
  /** Pairs that are walkable indoors (no outdoor exposure). */
  indoorConnectors: Array<{ from: string; to: string; minutes: number; note: string; provenance: Provenance }>;
  /** Pairs AWS treats as walkable (no shuttle between them). */
  walkablePairs: Array<[string, string]>;
  /**
   * Reserved seats: `releaseMin` minutes before the start an empty one goes to the walk-up line;
   * `arriveMin` is how early the plan has you seated, so there is room to spare.
   */
  reservedSeating?: { releaseMin: number; arriveMin: number; provenance: Provenance };
};

// ---------------------------------------------------------------------------
// data/formats.json
// ---------------------------------------------------------------------------

export type FormatInfo = {
  /** Session `type` string as it appears in the catalog. */
  type: string;
  /** Usually recorded and posted afterwards (lower in-person value). */
  recorded: boolean;
  /** 0–1 weight on attending in person. */
  inPersonValue: number;
  handsOn: boolean;
  /** Extra minutes to arrive early, by seat band. */
  queueBufferMin: { default: number; walkUp: number; veryLimited: number };
  provenance: Provenance;
};

/** A routed path between two places: its real length and its line, from the first place to the second. */
export type RoutedPath = { km: number; coordinates: LngLat[] };

/**
 * data/paths.json: walking and driving paths between campus places, built from OpenStreetMap by
 * scripts/geodata/build-paths.mjs. Keys are "a|b" with the ids sorted; coordinates run from a to b.
 */
export type PathsData = { metadata: Record<string, string>; walk: Record<string, RoutedPath>; drive: Record<string, RoutedPath> };
