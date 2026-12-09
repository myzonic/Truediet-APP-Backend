import { db } from "../db/index.js";
import { appointment, content, notificationLog, preference, pushToken, registration } from "../db/schema.js";
import { and, eq, gte, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";

/**
 * Push delivery through Expo's push service.
 *
 * Responsibilities, in order:
 *   1. respect the member's notification preferences
 *   2. pick only active device tokens
 *   3. deduplicate repeated events
 *   4. send in Expo's maximum batch size, retrying only temporary failures
 *   5. read tickets, then receipts, and deactivate dead tokens
 *
 * Nothing here logs a token, an email or a message body.
 */

export type PushCategory =
  | "messages"
  | "appointments"
  | "webinars"
  | "content"
  | "tracking"
  | "media"
  | "security";

/** Preference key that gates each category. */
const CATEGORY_SETTING: Record<PushCategory, string> = {
  messages: "messages",
  appointments: "appointments",
  webinars: "webinars",
  content: "content",
  tracking: "tracking",
  media: "media",
  security: "security",
};

/**
 * Security notices cannot be switched off: a member who disabled every other
 * category still needs to hear about a password change on their account.
 */
const ALWAYS_ON: PushCategory[] = ["security"];

const DEFAULTS: Record<string, boolean> = {
  push: true,
  messages: true,
  appointments: true,
  webinars: true,
  content: false,
  tracking: false,
  media: false,
  security: true,
};

/** Android channel per category; must match the channels the app creates. */
const CATEGORY_CHANNEL: Record<PushCategory, string> = {
  messages: "messages",
  appointments: "appointments",
  webinars: "content",
  content: "content",
  tracking: "tracking",
  media: "content",
  security: "security",
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_RECEIPT_URL = "https://exp.host/--/api/v2/push/getReceipts";
const BATCH_SIZE = 100;
const MAX_RETRIES = 3;

/**
 * Name of the Android small icon drawable shipped in the app
 * (res/drawable-<density>/ic_truediet_notification.png).
 */
const ANDROID_NOTIFICATION_ICON = "ic_truediet_notification";

export interface PushInput {
  category: PushCategory;
  title: string;
  body: string;
  /** Navigation payload; must never contain health details. */
  data?: Record<string, unknown>;
  /** Same key for the same event means "deliver once". */
  dedupeKey?: string;
}

export interface PushResult {
  sent: number;
  failed: number;
  skipped?: "no_tokens" | "preference" | "duplicate";
  /** Expo error codes, e.g. InvalidCredentials, DeviceNotRegistered. */
  errors?: string[];
  /** HTTP status when Expo rejected the whole batch. */
  httpStatus?: number;
}

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound: "default";
  channelId: string;
  priority: "high";
  ttl?: number;
  /** Android notification accent colour (True Diet teal). */
  color?: string;
  /**
   * Android small icon. It must match a drawable resource in the app
   * (res/drawable-<density>/ic_truediet_notification.png), which is a
   * white-on-transparent silhouette of the True Diet mark - Android renders
   * status-bar icons as flat shapes, so the colourful launcher icon cannot be
   * used here.
   */
  icon?: string;
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (process.env.EXPO_ACCESS_TOKEN) {
    headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  }
  return headers;
}

/**
 * True when the member allows this category. Missing rows or missing keys fall
 * back to the documented default, so a member who never opened Settings still
 * receives the notifications that are on by default.
 */
export async function allowsCategory(userId: string, category: PushCategory): Promise<boolean> {
  if (ALWAYS_ON.includes(category)) return true;

  const row = await db.query.preference.findFirst({
    where: eq(preference.userId, userId),
  });
  const settings: Record<string, boolean> = { ...DEFAULTS, ...(row?.notifications || {}) };

  // The master switch wins over every category.
  if (settings.push === false) return false;
  return settings[CATEGORY_SETTING[category]] !== false;
}

async function deactivateTokens(tokens: string[], reason: string): Promise<void> {
  if (!tokens.length) return;
  await db
    .update(pushToken)
    .set({ isActive: false, lastError: reason, updatedAt: new Date() })
    .where(inArray(pushToken.token, tokens));
}

async function postExpo(
  url: string,
  payload: unknown
): Promise<{ ok: boolean; status: number; json: any }> {
  let lastStatus = 0;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      lastStatus = response.status;
      const json = await response.json().catch(() => null);
      // Expo returns 429 with a Retry-After header, and 5xx for transient
      // trouble. Anything else is final.
      if (response.ok) return { ok: true, status: response.status, json };
      if (response.status !== 429 && response.status < 500) {
        return { ok: false, status: response.status, json };
      }
    } catch {
      lastStatus = 0;
    }
    if (attempt < MAX_RETRIES) {
      // 0.5s, 1s, 2s - short enough to finish inside a request, long enough to
      // ride out a blip.
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
    }
  }
  return { ok: false, status: lastStatus, json: null };
}

/**
 * Sends one notification to every active device of a member.
 *
 * Never throws: a push failure must not fail the action that triggered it.
 */
export async function sendPushToUser(userId: string, input: PushInput): Promise<PushResult> {
  try {
    if (!(await allowsCategory(userId, input.category))) {
      return { sent: 0, failed: 0, skipped: "preference" };
    }

    const rows = await db
      .select({ token: pushToken.token })
      .from(pushToken)
      .where(and(eq(pushToken.userId, userId), eq(pushToken.isActive, true)))
      .limit(25);

    if (!rows.length) return { sent: 0, failed: 0, skipped: "no_tokens" };

    // Dedupe: the unique index on (user_id, dedupe_key) makes a repeated event
    // fail here instead of reaching the phone twice.
    let logId: string | undefined;
    try {
      const [row] = await db
        .insert(notificationLog)
        .values({
          userId,
          category: input.category,
          title: input.title,
          body: input.body,
          data: input.data,
          dedupeKey: input.dedupeKey,
        })
        .returning({ id: notificationLog.id });
      logId = row?.id;
    } catch {
      return { sent: 0, failed: 0, skipped: "duplicate" };
    }

    const channelId = CATEGORY_CHANNEL[input.category];
    let sent = 0;
    let failed = 0;
    const invalid: string[] = [];
    const deliveredTokens: string[] = [];
    const tickets: Array<{ token: string; ticketId?: string }> = [];
    const errors: string[] = [];
    let httpStatus: number | undefined;

    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const chunk = rows.slice(i, i + BATCH_SIZE);
      const messages: ExpoPushMessage[] = chunk.map((row) => ({
        to: row.token,
        title: input.title,
        body: input.body,
        data: { ...(input.data || {}), category: input.category },
        sound: "default",
        channelId,
        priority: "high",
        ttl: 60 * 60 * 24,
        color: "#054B70",
        icon: ANDROID_NOTIFICATION_ICON,
      }));

      const result = await postExpo(EXPO_PUSH_URL, messages);
      if (!result.ok) {
        httpStatus = result.status;
        failed += messages.length;
        errors.push(`http_${result.status}`);
        await db
          .update(pushToken)
          .set({ lastError: `send_${result.status}`, updatedAt: new Date() })
          .where(inArray(pushToken.token, messages.map((m) => m.to)));
        continue;
      }

      const ticketList: any[] = Array.isArray(result.json?.data) ? result.json.data : [];
      messages.forEach((message, index) => {
        const ticket = ticketList[index];
        if (ticket?.status === "ok") {
          sent += 1;
          deliveredTokens.push(message.to);
          if (ticket.id) tickets.push({ token: message.to, ticketId: ticket.id });
          return;
        }
        failed += 1;
        const errorCode = ticket?.details?.error;
        if (errorCode) errors.push(String(errorCode));
        // DeviceNotRegistered / InvalidCredentials never recover on their own.
        if (errorCode === "DeviceNotRegistered" || errorCode === "InvalidCredentials") {
          invalid.push(message.to);
        } else {
          db.update(pushToken)
            .set({ lastError: String(errorCode || "unknown"), updatedAt: new Date() })
            .where(eq(pushToken.token, message.to))
            .catch(() => undefined);
        }
      });
    }

    if (invalid.length) await deactivateTokens(invalid, "DeviceNotRegistered");
    if (deliveredTokens.length) {
      await db
        .update(pushToken)
        .set({ lastSuccessAt: new Date(), lastError: null, updatedAt: new Date() })
        .where(inArray(pushToken.token, deliveredTokens));
    }

    if (logId) {
      // Only mark deliveries if some tokens were successfully sent.
      // If sent === 0, keep the row retryable (do not overwrite deliveries/tickets
      // so the sweep can later reset the dedupe key for a retry).
      if (sent > 0) {
        await db
          .update(notificationLog)
          .set({ deliveries: sent, tickets: tickets.length ? tickets : null })
          .where(eq(notificationLog.id, logId));
      }
      // Receipts are the only proof of delivery. Checking shortly after the
      // send catches the common "app was uninstalled" case without waiting for
      // the next maintenance sweep.
      if (tickets.length) setTimeout(() => void checkReceipts(logId!), 20_000).unref?.();
    }

    return { sent, failed, errors: errors.length ? errors : undefined, httpStatus };
  } catch {
    return { sent: 0, failed: 0 };
  }
}

/**
 * Fetches receipts for one log row and deactivates tokens Expo reports as
 * unregistered. Receipts are anonymous: they say nothing about the member.
 */
export async function checkReceipts(logId: string): Promise<void> {
  try {
    const row = await db.query.notificationLog.findFirst({
      where: eq(notificationLog.id, logId),
    });
    if (!row || !row.tickets?.length || row.receiptCheckedAt) return;

    const ids = row.tickets.map((t) => t.ticketId).filter(Boolean) as string[];
    if (!ids.length) return;

    const result = await postExpo(EXPO_RECEIPT_URL, { ids });
    if (!result.ok) return;

    const data = result.json?.data || {};
    const dead: string[] = [];
    for (const ticket of row.tickets) {
      const receipt = data[ticket.ticketId as string];
      if (receipt?.status === "error" && receipt?.details?.error === "DeviceNotRegistered") {
        dead.push(ticket.token);
      }
    }
    if (dead.length) await deactivateTokens(dead, "DeviceNotRegistered");

    await db
      .update(notificationLog)
      .set({ receiptCheckedAt: new Date() })
      .where(eq(notificationLog.id, logId));
  } catch {
    // A receipt check is best-effort; the sweep will retry.
  }
}

/** Sweeps log rows whose receipts were never fetched (for example after a deploy). */
export async function sweepPendingReceipts(): Promise<void> {
  const cutoff = new Date(Date.now() - 60_000);

  // 1. Rows with tickets that were never checked - re-check receipts.
  const pendingRows = await db
    .select({ id: notificationLog.id })
    .from(notificationLog)
    .where(
      and(
        isNull(notificationLog.receiptCheckedAt),
        isNotNull(notificationLog.tickets),
        lt(notificationLog.createdAt, cutoff)
      )
    )
    .limit(100);

  for (const row of pendingRows) await checkReceipts(row.id);

  // 2. Rows where sent === 0 and no tickets exist (push provider returned failure).
  //    These are retryable: reset the dedupe key so the same reminder can be
  //    sent again on the next worker cycle.  Do not mark them as permanently
  //    failed until after a second sweep window has elapsed.
  const retryRows = await db
    .select({ id: notificationLog.id })
    .from(notificationLog)
    .where(
      and(
        isNull(notificationLog.receiptCheckedAt),
        isNull(notificationLog.tickets),
        eq(notificationLog.deliveries, 0),
        lt(notificationLog.createdAt, cutoff)
      )
    )
    .limit(100);

  for (const row of retryRows) {
    // Reset the dedupe key to null so sendPushToUser can retry this reminder.
    // Keep the original dedupeKey data so we can re-emit the same reminder.
    await db
      .update(notificationLog)
      .set({
        dedupeKey: null,
        tickets: null,
        deliveries: 0,
        receiptCheckedAt: null,
      })
      .where(eq(notificationLog.id, row.id));
  }
}

/** Starts the periodic receipt sweep. Called once from the server entry point. */
export function startPushReceiptWorker(): void {
  const timer = setInterval(() => {
    sweepPendingReceipts().catch(() => undefined);
    sendAppointmentReminders().catch(() => undefined);
    sendWebinarReminders().catch(() => undefined);
  }, 5 * 60 * 1000);
  // Do not hold the process open just for this.
  timer.unref?.();
}

/**
 * Reminds members about confirmed visits happening roughly 24 hours from now.
 *
 * Runs on the same five-minute interval as the receipt sweep, so no extra
 * scheduler or paid cron service is needed. The dedupe key includes the date,
 * so a reminder is sent once per visit even though the sweep keeps running.
 */
export async function sendAppointmentReminders(): Promise<void> {
  const from = new Date(Date.now() + 23 * 60 * 60 * 1000);
  const to = new Date(Date.now() + 24.5 * 60 * 60 * 1000);

  const upcoming = await db
    .select({
      id: appointment.id,
      userId: appointment.userId,
      slot: appointment.slot,
      isoStart: appointment.isoStart,
    })
    .from(appointment)
    .where(
      and(
        eq(appointment.status, "confirmed"),
        gte(appointment.isoStart, from),
        lte(appointment.isoStart, to)
      )
    )
    .limit(200);

  for (const row of upcoming) {
    const day = row.isoStart ? new Date(row.isoStart).toISOString().slice(0, 10) : "unknown";
    await sendPushToUser(row.userId, {
      category: "appointments",
      title: "Appointment tomorrow",
      body: `Your nutrition visit is coming up: ${row.slot}.`,
      data: { type: "appointment", appointmentId: row.id, screen: "AppointmentDetail" },
      dedupeKey: `appointment-reminder:${row.id}:${day}`,
    });
  }
}

/**
 * Sends webinar/class reminders for confirmed registrations whose content
 * starts roughly 24 hours from now. Runs on the same five-minute interval as
 * the appointment receipt sweep, so no extra scheduler or paid cron service is
 * needed. The dedupe key includes the date, so a reminder is sent once per
 * webinar even though the sweep keeps running.
 */
export async function sendWebinarReminders(): Promise<void> {
  // Query content items that are webinars/classes and have a scheduled start.
  const webinars = await db
    .select({
      id: content.id,
      slug: content.slug,
      title: content.title,
      startsAt: content.startsAt,
    })
    .from(content)
    .where(
      and(
        eq(content.type, "webinar"),
        // only consider content that has a scheduled start time
        isNotNull(content.startsAt)
      )
    )
    .limit(200);

  for (const item of webinars) {
    if (!item.startsAt) continue;

    const day = new Date(item.startsAt).toISOString().slice(0, 10);
    const from = new Date(Date.now() + 23 * 60 * 60 * 1000);
    const to = new Date(Date.now() + 24.5 * 60 * 60 * 1000);

    if (new Date(item.startsAt).getTime() < from.getTime() ||
        new Date(item.startsAt).getTime() > to.getTime()) {
      continue;
    }

    // Check preferences for this user - we need to find registrations for
    // this content and then check their webinar notification preference.
    // We'll query registrations for this content, then for each registrant,
    // check their preference.
    const registrations = await db
      .select({ userId: registration.userId })
      .from(registration)
      .where(eq(registration.contentId, item.id));

    for (const reg of registrations) {
      // Respect the member's webinar notification preference (and the master
      // push switch) through the same helper every other push uses.
      if (!(await allowsCategory(reg.userId, "webinars"))) continue;

      await sendPushToUser(reg.userId, {
        category: "webinars",
        title: `Reminder: ${item.title}`,
        body: `Starting today: ${item.title}.`,
        data: {
          type: "webinar-reminder",
          contentId: item.id,
          screen: "WebinarDetail",
          slug: item.slug,
        },
        dedupeKey: `webinar-reminder:${item.id}:${day}`,
      });
    }
  }
}

/** The screen and params a published content item should open when tapped. */
export interface ContentNotificationTarget {
  screen: string;
  params: Record<string, unknown>;
}

/**
 * Maps a content row to the mobile route that renders it, with the params that
 * route expects. Kept in step with `routeForType` in routes/content.ts and the
 * screens' own param names.
 */
export function contentNotificationTarget(item: {
  slug: string;
  type: string;
  title: string;
  subtitle: string;
  listenUrl?: string | null;
  mediaUrl?: string | null;
}): ContentNotificationTarget {
  switch (item.type) {
    case "resource":
      return { screen: "ResourceDetail", params: { slug: item.slug, title: item.title } };
    case "recipe":
      return {
        screen: "RecipeDetail",
        params: { recipeId: item.slug.replace(/^recipe-/, ""), title: item.title },
      };
    case "myth":
      return {
        screen: "MythDetail",
        params: { mythId: item.slug.replace(/^myth-/, ""), claim: item.title },
      };
    case "podcast":
      return {
        screen: "PodcastDetail",
        params: { title: item.title, meta: item.subtitle, listenUrl: item.listenUrl ?? undefined },
      };
    case "webinar":
    case "class":
      return {
        screen: "WebinarDetail",
        params: {
          title: item.title,
          meta: item.subtitle,
          live: item.slug.startsWith("webinar-"),
          mediaUrl: item.mediaUrl ?? undefined,
        },
      };
    case "topic":
      return { screen: "Topic", params: { title: item.title } };
    case "article":
    default:
      return { screen: "Article", params: { articleId: item.slug, title: item.title } };
  }
}

export interface AnnounceableContent {
  id: string;
  slug: string;
  type: string;
  title: string;
  subtitle: string;
  listenUrl?: string | null;
  mediaUrl?: string | null;
}

/**
 * Announces one newly published content item to every member who has an active
 * device and has left the "content" category switched on.
 *
 * Delivery is deduplicated per (member, item) through the notification log, so
 * a restart or a repeated seed can never deliver the same announcement twice.
 * Never throws: an announcement must not fail the seed that triggered it.
 */
export async function announceNewContent(item: AnnounceableContent): Promise<PushResult[]> {
  const results: PushResult[] = [];
  try {
    const recipients = await db
      .selectDistinct({ userId: pushToken.userId })
      .from(pushToken)
      .where(eq(pushToken.isActive, true));

    const target = contentNotificationTarget(item);
    for (const { userId } of recipients) {
      results.push(
        await sendPushToUser(userId, {
          category: "content",
          title: "New in the True Diet library",
          body: item.title,
          data: { type: "content", screen: target.screen, params: target.params },
          dedupeKey: `content-published:${item.id}`,
        })
      );
    }
  } catch {
    // Best-effort broadcast.
  }
  return results;
}
