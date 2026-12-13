"use client";

import { useEffect, useState } from "react";
import { ENTITY_COPY } from "@/lib/copy/nobi-copy";
import type { EntityType } from "@/lib/db/types";
import { Icon } from "./Icon";
import { ApiError, createEntity, type TaxEntity } from "./client/api";
import { DRAFT_UI, LOCKED_ONBOARDING, fill } from "./copy/ui-copy";
import { ENTITY_ICON, entityPillParts, entityTypeBadge } from "./format";

const ENTITY_TYPES: EntityType[] = ["salaried", "freelancer", "hkd", "rental", "sme"];

/**
 * 3-step self-only entity onboarding (M03–M05): type + name → software stack → urgent goal.
 * Answers are kept when going back. Submits to `POST /api/entities` with `activate: true`.
 */
export function EntityOnboarding({
  mode = "first",
  onCreated,
}: {
  mode?: "first" | "add";
  onCreated: (entity: TaxEntity) => void | Promise<void>;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [type, setType] = useState<EntityType | null>(null);
  const [name, setName] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const [goal, setGoal] = useState(0);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<TaxEntity | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const scrollTop = () => {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    };
    scrollTop();
    const raf = requestAnimationFrame(scrollTop);
    return () => cancelAnimationFrame(raf);
  }, [step]);

  const canNext = step === 1 ? type !== null : true;

  async function submit() {
    if (!type) return;
    setSaving(true);
    setError(null);
    try {
      const customName = name.trim() || entityTypeBadge(type);
      const { entity } = await createEntity({
        entityType: type,
        customName,
        softwareStack: sources,
        urgentGoal: LOCKED_ONBOARDING.goals[goal] ?? null,
        activate: true,
      });
      setCreated(entity);
      await onCreated(entity);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : DRAFT_UI.genericError);
      setSaving(false);
    }
  }

  if (saving || created) {
    const parts = created ? entityPillParts(created) : null;
    return (
      <div className="nx-card lift text-center" style={{ padding: "28px 20px" }} aria-live="polite">
        <div className="mx-auto mb-3 grid place-items-center">
          <span className="nx-spin" style={{ width: 36, height: 36, borderWidth: 3 }} aria-hidden />
        </div>
        <h3 className="nx-h2">{LOCKED_ONBOARDING.saving}</h3>
        {parts ? (
          <div
            className="nx-ent-pill mx-auto mt-4"
            style={{ maxWidth: 420, background: "var(--surf2)", color: "var(--tx)" }}
          >
            <span className="lead">{parts.lead}</span>
            <span className="nm">{parts.name}</span>
            <span className="rest tabular-nums">{parts.rest}</span>
            <Icon name="chev-down" size="sm" className="chev" />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center gap-1.5" aria-label={fill(DRAFT_UI.step, { n: step })}>
        {[1, 2, 3].map((n) => (
          <span
            key={n}
            aria-hidden
            style={{
              height: 6,
              flex: n === step ? 2 : 1,
              borderRadius: 99,
              background: n <= step ? "var(--nobitax-navy)" : "var(--line)",
              transition: "flex .2s",
            }}
          />
        ))}
      </div>

      {step === 1 ? (
        <section>
          <div className="nx-crumb">
            {mode === "first" ? LOCKED_ONBOARDING.step1Crumb : ENTITY_COPY.addEntityButton}
          </div>
          <h2 className="nx-h1">{LOCKED_ONBOARDING.step1Question}</h2>
          <p className="nx-sub mt-1">{LOCKED_ONBOARDING.step1Sub}</p>
          <div role="radiogroup" className="mt-4" aria-label={LOCKED_ONBOARDING.step1Question}>
            {ENTITY_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={type === t}
                className="nx-opt"
                onClick={() => setType(t)}
              >
                <span className="rd" aria-hidden />
                <span style={{ color: "var(--brand)", marginTop: 1 }}>
                  <Icon name={ENTITY_ICON[t]} />
                </span>
                <span className="min-w-0 flex-1">
                  <b>{ENTITY_COPY.types[t]}</b>
                  <small>{LOCKED_ONBOARDING.typeDescriptions[t]}</small>
                </span>
              </button>
            ))}
          </div>
          <div className="nx-card mt-3.5">
            <label className="nx-lbl" htmlFor="ob-name">
              {DRAFT_UI.entityNameLabel}
            </label>
            <input
              id="ob-name"
              className="nx-inp"
              value={name}
              maxLength={160}
              placeholder={LOCKED_ONBOARDING.namePlaceholder}
              onChange={(event) => setName(event.target.value)}
            />
            <div className="nx-banner info mt-3.5">
              <Icon name="user" />
              <span>{ENTITY_COPY.selfOnlyScopeNote}</span>
            </div>
          </div>
          {mode === "first" ? (
            <p className="nx-cap mt-2 flex items-center gap-1.5" style={{ color: "var(--link)" }}>
              <Icon name="plus" size="sm" />
              {LOCKED_ONBOARDING.moreEntitiesLink}
            </p>
          ) : null}
        </section>
      ) : null}

      {step === 2 ? (
        <section>
          <div className="nx-crumb">{fill(DRAFT_UI.step, { n: 2 })}</div>
          <h2 className="nx-h1">{LOCKED_ONBOARDING.step2Question}</h2>
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label={LOCKED_ONBOARDING.step2Question}>
            {LOCKED_ONBOARDING.sources.map((src) => {
              const on = sources.includes(src);
              return (
                <button
                  key={src}
                  type="button"
                  className="nx-chip"
                  aria-pressed={on}
                  onClick={() =>
                    setSources((prev) => (on ? prev.filter((s) => s !== src) : [...prev, src]))
                  }
                >
                  {on ? <Icon name="check" size="sm" /> : null}
                  {src}
                </button>
              );
            })}
          </div>
          <div
            className={`nx-banner mt-4 ${sources.includes(LOCKED_ONBOARDING.noBooksSource) ? "" : "info"}`}
          >
            <Icon name="lightbulb" />
            <span>{LOCKED_ONBOARDING.noBooksHelper}</span>
          </div>
        </section>
      ) : null}

      {step === 3 ? (
        <section>
          <div className="nx-crumb">{fill(DRAFT_UI.step, { n: 3 })}</div>
          <h2 className="nx-h1">{LOCKED_ONBOARDING.step3Question}</h2>
          <div role="radiogroup" className="mt-4" aria-label={LOCKED_ONBOARDING.step3Question}>
            {LOCKED_ONBOARDING.goals.map((g, i) => (
              <button
                key={g}
                type="button"
                role="radio"
                aria-checked={goal === i}
                className="nx-opt"
                onClick={() => setGoal(i)}
              >
                <span className="rd" aria-hidden />
                <span className="min-w-0 flex-1">
                  <b>{g}</b>
                </span>
                {i === 0 ? <span className="nx-bdg q">{LOCKED_ONBOARDING.recommendedTag}</span> : null}
              </button>
            ))}
          </div>
          {type === "sme" ? (
            <div className="nx-banner warn mt-3.5">
              <Icon name="info" />
              <span>{LOCKED_ONBOARDING.typeDescriptions.sme}</span>
            </div>
          ) : null}
        </section>
      ) : null}

      {error ? (
        <div className="nx-banner risk mt-4" role="alert">
          <Icon name="warning-circle" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="mt-6 flex gap-2.5">
        {step > 1 ? (
          <button
            type="button"
            className="nx-btn nx-btn-o"
            onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}
          >
            <Icon name="chev-left" />
            {DRAFT_UI.back}
          </button>
        ) : null}
        {step < 3 ? (
          <button
            type="button"
            className="nx-btn nx-btn-p flex-1"
            disabled={!canNext}
            onClick={() => setStep((s) => (s < 3 ? ((s + 1) as 1 | 2 | 3) : s))}
          >
            {DRAFT_UI.next}
          </button>
        ) : (
          <button type="button" className="nx-btn nx-btn-p flex-1" onClick={submit}>
            {LOCKED_ONBOARDING.submitCta}
          </button>
        )}
      </div>
    </div>
  );
}
