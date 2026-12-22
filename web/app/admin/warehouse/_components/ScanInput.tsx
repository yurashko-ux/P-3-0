"use client";

// Поле скану для складу: бездротовий сканер «друкує» код і натискає Enter, або скан камерою телефона.
// Камера: вбудований BarcodeDetector (Chrome/Android), інакше — ponyfill на zxing-wasm (Safari/iPhone).
// WASM лежить у /public/vendor, щоб не залежати від стороннього CDN.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fieldBaseClass, tintButtonClass } from "./warehouse-ui";

const ZXING_WASM_URL = "/vendor/zxing_reader-3.1.9.wasm";
const FORMATS = ["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "itf"];
/** Той самий код камера бачить кілька кадрів поспіль — не рахуємо його повторно цей час */
const SAME_CODE_PAUSE_MS = 1800;

type Detector = { detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>> };

async function createDetector(): Promise<Detector> {
  const NativeDetector = (globalThis as any).BarcodeDetector;
  if (NativeDetector?.getSupportedFormats) {
    try {
      const supported: string[] = await NativeDetector.getSupportedFormats();
      const formats = FORMATS.filter((f) => supported.includes(f));
      if (formats.includes("qr_code")) {
        console.log("[warehouse/scan] Камера: вбудований BarcodeDetector", formats);
        return new NativeDetector({ formats });
      }
    } catch {
      // падаємо на ponyfill
    }
  }
  const mod = await import("barcode-detector/ponyfill");
  mod.prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? ZXING_WASM_URL : prefix + path),
    },
  });
  console.log("[warehouse/scan] Камера: zxing-wasm ponyfill");
  return new mod.BarcodeDetector({ formats: FORMATS as any }) as unknown as Detector;
}

/** Короткий сигнал і вібрація — щоб було чути, що скан зараховано. */
function scanFeedback() {
  try {
    navigator.vibrate?.(60);
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 1400;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
    osc.onended = () => void ctx.close();
  } catch {
    // без звуку — не критично
  }
}

function CameraScanner({ onDetected, onClose }: { onDetected: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState("Вмикаю камеру…");
  const [lastCode, setLastCode] = useState("");
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const seen = new Map<string, number>();

    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Браузер не дає доступу до камери (потрібен https або localhost)");
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (stopped) return;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        const detector = await createDetector();
        if (stopped) return;
        setStatus("Наведіть камеру на QR-код або штрихкод");

        const tick = async () => {
          if (stopped) return;
          try {
            if (video.readyState >= 2) {
              const found = await detector.detect(video);
              const now = Date.now();
              for (const item of found) {
                const code = String(item.rawValue || "").trim();
                if (!code) continue;
                if (now - (seen.get(code) || 0) < SAME_CODE_PAUSE_MS) {
                  seen.set(code, now);
                  continue;
                }
                seen.set(code, now);
                scanFeedback();
                setLastCode(code);
                onDetectedRef.current(code);
              }
            }
          } catch (err) {
            console.warn("[warehouse/scan] Помилка розпізнавання кадру:", err);
          }
          timer = setTimeout(() => void tick(), 180);
        };
        void tick();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[warehouse/scan] Камера не запустилась:", message);
        setStatus(
          /Permission|NotAllowed/i.test(message)
            ? "Немає дозволу на камеру. Дозвольте доступ у налаштуваннях браузера."
            : `Камера не запустилась: ${message}`,
        );
      }
    })();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-[100] flex flex-col bg-black/90" role="dialog" aria-label="Сканування камерою">
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-white">
        <span className="text-sm font-semibold">Сканування камерою</span>
        <button type="button" className="rounded-lg bg-white/15 px-3 py-1.5 text-sm" onClick={onClose}>
          Готово
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <video ref={videoRef} className="h-full w-full object-contain" playsInline muted />
        {/* Рамка-підказка, куди тримати код */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-56 w-56 rounded-2xl border-2 border-white/70 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]" />
        </div>
      </div>
      <div className="space-y-0.5 px-3 py-3 text-center text-sm text-white">
        <p>{status}</p>
        {lastCode ? <p className="truncate text-xs text-green-300">Зараховано: {lastCode}</p> : null}
        <p className="text-[11px] text-white/60">Можна сканувати кілька товарів поспіль — вікно не закривається.</p>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Поле скану. onScan отримує сирий текст скану (сканер чи камера);
 * повертає повідомлення для користувача («+1 шампунь», «не знайдено…»).
 */
export function ScanInput({
  onScan,
  placeholder = "Скан: наведіть сканер або введіть код і Enter",
  tint = "#e8f5e9",
}: {
  onScan: (raw: string) => Promise<{ tone: "ok" | "warn" | "error"; text: string }>;
  placeholder?: string;
  tint?: string;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  // Скани обробляємо по черзі — камера може віддати кілька кодів швидше, ніж відповідає сервер
  const submit = useCallback(
    (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      queue.current = queue.current.then(async () => {
        setBusy(true);
        try {
          setMessage(await onScan(code));
        } catch (err) {
          setMessage({ tone: "error", text: err instanceof Error ? err.message : String(err) });
        } finally {
          setBusy(false);
        }
      });
    },
    [onScan],
  );

  const toneClass =
    message?.tone === "ok" ? "text-green-700" : message?.tone === "warn" ? "text-amber-700" : "text-red-600";

  return (
    <div className="space-y-1 rounded-xl border border-dashed border-slate-300 bg-white p-2">
      <div className="flex items-center gap-1.5">
        <input
          className={`${fieldBaseClass} min-w-0 flex-1`}
          placeholder={placeholder}
          value={value}
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            // Сканер завершує код Enter — не даємо формі відправитись
            if (e.key === "Enter") {
              e.preventDefault();
              submit(value);
              setValue("");
            }
          }}
          aria-label="Поле скану"
        />
        <button
          type="button"
          className={tintButtonClass()}
          style={{ background: tint }}
          onClick={() => setCameraOpen(true)}
          title="Сканувати камерою телефона"
        >
          📷 Камера
        </button>
      </div>
      <p className={`min-h-[1rem] text-[11px] ${message ? toneClass : "text-gray-500"}`}>
        {busy ? "Шукаю…" : message ? message.text : "QR-етикетка Kresco, номер товару або штрихкод виробника"}
      </p>
      {cameraOpen && typeof document !== "undefined" ? (
        <CameraScanner onDetected={submit} onClose={() => setCameraOpen(false)} />
      ) : null}
    </div>
  );
}
