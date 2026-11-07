import type { components } from './schema';

type S = components['schemas'];

export type Event = S['Event'];
export type Session = S['Session'];
export type SessionTime = S['SessionTime'];
export type SeatAvailability = S['SeatAvailability'];
export type Schedule = S['Schedule'];
export type PersonalTime = S['PersonalTime'];
export type PersonalTimeInput = S['PersonalTimeInput'];
export type BulkResult = S['BulkResult'];
export type BulkFailure = S['BulkFailure'];
export type BulkFailureCode = S['BulkFailureCode'];
export type ListSessionsResponse = S['ListSessionsResponseContent'];

export const REINVENT_EVENT_ID = 'reinvent2026';
