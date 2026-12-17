import { randomBytes } from "node:crypto";
import { slotDate, validateSlot } from "./domain.js";

export function createPriorityBookings({ db, now, scheduleForDay, rewards, notifications,
  autoWishes, reservationOrder, overlapsAdjacentDay }) {
  if (!db.prepare("PRAGMA table_info(wishes)").all().some(column => column.name === "reservation_requested"))
    db.exec("ALTER TABLE wishes ADD COLUMN reservation_requested INTEGER NOT NULL DEFAULT 0 CHECK(reservation_requested IN (0,1))");

  const overlaps = db.prepare(`SELECT * FROM active_booking_slots
    WHERE day=? AND member_id!=? AND start<? AND start+duration>?`);
  const removeBooking = db.prepare("DELETE FROM bookings WHERE day=? AND member_id=?");
  const removeWish = db.prepare("DELETE FROM wishes WHERE day=? AND member_id=?");
  const saveRequest = db.prepare(`INSERT INTO wishes
    (day,member_id,start,duration,note,revision,ticket,displaced,automatic,reservation_requested)
    VALUES(?,?,?,?,?,?,?,?,?,1) ON CONFLICT(day,member_id) DO UPDATE SET
    start=excluded.start,duration=excluded.duration,note=excluded.note,revision=excluded.revision,
    ticket=excluded.ticket,displaced=excluded.displaced,automatic=excluded.automatic,reservation_requested=1`);
  const saveBooking = db.prepare(`INSERT INTO bookings
    (day,member_id,start,duration,note,no_negotiation,revision,ticket,ticket_extension,automatic,auto_confirmed,auto_revision)
    VALUES(?,?,?,?,?,0,?,?,?,?,?,?) ON CONFLICT(day,member_id) DO UPDATE SET
    start=excluded.start,duration=excluded.duration,note=excluded.note,no_negotiation=0,
    revision=excluded.revision,ticket=excluded.ticket,ticket_extension=excluded.ticket_extension,
    automatic=excluded.automatic,auto_confirmed=excluded.auto_confirmed,auto_revision=excluded.auto_revision`);
  const pending = db.prepare(`SELECT w.* FROM wishes w JOIN members m ON m.id=w.member_id
    WHERE w.day=? AND m.active=1 AND w.start IS NOT NULL`);
  const markAttempt = db.prepare("INSERT OR IGNORE INTO wish_start_attempts VALUES(?,?,?,?)");
  const attempted = db.prepare("SELECT 1 FROM wish_start_attempts WHERE revision=?");
  const active = db.prepare("SELECT 1 FROM members WHERE id=? AND active=1");
  const updateFailed = db.prepare("UPDATE wishes SET reservation_requested=1 WHERE revision=?");
  const id = () => randomBytes(16).toString("hex");

  function confirm(request, order, { existing, automatic = false, canDisplace = true, beforeSave } = {}) {
    const { day, member_id: member, start, duration, note, ticket } = request;
    const rank = order.indexOf(member);
    if (rank < 0 || overlapsAdjacentDay(day, start, duration)) return false;
    const conflicts = overlaps.all(day, member, start + duration, start);
    const minimumLead = rewards.settings().skipNoticeMinutes;
    if (conflicts.some(other => {
      const otherRank = order.indexOf(other.member_id);
      const protectedTime = slotDate(day, other.start).getTime() - now().getTime() <= minimumLead * 60000;
      return !canDisplace || protectedTime || other.ticket === "guard" ||
        (ticket !== "skip" && (otherRank < 0 || otherRank <= rank));
    })) return false;
    const applied = rewards.commitTicket(day, member, ticket, existing);
    for (const other of conflicts) {
      const revision = id();
      const ordinaryDuration = Math.min(other.duration, scheduleForDay(day).maxDuration);
      saveRequest.run(day, other.member_id, other.start, ordinaryDuration,
        other.note, revision, null, 1, other.automatic);
      removeBooking.run(day, other.member_id);
      notifications.record({ ...other, revision }, "wishUnconfirmed");
    }
    const revision = id();
    beforeSave?.(revision);
    saveBooking.run(day, member, start, duration, note, revision, applied.kind, applied.extension,
      request.automatic ?? 0, automatic ? 1 : 0, automatic ? request.revision : null);
    removeWish.run(day, member);
    if (automatic) notifications.record(request, "wishConfirmed");
    return true;
  }

  function submit(request, options) {
    request.revision = id();
    return rewards.transaction(() => {
      const order = reservationOrder(request.day);
      if (order.length && confirm(request, order, options)) return "confirmed";
      if (options.existing || options.beforeSave) return "conflict";
      const previous = db.prepare("SELECT * FROM wishes WHERE day=? AND member_id=?").get(request.day, request.member_id);
      if (previous?.reservation_requested && previous.start === request.start && previous.duration === request.duration &&
          previous.note === request.note && previous.ticket === request.ticket)
        return order.length ? "failed" : "pending";
      saveRequest.run(request.day, request.member_id, request.start, request.duration, request.note,
        request.revision, request.ticket ?? null, 0, 0);
      if (order.length) notifications.record(request, "wishUnconfirmed");
      return order.length ? "failed" : "pending";
    });
  }

  function settle(day) {
    const order = reservationOrder(day);
    if (!order.length || slotDate(day, scheduleForDay(day).bathEnd) <= now()) return;
    rewards.transaction(() => {
      for (const member of order) autoWishes.apply(day, member);
      const rank = new Map(order.map((member, index) => [member, index]));
      for (const row of pending.all(day).filter(row => rank.has(row.member_id))
        .sort((a, b) => rank.get(a.member_id) - rank.get(b.member_id))) {
        const start = slotDate(day, row.start), started = start <= now();
        if (slotDate(day, row.start + row.duration) <= now()) continue;
        const requested = !!(row.reservation_requested || row.displaced || row.automatic);
        if ((!requested && !started) || (started && attempted.get(row.revision))) continue;
        if (started) markAttempt.run(row.revision, day, row.member_id, now().toISOString());
        if (!rewards.settings().itemsEnabled) row.ticket = null;
        let allowed;
        try {
          allowed = validateSlot(row.start, row.duration, rewards.bookingRule(day, row.member_id, row.ticket));
          if (allowed) rewards.checkTicketSlot(day, row.ticket, row.start, row.duration);
        } catch (error) {
          if (!error.status) throw error;
          allowed = false;
        }
        if (allowed && confirm(row, order, { automatic: true, canDisplace: !started })) continue;
        if (requested) updateFailed.run(row.revision);
        notifications.record(row, "wishUnconfirmed");
      }
    });
  }

  const readyAutomatic = day => reservationOrder(day).some(member => active.get(member) && autoWishes.ready(day, member));
  return { submit, settle, readyAutomatic };
}
