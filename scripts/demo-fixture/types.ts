/**
 * Type-only bridge to the core package. Nothing here exists at runtime.
 */
import type { components } from '../../packages/core/src/api/schema';
import type { Profile } from '../../packages/core/src/profile';

export type Session = components['schemas']['Session'];
export type Event = components['schemas']['Event'];
export type Speaker = components['schemas']['Speaker'];
export type SessionTime = components['schemas']['SessionTime'];
export type SeatAvailability = components['schemas']['SeatAvailability'];
export type { Profile };

export type FixtureMode = 'bootstrap' | 'anonymized';

export type FixtureMeta = {
  dummyData: true;
  notice: string;
  generator: string;
  mode: FixtureMode;
  seed: number;
  snapshotDate: string | null;
  generatedAt: string;
};

export type CatalogDocument = {
  meta: FixtureMeta;
  event: Event;
  sessions: Session[];
};

export type Persona = {
  id: string;
  name: string;
  headline: string;
  resumeText: string;
  hotelId: string;
  days: string[];
  anchors: string[];
  profile: Profile;
};

/** Tag arrays on a Session, in the order they are written to the fixture. */
export const TAG_FIELDS = [
  'tracks',
  'topics',
  'services',
  'roles',
  'areasOfInterest',
  'industries',
  'segments',
  'features',
  'customerPersonas',
  'experiences',
  'additionalActivities',
  'focusAreas',
] as const;

export type TagField = (typeof TAG_FIELDS)[number];
