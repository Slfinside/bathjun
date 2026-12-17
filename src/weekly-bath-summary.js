import { bathCalendar, shiftDay } from "./bath-calendar.js";
import { slotDate } from "./domain.js";

const weekdays = [0, 1, 2, 3, 4, 5, 6];
const dayOfWeek = day => new Date(day + "T12:00:00Z").getUTCDay();
const sunday = day => shiftDay(day, -dayOfWeek(day));
const bad = message => { throw Object.assign(new Error(message), { status: 400 }); };

export function createWeeklyBathSummary({ db, now, scheduleForDay, nightDeadline }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bath_summary_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, excluded_days TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bath_summary_membership (
      member_id INTEGER NOT NULL REFERENCES members(id), first_day TEXT NOT NULL, last_day TEXT,
      PRIMARY KEY(member_id, first_day)
    );
    INSERT OR IGNORE INTO bath_summary_settings VALUES(1,1,'[5,6]');
  `);
  const earliestDraw = db.prepare(`SELECT MIN(d.day) AS day FROM draws d
    WHERE EXISTS (SELECT 1 FROM json_each(d.order_json) WHERE value=?)`);
  const insertPeriod = db.prepare(`INSERT INTO bath_summary_membership VALUES(?,?,?)
    ON CONFLICT(member_id,first_day) DO UPDATE SET last_day=excluded.last_day`);
  const currentDay = () => bathCalendar(now()).today;
  const membership = db.prepare("SELECT 1 FROM bath_summary_membership WHERE member_id=? LIMIT 1");
  for (const member of db.prepare("SELECT id,active FROM members").all()) {
    if (membership.get(member.id)) continue;
    const firstDay = earliestDraw.get(member.id).day;
    if (member.active || firstDay) insertPeriod.run(member.id, firstDay ?? currentDay(), member.active ? null : currentDay());
  }

  function recordMembership(memberId, isActive) {
    const period = db.prepare("SELECT first_day FROM bath_summary_membership WHERE member_id=? AND last_day IS NULL").get(memberId);
    if (isActive && !period) insertPeriod.run(memberId, currentDay(), null);
    if (!isActive && period) db.prepare("UPDATE bath_summary_membership SET last_day=? WHERE member_id=? AND first_day=?")
      .run(currentDay(), memberId, period.first_day);
  }

  function preferences() {
    const row = db.prepare("SELECT enabled,excluded_days FROM bath_summary_settings WHERE id=1").get();
    return { enabled: row.enabled === 1, excludedDays: JSON.parse(row.excluded_days) };
  }

  function save(value) {
    const days = value?.excludedDays;
    if (typeof value?.enabled !== "boolean" || !Array.isArray(days) ||
        days.length > 7 || days.some(day => !weekdays.includes(day)) || new Set(days).size !== days.length)
      bad("「先週のまとめ」の設定を確認してください。");
    db.prepare("UPDATE bath_summary_settings SET enabled=?,excluded_days=? WHERE id=1")
      .run(value.enabled ? 1 : 0, JSON.stringify([...days].sort((a, b) => a - b)));
    return preferences();
  }

  function latestWeek() {
    const week = sunday(currentDay()), previous = shiftDay(week, -7), saturday = shiftDay(week, -1);
    return now() >= slotDate(saturday, 1440 + nightDeadline(saturday)) ? previous : shiftDay(previous, -7);
  }

  function get(week = null) {
    const latest = latestWeek();
    week ??= latest;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || !Number.isFinite(Date.parse(week + "T12:00:00Z")) ||
        dayOfWeek(week) !== 0 || shiftDay(week, 0) !== week || week > latest)
      bad("集計済みの週を選んでください。");
    const settings = preferences(), last = shiftDay(week, 6);
    const participants = db.prepare(`SELECT p.member_id AS memberId,p.first_day AS firstDay,p.last_day AS lastDay,m.name
      FROM bath_summary_membership p JOIN members m ON m.id=p.member_id
      WHERE p.first_day<=? AND (p.last_day IS NULL OR p.last_day>=?) ORDER BY p.member_id`).all(last, week);
    const bookings = db.prepare(`SELECT day,member_id,start FROM bookings WHERE day BETWEEN ? AND ?
      UNION ALL SELECT day,member_id,CAST(json_extract(old_booking_json,'$.start') AS INTEGER)
      FROM rebooking_history WHERE day BETWEEN ? AND ?`).all(week, last, week, last);
    const reports = db.prepare(`SELECT day,member_id,start FROM bath_completions WHERE day BETWEEN ? AND ?
      UNION ALL SELECT day,member_id,start FROM unreserved_baths WHERE day BETWEEN ? AND ?`).all(week, last, week, last);
    const dates = weekdays.map(offset => shiftDay(week, offset));
    const rows = [], totals = new Map();
    for (const day of dates) {
      if (settings.excludedDays.includes(dayOfWeek(day))) continue;
      const morning = scheduleForDay(day).morningStart ?? nightDeadline(day);
      for (const person of participants.filter(person => person.firstDay <= day && (!person.lastDay || day <= person.lastDay))) {
        const booked = bookings.filter(row => row.day === day && row.member_id === person.memberId);
        const reported = reports.filter(row => row.day === day && row.member_id === person.memberId);
        const morningBath = [...booked, ...reported].some(row => row.start !== null && row.start >= 1440 + morning);
        if (!totals.has(person.memberId)) totals.set(person.memberId, { memberId: person.memberId, name: person.name, count: 0 });
        if (reported.length && !morningBath) continue;
        rows.push({ day, memberId: person.memberId, name: person.name, booking: booked.length > 0,
          reported: reported.length > 0, morning: morningBath });
        totals.get(person.memberId).count++;
      }
    }
    return { ...settings, week, lastDay: last, latest, rows: settings.enabled ? rows : [],
      totals: settings.enabled ? [...totals.values()] : [] };
  }

  return { preferences, save, get, recordMembership };
}
