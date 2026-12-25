import { useStore } from "./store";

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array) {
  if (!a) return true;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

let chain: Promise<void> = Promise.resolve();

export function syncPushSubscription() {
  chain = chain.then(sync).catch((err) => console.warn("Zorya push", err));
  return chain;
}

/** Set while this device gets operator alerts: they share the browser's one push subscription. */
export const OPS_DEVICE_KEY = "zorya-ops-device";
const opsDevice = () => {
  try {
    return localStorage.getItem(OPS_DEVICE_KEY) === "1";
  } catch {
    return false;
  }
};

export async function ensureBrowserSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return null;
  if (Notification.permission !== "granted") return null;
  const reg = await navigator.serviceWorker.ready;
  const base = (useStore.getState().backendUrl || "").replace(/\/$/, "");
  const keyRes = await fetch(`${base}/api/push/key`);
  if (!keyRes.ok) return null;
  const { publicKey } = (await keyRes.json()) as { publicKey: string };
  const key = urlBase64ToUint8Array(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  return sub;
}

async function sync() {
  const { notifyGranted, areas, watchGminy, notifyOstrzezenie, notifyOdwolanie, quiet, quietEnabled, lang, backendUrl } = useStore.getState();
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
  const base = (backendUrl || "").replace(/\/$/, "");
  const reg = await navigator.serviceWorker.ready;
  if ((!notifyGranted && !watchGminy.length) || Notification.permission !== "granted") {
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      await fetch(`${base}/api/push/unsubscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: existing.endpoint }),
      }).catch(() => undefined);
      if (!opsDevice()) await existing.unsubscribe().catch(() => undefined);
    }
    return;
  }
  const VOIV_SLUG = /^[a-z]+(?:-[a-z]+)?$/;
  const places = [
    ...(notifyGranted
      ? areas
          .filter((p) => VOIV_SLUG.test(p.area.id))
          .map((p) => ({
            voivodeship: p.area.id,
            notifyWatch: notifyOstrzezenie !== false,
            notifyPriority: true,
            name: p.area.name,
          }))
      : []),
    ...watchGminy.map((g) => ({
      gmina: g.id,
      notifyWatch: notifyOstrzezenie !== false,
      notifyPriority: true,
      name: g.name,
    })),
  ].slice(0, 8);
  if (!places.length) {
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      await fetch(`${base}/api/push/unsubscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: existing.endpoint }),
      }).catch(() => undefined);
    }
    return;
  }
  const sub = await ensureBrowserSubscription();
  if (!sub) return;
  await fetch(`${base}/api/push/subscribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subscription: sub.toJSON(),
      places,
      lang: lang === "en" ? "en" : "pl",
      quiet: { enabled: quietEnabled !== false, from: quiet.from, to: quiet.to },
      notifyClear: notifyOdwolanie !== false,
    }),
  });
}

/** Requests Notification permission if needed, ensures a PushSubscription exists, and triggers `/api/push/test`. */
export async function triggerTestPush(): Promise<{ ok: boolean; error?: string }> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { ok: false, error: "Ta przeglądarka nie obsługuje Web Push (na iOS dodaj stronę do ekranu głównego)." };
  }
  let perm = Notification.permission;
  if (perm === "default") perm = await Notification.requestPermission();
  if (perm !== "granted") {
    return { ok: false, error: "Brak zgody na powiadomienia w ustawieniach przeglądarki." };
  }
  useStore.getState().setNotifyGranted(true);
  const sub = await ensureBrowserSubscription();
  if (!sub) return { ok: false, error: "Nie udało się utworzyć subskrypcji Web Push." };
  await syncPushSubscription();
  const base = (useStore.getState().backendUrl || "").replace(/\/$/, "");
  const r = await fetch(`${base}/api/push/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: sub.toJSON(), lang: useStore.getState().lang }),
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    return { ok: false, error: d.error || `HTTP ${r.status}` };
  }
  return { ok: true };
}
