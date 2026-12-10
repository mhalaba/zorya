/**
 * Local, zero-tracker 1-click PNG Situation Share Card generator (1200x630).
 * Renders an on-device summary graphic with the Zorya brand, timestamp, voivodeship grid,
 * optional highlighted gmina/powiat verdict, live counters, and OSINT disclaimer.
 */
import { fmtDayTime } from "./format";
import { useStore } from "./store";

function drawRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function shareSituationCard(opts?: {
  gminaName?: string;
  powiatLabel?: string;
  gminaLevel?: string;
  gminaPoints?: number;
}): Promise<{ shared: boolean }> {
  const s = useStore.getState();
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { shared: false };

  // Background gradient
  const grad = ctx.createLinearGradient(0, 0, 1200, 630);
  grad.addColorStop(0, "#0B1018");
  grad.addColorStop(1, "#121B2A");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1200, 630);

  // Subtle tactical grid
  ctx.strokeStyle = "rgba(154, 168, 184, 0.06)";
  ctx.lineWidth = 1;
  for (let x = 60; x < 1200; x += 60) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 630);
    ctx.stroke();
  }
  for (let y = 60; y < 630; y += 60) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(1200, y);
    ctx.stroke();
  }

  // 4px dawn-amber top accent bar
  ctx.fillStyle = "#F0A35A";
  ctx.fillRect(0, 0, 1200, 4);

  // Zorya dawn vector rays + sun mark
  const cx = 62;
  const cy = 62;
  ctx.strokeStyle = "#F0A35A";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, cy + 4, 12, Math.PI, 0);
  ctx.stroke();
  for (const deg of [-65, -35, 0, 35, 65]) {
    const rad = ((deg - 90) * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(rad) * 16, cy + 4 + Math.sin(rad) * 16);
    ctx.lineTo(cx + Math.cos(rad) * 24, cy + 4 + Math.sin(rad) * 24);
    ctx.stroke();
  }
  ctx.fillStyle = "#F0A35A";
  ctx.fillRect(cx - 20, cy + 7, 40, 2.5);

  // Header wordmark & timestamp
  ctx.fillStyle = "#F1F5F9";
  ctx.font = "800 32px system-ui, -apple-system, sans-serif";
  ctx.fillText("ZORYA", 104, 62);

  ctx.fillStyle = "#F0A35A";
  ctx.font = "600 13px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText("CZUWANIE ŚWITU · ZORYA.WEBSITE", 104, 84);

  const stamp = s.state?.generated_at ? fmtDayTime(s.state.generated_at) : fmtDayTime(new Date().toISOString());
  ctx.textAlign = "right";
  ctx.fillStyle = "#E2E8F0";
  ctx.font = "700 20px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText(stamp, 1152, 58);
  ctx.fillStyle = "#94A3B8";
  ctx.font = "500 13px system-ui, sans-serif";
  ctx.fillText("Stan monitoringu sytuacji w Polsce (OSINT)", 1152, 82);
  ctx.textAlign = "left";

  // Optional focused gmina verdict pill
  let gridTop = 122;
  if (opts?.gminaName) {
    const lv = opts.gminaLevel || "info";
    const lvColor = lv === "priority" ? "#EF4444" : lv === "watch" ? "#E0A100" : "#3B82F6";
    const lvText = lv === "priority" ? "PRIORYTET" : lv === "watch" ? "UWAGA" : "SPOKÓJ";
    drawRoundRect(ctx, 48, 108, 1104, 52, 6);
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fill();
    ctx.strokeStyle = lvColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = lvColor;
    drawRoundRect(ctx, 60, 120, 104, 28, 4);
    ctx.fill();
    ctx.fillStyle = lv === "watch" ? "#090D14" : "#FFFFFF";
    ctx.font = "800 13px system-ui, sans-serif";
    ctx.fillText(lvText, 72, 139);

    ctx.fillStyle = "#F8FAFC";
    ctx.font = "700 18px system-ui, sans-serif";
    const ptsLabel = opts.gminaPoints != null ? ` · ${opts.gminaPoints.toFixed(1).replace(".", ",")} pkt` : "";
    ctx.fillText(`Gmina ${opts.gminaName}${opts.powiatLabel ? ` (${opts.powiatLabel})` : ""}${ptsLabel}`, 182, 140);
    gridTop = 176;
  }

  // 4x4 voivodeship grid
  const voivs = [...(s.state?.voivodeships ?? [])].sort((a, b) => b.points - a.points || a.eastRank - b.eastRank);
  const cols = 4;
  const rows = 4;
  const gapX = 14;
  const gapY = 12;
  const boxW = (1104 - gapX * (cols - 1)) / cols;
  const boxH = Math.floor((472 - gridTop - gapY * (rows - 1)) / rows);

  for (let idx = 0; idx < 16; idx++) {
    const v = voivs[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = 48 + col * (boxW + gapX);
    const y = gridTop + row * (boxH + gapY);

    drawRoundRect(ctx, x, y, boxW, boxH, 5);
    ctx.fillStyle = v?.level === "priority" ? "rgba(239, 68, 68, 0.14)" : "rgba(18, 27, 42, 0.9)";
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const barColor = v?.level === "priority" ? "#EF4444" : v?.level === "watch" ? "#E0A100" : "#3B82F6";
    ctx.fillStyle = barColor;
    ctx.fillRect(x, y + 4, 4, boxH - 8);

    if (v) {
      ctx.fillStyle = "#F1F5F9";
      ctx.font = "700 16px system-ui, sans-serif";
      ctx.fillText(v.name, x + 14, y + Math.max(24, boxH * 0.44));

      ctx.fillStyle = "#CBD5E1";
      ctx.font = "600 13px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(`${v.points.toFixed(1).replace(".", ",")} pkt`, x + boxW - 76, y + Math.max(24, boxH * 0.44));

      ctx.fillStyle = "#94A3B8";
      ctx.font = "500 12px system-ui, sans-serif";
      const why = (v.whyPl || "spokój").slice(0, 32);
      ctx.fillText(why, x + 14, y + Math.max(44, boxH * 0.78));
    }
  }

  // Bottom telemetry strip
  const uaObjs = s.uaThreats?.objects?.length ?? 0;
  const uaAlerts = s.state?.ua_alerts?.filter((a) => a.active).length ?? 0;
  const neptun = s.state?.objects?.length ?? 0;
  const adsb = s.state?.adsb?.length ?? 0;
  const kse = s.pse?.ok && s.pse.demand_mw ? `${(s.pse.demand_mw / 1000).toFixed(1).replace(".", ",")} GW` : "—";
  const rad = s.environment?.radiation?.median_usvh != null ? `${s.environment.radiation.median_usvh.toFixed(2).replace(".", ",")} µSv/h` : "norma";
  const aqi = s.environment?.air?.max_aqi != null ? `AQI ${s.environment.air.max_aqi}` : "norma";
  const seis = s.environment?.seismic ? `${s.environment.seismic.count_24h} / 24h` : "0";

  drawRoundRect(ctx, 48, 496, 1104, 64, 6);
  ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
  ctx.fill();
  ctx.strokeStyle = "rgba(240, 163, 90, 0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const stats = [
    ["UA W LOCIE", String(uaObjs)],
    ["ALARMY UA", String(uaAlerts)],
    ["NEPTUN", String(neptun)],
    ["ADS-B", String(adsb)],
    ["KSE MOC", kse],
    ["RADIACJA PAA", rad],
    ["POWIETRZE", aqi],
    ["SEJSMIKA 24H", seis],
  ];
  const statW = 1104 / stats.length;
  stats.forEach(([label, val], i) => {
    const sx = 48 + i * statW + 14;
    ctx.fillStyle = "#94A3B8";
    ctx.font = "600 10px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText(label, sx, 518);
    ctx.fillStyle = "#F8FAFC";
    ctx.font = "700 17px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText(val, sx, 544);
  });

  // Footer disclaimer
  ctx.fillStyle = "#94A3B8";
  ctx.font = "500 13px system-ui, sans-serif";
  ctx.fillText(
    "Zorya (zorya.website) · Niekomercyjny system OSINT z otwartych źródeł · Nie zastępuje oficjalnego Alertu RCB ani numeru 112",
    48,
    598
  );

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return { shared: false };

  const stampSlug = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const filename = `zorya-sytuacja-${stampSlug}.png`;
  const file = new File([blob], filename, { type: "image/png" });

  try {
    if (typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: "Zorya — sytuacja",
        text: opts?.gminaName ? `Zorya: sytuacja dla gminy ${opts.gminaName}` : "Zorya — mapa zagrożeń i sytuacji w Polsce",
      });
      return { shared: true };
    }
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") return { shared: false };
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { shared: true };
}
