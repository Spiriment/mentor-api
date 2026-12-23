/**
 * Mentor mentee limits (mentor_profiles.menteeCapacity).
 *
 * A mentor's "active mentees" are accepted mentorships whose mentee account still exists.
 * No limit set (null/undefined) means the mentor is never full. 0 means not taking anyone.
 */

/** Error code the app looks for to offer "Raise your limit" */
export const MENTOR_AT_CAPACITY = 'MENTOR_AT_CAPACITY';
/** Error code when a mentee asks a mentor who is full */
export const MENTOR_NOT_ACCEPTING = 'MENTOR_NOT_ACCEPTING';

/** Largest limit a mentor can set, so a typo can't mean "unlimited" by accident */
export const MAX_MENTEE_CAPACITY = 100;

export const isMentorFull = (capacity: number | null | undefined, activeMentees: number): boolean =>
  capacity !== null && capacity !== undefined && activeMentees >= capacity;

/** Fields added to every mentor shown to mentees */
export const capacityFields = (capacity: number | null | undefined, activeMentees: number) => ({
  activeMenteeCount: activeMentees,
  acceptingMentees: !isMentorFull(capacity, activeMentees),
});

/** Available mentors first, keeping the existing order within each group */
export const availableFirst = <T>(items: T[], isFull: (item: T) => boolean): T[] => {
  const open: T[] = [];
  const full: T[] = [];
  for (const item of items) (isFull(item) ? full : open).push(item);
  return [...open, ...full];
};

/** A valid new limit: a whole number from 1 to MAX_MENTEE_CAPACITY, or null if invalid */
export const parseMenteeCapacity = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_MENTEE_CAPACITY) return null;
  return n;
};

export const atCapacityMessage = (capacity: number) =>
  `You're at your limit of ${capacity} ${capacity === 1 ? 'mentee' : 'mentees'}. Raise your limit in your profile to accept this request.`;

export const notAcceptingMessage = (mentorFirstName?: string | null) =>
  `${(mentorFirstName || '').trim() || 'This mentor'} isn't taking new mentees right now. Please choose another mentor.`;
