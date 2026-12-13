"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { ExpertMissionControl, type MissionControlData } from "@anka-ventures/expert-react";
import { PageColumn } from "../AppShell";

interface NobitaxConsoleApiResponse extends MissionControlData {
  system: {
    environment: string;
    workerHealthy: boolean;
    workerLatencyMs: number | null;
    legalDataAsOf: string;
    versionSetId: string;
    openRouterConfigured: boolean;
  };
}

/**
 * `/admin` — Nobitax Mission Control powered by `@anka-ventures/expert-console`
 * and `@anka-ventures/expert-react` `<ExpertMissionControl />`.
 */
export function AdminConsoleScreen() {
  const [period, setPeriod] = useState<"7d" | "30d" | "90d">("30d");
  const [data, setData] = useState<NobitaxConsoleApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (opts: { bypassCache?: boolean } = {}) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ period });
        if (opts.bypassCache) qs.set("refresh", "1");
        const res = await fetch(`/api/admin/console?${qs.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          setError(
            res.status === 403
              ? "Tài khoản này chưa có quyền truy cập Nobitax Console."
              : err?.error || `Lỗi ${res.status}`,
          );
          return;
        }
        const json = (await res.json()) as NobitaxConsoleApiResponse;
        setData(json);
      } catch {
        setError("Không thể kết nối máy chủ Mission Control.");
      } finally {
        setLoading(false);
      }
    },
    [period],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <PageColumn wide>
      {error ? (
        <section className="nx-card">
          <h1 className="nx-h2">Nobitax Console</h1>
          <p className="nx-sub mt-2" style={{ color: "var(--rT)" }}>
            {error}
          </p>
        </section>
      ) : !data ? (
        <div className="grid min-h-[40dvh] place-items-center">
          <span className="nx-cap flex items-center gap-2">
            <span className="nx-spin" aria-hidden />
            Đang tải Mission Control...
          </span>
        </div>
      ) : (
        <div
          style={
            {
              "--expert-console-accent": "var(--nobitax-navy)",
              "--expert-console-surface": "var(--surf)",
              "--expert-console-border": "var(--line)",
            } as CSSProperties
          }
        >
          <ExpertMissionControl
            data={data}
            period={period}
            loading={loading}
            onPeriodChange={setPeriod}
            onRefresh={() => void load({ bypassCache: true })}
            extraSection={
              <section className="nx-card" style={{ marginTop: 0 }}>
                <h2 className="nx-h3 mb-2">Hạ tầng &amp; Kho luật Nobitax</h2>
                <div className="grid gap-2 text-[13px] sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="nx-cap">Môi trường</span>
                    <b>{data.system.environment}</b>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="nx-cap">OpenRouter LLM</span>
                    <span className={`nx-bdg ${data.system.openRouterConfigured ? "ok" : "warn"}`}>
                      {data.system.openRouterConfigured ? "Live API" : "Offline"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="nx-cap">Python Worker (:3101)</span>
                    <span className={`nx-bdg ${data.system.workerHealthy ? "ok" : "risk"}`}>
                      {data.system.workerHealthy
                        ? `Khỏe (${data.system.workerLatencyMs ?? 0}ms)`
                        : "Không phản hồi"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="nx-cap">Bộ luật áp dụng</span>
                    <b>
                      {data.system.versionSetId} ({data.system.legalDataAsOf})
                    </b>
                  </div>
                </div>
              </section>
            }
          />
        </div>
      )}
    </PageColumn>
  );
}
