import { useCallback, useEffect, useState } from "react";
import { fmtDayTime } from "../format";
import { ensureBrowserSubscription, OPS_DEVICE_KEY } from "../push";
import { SitePage } from "../site/Site";
import { useStore } from "../store";

interface OpsCheck {
  id: string;
  name: string;
  ok: boolean;
  error: string | null;
  critical: boolean;
  since: string | null;
  alerted: boolean;
}
interface OpsStatus {
  checked_at: string | null;
  devices: number;
  this_device: boolean;
  quiet: string | null;
  heartbeat: boolean;
  public_check: string | null;
  checks: OpsCheck[];
}

const KEY = "zorya-ops-key";
const stored = (k: string) => {
  try {
    return localStorage.getItem(k) || "";
  } catch {
    return "";
  }
};
const store = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private mode: the key lasts until the page closes */
  }
};

class OpsError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

async function call(key: string, action: string, body: object = {}): Promise<OpsStatus> {
  const base = (useStore.getState().backendUrl || "").replace(/\/$/, "");
  const r = await fetch(`${base}/api/ops/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok) return d as OpsStatus;
  if (r.status === 404) throw new OpsError("Panel jest wyłączony: na serwerze nie ma ZORYA_OPS_KEY.", 404);
  throw new OpsError((d as { error?: string }).error || `HTTP ${r.status}`, r.status);
}

async function currentEndpoint(): Promise<string> {
  if (!("serviceWorker" in navigator)) return "";
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager?.getSubscription())?.endpoint ?? "";
}

/** Owner's page: every source at a glance and a switch for outage alerts on this device. */
export function Operator() {
  const [key, setKey] = useState(() => stored(KEY));
  const [draft, setDraft] = useState("");
  const [st, setSt] = useState<OpsStatus | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signOut = useCallback((why: string | null) => {
    store(KEY, null);
    setKey("");
    setSt(null);
    setMsg(why);
  }, []);

  // A link with the key after "#" signs the device in; the fragment never reaches the server and is removed at once.
  useEffect(() => {
    const fromLink = () => {
      const k = location.hash.slice(1).trim();
      if (!k) return;
      history.replaceState(history.state, "", location.pathname);
      setMsg(null);
      setSt(null);
      setKey(k);
    };
    fromLink();
    window.addEventListener("hashchange", fromLink);
    return () => window.removeEventListener("hashchange", fromLink);
  }, []);

  useEffect(() => {
    if (!key) return;
    let alive = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const d = await call(key, "status", { endpoint: await currentEndpoint() });
        if (!alive) return;
        store(KEY, key);
        setSt(d);
      } catch (err) {
        if (!alive) return;
        if (err instanceof OpsError && err.status === 401) signOut("Zły klucz operatora.");
        else setMsg(err instanceof OpsError ? err.message : "Brak połączenia z serwerem.");
      }
    };
    void load();
    const t = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [key, signOut]);

  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg(await fn());
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Nie udało się.");
    } finally {
      setBusy(false);
    }
  };

  const enable = () =>
    act(async () => {
      if (!("Notification" in window) || !("PushManager" in window)) {
        return "Ta przeglądarka nie obsługuje powiadomień. Na iPhonie dodaj Zoryę do ekranu początkowego i otwórz panel stamtąd (Status → Panel operatora).";
      }
      if ((await Notification.requestPermission()) !== "granted") return "Powiadomienia są zablokowane w ustawieniach przeglądarki.";
      const sub = await ensureBrowserSubscription();
      if (!sub) return "Nie udało się włączyć powiadomień w przeglądarce.";
      setSt(await call(key, "subscribe", { subscription: sub.toJSON() }));
      store(OPS_DEVICE_KEY, "1");
      return "Włączone. Wyślij próbny alarm, żeby sprawdzić, czy telefon go pokaże.";
    });

  const disable = () =>
    act(async () => {
      setSt(await call(key, "unsubscribe", { endpoint: await currentEndpoint() }));
      store(OPS_DEVICE_KEY, null);
      return "Wyłączone na tym urządzeniu.";
    });

  const test = () =>
    act(async () => {
      setSt(await call(key, "test", { endpoint: await currentEndpoint() }));
      return "Wysłano próbny alarm.";
    });

  const bad = st?.checks.filter((c) => !c.ok) ?? [];
  const good = st?.checks.filter((c) => c.ok) ?? [];

  return (
    <SitePage title="Panel operatora">
      {!key ? (
        <form
          className="op-form"
          onSubmit={(e) => {
            e.preventDefault();
            setMsg(null);
            setKey(draft.trim());
          }}
        >
          <label className="z-field">
            <span className="z-label">Klucz operatora (ZORYA_OPS_KEY z pliku .env)</span>
            <input type="password" autoComplete="current-password" value={draft} onChange={(e) => setDraft(e.target.value)} />
          </label>
          <button type="submit" className="z-btn primary" disabled={!draft.trim()}>
            Otwórz panel
          </button>
        </form>
      ) : !st ? (
        !msg && <p>Ładowanie…</p>
      ) : (
        <>
          <p className="lead">
            {!st.checked_at
              ? "Serwer dopiero wystartował. Pierwszy przegląd źródeł będzie za chwilę."
              : bad.length
                ? `Nie działa ${bad.length} z ${st.checks.length} sprawdzanych elementów.`
                : `Wszystko działa (${st.checks.length} sprawdzanych elementów).`}
          </p>
          <div className="op-actions">
            {st.this_device ? (
              <>
                <button type="button" className="z-btn" disabled={busy} onClick={test}>
                  Wyślij próbny alarm
                </button>
                <button type="button" className="z-btn-ghost" disabled={busy} onClick={disable}>
                  Wyłącz na tym urządzeniu
                </button>
              </>
            ) : (
              <button type="button" className="z-btn primary" disabled={busy} onClick={enable}>
                Powiadamiaj mnie o awariach
              </button>
            )}
            <button type="button" className="z-btn-ghost" onClick={() => signOut(null)}>
              Wyloguj
            </button>
          </div>
          <p>
            Ważne źródła (oznaczone) alarmują po 15 minutach o każdej porze, pozostałe później
            {st.quiet ? ` i nie w godzinach ${st.quiet}` : ""}. Urządzenia z alarmem: {st.devices}.{" "}
            {st.heartbeat ? "" : "Gdy padnie cały serwer, sam o tym nie powiadomi: ustaw ZORYA_HEARTBEAT_URL."}
          </p>
          <ul className="op-list">
            {[...bad, ...good].map((c) => (
              <li key={c.id} className={c.ok ? "ok" : "bad"}>
                <span className="op-name">
                  {c.name}
                  {c.critical && <span className="op-crit">ważne</span>}
                </span>
                <span className="op-state">{c.ok ? "działa" : `nie działa${c.since ? ` od ${fmtDayTime(c.since)}` : ""}${c.alerted ? ", wysłano alarm" : ""}`}</span>
                {c.error && <span className="op-err">{c.error}</span>}
              </li>
            ))}
          </ul>
          {st.checked_at && <p>Ostatni przegląd: {fmtDayTime(st.checked_at)}.</p>}
        </>
      )}
      {msg && (
        <p role="status" className="op-msg">
          {msg}
        </p>
      )}
    </SitePage>
  );
}
