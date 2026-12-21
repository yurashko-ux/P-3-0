// WhatsApp-бот, етап 2: заявка на запис у 3 кроки — послуга → фото (можна пропустити) → бажаний день і час.
// Це заявка, а не запис у журнал: після підтвердження клієнтом адміни отримують її в Telegram (з фото)
// і самі підтверджують час. Стан діалогу — у KV на 24 години (поки відкрите вікно відповіді WhatsApp).
// Фото — окремим списком у KV (lpush атомарний): альбом приходить кількома вебхуками одночасно, і спільний JSON стану їх би губив.
// Відправка повідомлень передається через BookingIO, щоб сценарій можна було прогнати локально без Meta/Telegram.

import { kvRead, kvWrite } from "@/lib/kv";

export const BOOKING_STATE_PREFIX = "whatsapp:booking:";
export const BOOKING_REQUESTS_KEY = "whatsapp:booking-requests";
const photosKey = (waId: string) => `${BOOKING_STATE_PREFIX}${waId}:photos`;
const STATE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_PHOTOS = 4;
const DAYS_AHEAD = 10; // список WhatsApp — до 10 рядків
// Салон працює 10:00–20:00 щодня (листівка, грудень 2026) — початок візиту 10:00–19:00.
const TIMES = ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00"];

/** Фраза з кнопок сайту: «Hi! I'd like to book AirTouch.» */
const BOOK_PHRASE_RE = /\bi'?d like to book\b/i;

export const BUTTON_BOOK = "book";
export const BUTTON_ADMIN = "admin";
const BUTTON_PICK_TIME = "bk:time";
const BUTTON_CONFIRM = "bk:confirm";
const BUTTON_SKIP_PHOTO = "bk:skip";
// Кілька послуг: список WhatsApp дозволяє обрати лише один рядок, тож після кожного вибору — «додати ще» або «далі»
const BUTTON_ADD_SERVICE = "bk:add";
const BUTTON_SERVICES_DONE = "bk:next";
/** Кілька послуг зберігаємо одним рядком через « + » (так їх бачать Telegram, журнал і підтвердження). */
export const SERVICE_SEPARATOR = " + ";
const MAX_SERVICES = 3;
const servicesOf = (state: BookingState | null) => (state?.service ? state.service.split(SERVICE_SEPARATOR) : []);
// Кнопка не відкриває камеру (WhatsApp не дозволяє) — у відповідь бот показує, де камера в полі вводу
const BUTTON_TAKE_PHOTO = "bk:photo";

// Мають збігатися з послугами на сайті (homebeauty-colour/src/data/booking.mjs).
export const BOOKING_SERVICES = [
  { id: "airtouch", label: "AirTouch", hint: "Soft, natural blonde" },
  { id: "balayage", label: "Balayage", hint: "Hand-painted, sun-kissed" },
  { id: "toning", label: "Toning & gloss", hint: "Refresh tone and shine" },
  { id: "root", label: "Root colour", hint: "Greys or regrowth" },
  { id: "correction", label: "Color correction", hint: "Fix brassy or patchy colour" },
  { id: "extensions", label: "Hair extensions", hint: "Length and volume" },
  { id: "restoration", label: "Keratin & restoration", hint: "Smooth, strong hair" },
  { id: "haircut", label: "Haircut & styling", hint: "Cut, blow-dry" },
  // Консультація колориста платна — не писати «free»
  { id: "consultation", label: "Colour consultation", hint: "Not sure what you need? We'll advise" },
] as const;

type Step = "service" | "photo" | "day" | "time" | "confirm";

export type BookingState = {
  step: Step;
  service: string | null;
  day: string | null; // YYYY-MM-DD (Київ)
  time: string | null; // HH:MM
  updatedAt: string;
};

export type BookingMessage = {
  type?: string;
  text?: string;
  buttonId?: string | null;
  listId?: string | null;
  imageId?: string | null;
};

export type BookingRequest = {
  id: string;
  waId: string;
  name: string | null;
  service: string;
  day: string;
  time: string;
  photos: string[];
};

export type BookingIO = {
  sendText(body: string): Promise<unknown>;
  sendButtons(body: string, buttons: Array<{ id: string; title: string }>): Promise<unknown>;
  sendList(body: string, buttonText: string, rows: Array<{ id: string; title: string; description?: string }>): Promise<unknown>;
  loadState(): Promise<BookingState | null>;
  saveState(state: BookingState | null): Promise<void>;
  /** Додає фото; first=true лише для найпершого фото заявки (на нього бот і відповідає). */
  addPhoto(mediaId: string): Promise<{ total: number; first: boolean }>;
  getPhotos(): Promise<string[]>;
  clearPhotos(): Promise<void>;
  notifyAdmins(request: BookingRequest): Promise<void>;
  notifyAdminCall(waId: string, name: string | null, state: BookingState | null): Promise<void>;
  /** Київська дата/час зараз — передається ззовні, щоб тест не залежав від годинника. */
  now(): { ymd: string; minutes: number };
};

// ---------- KV ----------

export async function loadBookingState(waId: string): Promise<BookingState | null> {
  try {
    let raw: unknown = await kvRead.getRaw(BOOKING_STATE_PREFIX + waId);
    // KV інколи повертає {"value":"..."} або рядок у рядку
    for (let i = 0; i < 3 && typeof raw === "string"; i += 1) {
      try {
        raw = JSON.parse(raw);
      } catch {
        return null;
      }
      if (raw && typeof raw === "object" && "value" in (raw as object)) raw = (raw as { value: unknown }).value;
    }
    const state = raw as BookingState | null;
    if (!state || typeof state !== "object" || !state.step) return null;
    if (Date.now() - Date.parse(state.updatedAt) > STATE_TTL_MS) return null;
    return state;
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося прочитати стан з KV", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function saveBookingState(waId: string, state: BookingState | null): Promise<void> {
  try {
    // Порожній рядок = стану немає (окремого видалення ключа в kvWrite немає)
    await kvWrite.setRaw(BOOKING_STATE_PREFIX + waId, state ? JSON.stringify(state) : "");
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося зберегти стан у KV", error instanceof Error ? error.message : error);
  }
}

// Новіші фото — на початку списку (lpush); повертаємо в порядку надсилання, не більше MAX_PHOTOS.
export async function getBookingPhotos(waId: string): Promise<string[]> {
  try {
    const rows = (await kvRead.lrange(photosKey(waId), 0, 49)) as unknown[];
    // Деякі бекенди KV повертають елемент як {"value":"..."} — розгортаємо
    const unwrap = (r: unknown): string => {
      const s = String(r ?? "");
      try {
        const parsed = JSON.parse(s);
        if (parsed && typeof parsed === "object" && typeof parsed.value === "string") return parsed.value;
        if (typeof parsed === "string") return parsed;
      } catch {
        // звичайний рядок
      }
      return s;
    };
    return rows.map(unwrap).filter(Boolean).reverse().slice(0, MAX_PHOTOS);
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося прочитати фото з KV", error instanceof Error ? error.message : error);
    return [];
  }
}

export async function addBookingPhoto(waId: string, mediaId: string): Promise<{ total: number; first: boolean }> {
  try {
    await kvWrite.lpush(photosKey(waId), mediaId);
    const photos = await getBookingPhotos(waId);
    return { total: photos.length, first: photos[0] === mediaId };
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося зберегти фото в KV", error instanceof Error ? error.message : error);
    return { total: 0, first: false };
  }
}

export async function clearBookingPhotos(waId: string): Promise<void> {
  try {
    await kvWrite.ltrim(photosKey(waId), 1, 0); // start > stop — список стає порожнім
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося очистити фото в KV", error instanceof Error ? error.message : error);
  }
}

export async function logBookingRequest(entry: Record<string, unknown>): Promise<void> {
  try {
    await kvWrite.lpush(BOOKING_REQUESTS_KEY, JSON.stringify({ at: new Date().toISOString(), ...entry }));
    await kvWrite.ltrim(BOOKING_REQUESTS_KEY, 0, 499);
  } catch (error) {
    console.error("[whatsapp/booking] Не вдалося записати заявку в KV", error instanceof Error ? error.message : error);
  }
}

// ---------- Дати ----------

export function kyivNow(): { ymd: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  return { ymd: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n, 12)).toISOString().slice(0, 10);
}

export function formatDay(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d, 12)),
  );
}

const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** Години, які ще можна обрати в цей день (сьогодні — не раніше ніж за годину від зараз). */
export function availableTimes(day: string, now: { ymd: string; minutes: number }): string[] {
  if (day !== now.ymd) return TIMES;
  return TIMES.filter((t) => toMin(t) >= now.minutes + 60);
}

export function availableDays(now: { ymd: string; minutes: number }): string[] {
  const days: string[] = [];
  for (let i = 0; days.length < DAYS_AHEAD && i < DAYS_AHEAD + 1; i += 1) {
    const day = addDays(now.ymd, i);
    if (availableTimes(day, now).length) days.push(day);
  }
  return days;
}

/** Послуга з тексту кнопки сайту («Hi! I'd like to book Toning & gloss.» / «… a free consultation.»). */
export function serviceFromText(text: string): string | null {
  if (!BOOK_PHRASE_RE.test(text)) return null;
  const lower = text.toLowerCase();
  // «consultation» — окремо: кнопка сайту пише «a free consultation», без вибору послуги
  if (lower.includes("consultation")) return BOOKING_SERVICES.find((s) => s.id === "consultation")!.label;
  const found = BOOKING_SERVICES.find((s) => s.id !== "consultation" && lower.includes(s.label.toLowerCase()));
  return found?.label ?? null;
}

const newRequestId = () =>
  Date.now().toString(36).slice(-5).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();

const fresh = (patch: Partial<BookingState> = {}): BookingState => ({
  step: "service",
  service: null,
  day: null,
  time: null,
  updatedAt: new Date().toISOString(),
  ...patch,
});

// ---------- Кроки ----------

async function askService(io: BookingIO, restart = false) {
  if (restart) await io.clearPhotos();
  await io.saveState(fresh());
  await io.sendList(
    "Step 1 of 3 — which service are you interested in?\nYou can choose several, one by one.",
    "Choose service",
    BOOKING_SERVICES.map((s) => ({ id: `svc:${s.id}`, title: s.label, description: s.hint })),
  );
}

/** Ще одна послуга до вже обраних — список без них. */
async function askMoreServices(io: BookingIO, state: BookingState) {
  const chosen = servicesOf(state);
  await io.saveState({ ...state, step: "service", updatedAt: new Date().toISOString() });
  await io.sendList(
    `Selected: ${chosen.join(SERVICE_SEPARATOR)}\nWhich service would you like to add?`,
    "Add service",
    BOOKING_SERVICES.filter((s) => !chosen.includes(s.label)).map((s) => ({ id: `svc:${s.id}`, title: s.label, description: s.hint })),
  );
}

/** Після вибору послуги: додати ще одну або перейти до фото. */
async function askAddOrNext(io: BookingIO, state: BookingState) {
  const chosen = servicesOf(state);
  await io.saveState({ ...state, step: "service", updatedAt: new Date().toISOString() });
  const canAdd = chosen.length < MAX_SERVICES && chosen.length < BOOKING_SERVICES.length;
  await io.sendButtons(
    `Selected: ${chosen.join(SERVICE_SEPARATOR)} ✓\n\n` +
      (canAdd ? "Would you like to add another service?" : "Great — let's continue."),
    [
      ...(canAdd ? [{ id: BUTTON_ADD_SERVICE, title: "➕ Add service" }] : []),
      { id: BUTTON_SERVICES_DONE, title: "Next →" },
      { id: BUTTON_ADMIN, title: "Admin" },
    ],
  );
}

async function askPhoto(io: BookingIO, state: BookingState) {
  const praise = servicesOf(state).length > 1 ? "great choices!" : "great choice!";
  await io.saveState({ ...state, step: "photo", updatedAt: new Date().toISOString() });
  if ((await io.getPhotos()).length) {
    // Фото вже надіслали раніше — одразу пропонуємо обрати час
    await io.sendButtons(`${state.service} — ${praise} We already have your photos 👍`, [
      { id: BUTTON_PICK_TIME, title: "Pick a time" },
      { id: BUTTON_ADMIN, title: "Admin" },
    ]);
    return;
  }
  await io.sendButtons(
    `${state.service} — ${praise}\n\n` +
      "Step 2 of 3 — send 1–3 photos of your hair and we'll tell you the price:\n" +
      "• daylight, no filters\n• hair loose, from the back\n• a photo of the look you like, if you have one\n\n" +
      "📷 Tap the camera icon next to the message field to take a photo.\n" +
      "No photo right now? Tap “Skip photo”.",
    [
      { id: BUTTON_TAKE_PHOTO, title: "📷 Take photo now" },
      { id: BUTTON_SKIP_PHOTO, title: "Skip photo" },
      { id: BUTTON_ADMIN, title: "Admin" },
    ],
  );
}

async function askDay(io: BookingIO, state: BookingState) {
  const now = io.now();
  const days = availableDays(now);
  await io.saveState({ ...state, step: "day", updatedAt: new Date().toISOString() });
  await io.sendList(
    "Step 3 of 3 — which day suits you?",
    "Choose day",
    days.map((d, i) => ({
      id: `day:${d}`,
      title: formatDay(d),
      ...(d === now.ymd ? { description: "Today" } : i <= 1 && d === addDays(now.ymd, 1) ? { description: "Tomorrow" } : {}),
    })),
  );
}

async function askTime(io: BookingIO, state: BookingState) {
  const times = availableTimes(state.day!, io.now());
  if (!times.length) return askDay(io, { ...state, day: null });
  await io.saveState({ ...state, step: "time", updatedAt: new Date().toISOString() });
  await io.sendList(
    `${formatDay(state.day!)} — what time would you prefer?`,
    "Choose time",
    times.map((t) => ({ id: `time:${t}`, title: t })),
  );
}

async function askConfirm(io: BookingIO, state: BookingState) {
  const photos = await io.getPhotos();
  await io.saveState({ ...state, step: "confirm", updatedAt: new Date().toISOString() });
  await io.sendButtons(
    `Please check your request:\n\n💇 ${state.service}\n📷 Photos: ${photos.length || "skipped"}\n🗓 ${formatDay(state.day!)}, ${state.time}\n\n` +
      "We'll confirm the exact time and price here.",
    [
      { id: BUTTON_CONFIRM, title: "Confirm ✓" },
      { id: BUTTON_PICK_TIME, title: "Change time" },
      { id: BUTTON_ADMIN, title: "Admin" },
    ],
  );
}

async function welcome(io: BookingIO) {
  await io.sendButtons(
    "Welcome to Home of Beauty! 👋\n\nPlease choose:",
    [
      { id: BUTTON_BOOK, title: "Book" },
      { id: BUTTON_ADMIN, title: "Admin" },
    ],
  );
}

/**
 * Обробка одного вхідного повідомлення. Повертає заявку, якщо клієнт її щойно підтвердив.
 * Порядок: кнопки «Адмін»/«Записатися» → фраза з сайту → поточний крок → привітання.
 */
export async function handleBookingMessage(
  io: BookingIO,
  waId: string,
  name: string | null,
  msg: BookingMessage,
): Promise<BookingRequest | null> {
  const state = await io.loadState();
  const text = (msg.text || "").trim();

  if (msg.buttonId === BUTTON_ADMIN) {
    await io.notifyAdminCall(waId, name, state);
    await io.sendText("An administrator will reply here shortly.");
    return null;
  }

  if (msg.buttonId === BUTTON_BOOK) {
    await askService(io, true);
    return null;
  }

  // Клієнт прийшов із сайту з готовим текстом
  if (msg.type === "text" && BOOK_PHRASE_RE.test(text)) {
    const service = serviceFromText(text);
    await io.clearPhotos();
    if (service) await askPhoto(io, fresh({ service }));
    else await askService(io);
    return null;
  }

  if (!state) {
    await welcome(io);
    return null;
  }

  // На кроці послуг вибір додається до списку; на пізніших кроках тап по старому списку замінює послуги
  if (msg.listId?.startsWith("svc:")) {
    const svc = BOOKING_SERVICES.find((s) => `svc:${s.id}` === msg.listId);
    if (!svc) return null;
    const chosen = state.step === "service" ? servicesOf(state) : [];
    if (!chosen.includes(svc.label) && chosen.length < MAX_SERVICES) chosen.push(svc.label);
    await askAddOrNext(io, { ...state, service: chosen.join(SERVICE_SEPARATOR) || svc.label });
    return null;
  }

  if (msg.buttonId === BUTTON_ADD_SERVICE) {
    if (servicesOf(state).length >= MAX_SERVICES) await askAddOrNext(io, state);
    else await askMoreServices(io, state);
    return null;
  }

  if (msg.buttonId === BUTTON_SERVICES_DONE) {
    if (!state.service) await askService(io);
    else await askPhoto(io, state);
    return null;
  }

  if (msg.imageId) {
    const { first } = await io.addPhoto(msg.imageId);
    // Частина альбому: фото приходять окремими вебхуками з різницею в секунди
    const albumPart = Date.now() - Date.parse(state.updatedAt) < 10_000;
    await io.saveState({ ...state, updatedAt: new Date().toISOString() });
    // На альбом з кількох фото відповідаємо один раз — на найперше; фото до вибору послуги просто зберігаємо
    if (state.step === "photo" && first) {
      await io.sendButtons("Thank you for the photo! 📸 Send more if you like, then tap “Pick a time”.", [
        { id: BUTTON_PICK_TIME, title: "Pick a time" },
        { id: BUTTON_ADMIN, title: "Admin" },
      ]);
    } else if (state.step !== "photo" && state.step !== "service" && !albumPart) {
      // Фото після «Skip photo» (на кроці дня, часу чи підтвердження): дякуємо і повторюємо поточний крок, щоб клієнт не чекав мовчки
      console.log("[whatsapp/booking] Фото після кроку фото — повторюємо поточний крок", { waId, step: state.step });
      await io.sendText("Thank you for the photo! 📸");
      if (state.step === "day") await askDay(io, state);
      else if (state.step === "time") await askTime(io, state);
      else await askConfirm(io, state);
    }
    return null;
  }

  if (msg.buttonId === BUTTON_TAKE_PHOTO) {
    // «Take photo now» зі старого повідомлення після «Skip photo» — повертаємо крок фото
    if (state.service && state.step !== "photo") await io.saveState({ ...state, step: "photo", updatedAt: new Date().toISOString() });
    await io.sendButtons(
      "Tap 📷 (camera) right next to the message field below, take a photo of your hair from the back and send it here.\n" +
        "On a computer: tap 📎 / + and choose a photo.",
      [
        { id: BUTTON_SKIP_PHOTO, title: "Skip photo" },
        { id: BUTTON_ADMIN, title: "Admin" },
      ],
    );
    return null;
  }

  // Фото необов'язкове: «Skip photo» і «Pick a time» ведуть до вибору дня
  if (msg.buttonId === BUTTON_PICK_TIME || msg.buttonId === BUTTON_SKIP_PHOTO) {
    if (!state.service) return askService(io).then(() => null);
    await askDay(io, state);
    return null;
  }

  if (msg.listId?.startsWith("day:")) {
    const day = msg.listId.slice(4);
    if (!availableDays(io.now()).includes(day)) {
      await askDay(io, state);
      return null;
    }
    await askTime(io, { ...state, day, time: null });
    return null;
  }

  if (msg.listId?.startsWith("time:")) {
    const time = msg.listId.slice(5);
    if (!state.day || !availableTimes(state.day, io.now()).includes(time)) {
      await askDay(io, state);
      return null;
    }
    await askConfirm(io, { ...state, time });
    return null;
  }

  if (msg.buttonId === BUTTON_CONFIRM) {
    const photos = await io.getPhotos();
    if (!state.service || !state.day || !state.time) {
      await io.sendText("Something is missing in your request — let's start again.");
      await askService(io);
      return null;
    }
    const request: BookingRequest = {
      id: newRequestId(),
      waId,
      name,
      service: state.service,
      day: state.day,
      time: state.time,
      photos,
    };
    await io.saveState(null);
    await io.clearPhotos();
    await io.notifyAdmins(request);
    await io.sendText(
      `Thank you! Your request #${request.id} is sent ✨\n\n` +
        `💇 ${request.service}\n🗓 ${formatDay(request.day)}, ${request.time}\n\n` +
        "An administrator will confirm the time and price here shortly. " +
        "Sometimes we reply from our salon WhatsApp +380 93 000 7800 — that's us too 🙂\n" +
        "To start a new request, type “menu”.",
    );
    return request;
  }

  // Текст посеред сценарію — нагадуємо поточний крок
  switch (state.step) {
    case "service":
      if (state.service) await askAddOrNext(io, state);
      else await askService(io);
      break;
    case "photo":
      if ((await io.getPhotos()).length) {
        await io.sendButtons("Got your photos 👍 Tap “Pick a time” when you're ready.", [
          { id: BUTTON_PICK_TIME, title: "Pick a time" },
          { id: BUTTON_ADMIN, title: "Admin" },
        ]);
      } else {
        await io.sendButtons("Please send a photo of your hair 📷 (daylight, from the back), or tap “Skip photo”.", [
          { id: BUTTON_TAKE_PHOTO, title: "📷 Take photo now" },
          { id: BUTTON_SKIP_PHOTO, title: "Skip photo" },
          { id: BUTTON_ADMIN, title: "Admin" },
        ]);
      }
      break;
    case "day":
      await askDay(io, state);
      break;
    case "time":
      await askTime(io, state);
      break;
    case "confirm":
      await askConfirm(io, state);
      break;
  }
  return null;
}
