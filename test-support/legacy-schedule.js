import { createApp as createApplication } from "../src/app.js";
import { japanTime as calendar, validateSlot as validate } from "../src/domain.js";
import { DEFAULT_SCHEDULE as currentSchedule } from "../src/server-settings.js";

export const DEFAULT_SCHEDULE = Object.freeze({
  ...currentSchedule, morningStart: null, priorityBookings: false, bookingCutoff: 420, bathStart: 420, bathEnd: 1860,
});
export const createApp = options => createApplication({ initialSchedule: DEFAULT_SCHEDULE, ...options });
export const japanTime = (now, schedule = DEFAULT_SCHEDULE) => calendar(now, schedule);
export const validateSlot = (start, duration, schedule = DEFAULT_SCHEDULE) => validate(start, duration, schedule);
