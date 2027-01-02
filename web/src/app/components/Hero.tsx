import { useLayoutEffect, useRef } from "react";
import { SocialLinks } from "@forever-jukebox/shared/ui/SocialLinks";
import { resolveHeroTitleBeatPulse } from "../bpmBarTimeSignature";
import { useAppStore } from "../store";
import { TabBar } from "./TabBar";
import { useTranslation } from "react-i18next";

export function SettingsButton({
  id,
  className = "settings-button",
}: { id?: string; className?: string } = {}) {
  const { t } = useTranslation();
  return (
    <button
      id={id}
      className={className}
      type="button"
      aria-label={t("settings.open")}
      title={t("settings.open")}
      onClick={() => useAppStore.setState({ settingsModalOpen: true })}
    >
      <span
        className="material-symbols-outlined settings-button-icon"
        aria-hidden="true"
      >
        settings
      </span>
    </button>
  );
}

export function HeroSocials({ className = "hero-socials" }: { className?: string } = {}) {
  const { t } = useTranslation();
  return (
    <SocialLinks
      className={className}
      labels={{
        community: t("hero.communityLinks"),
        reddit: t("hero.reddit"),
        discord: t("hero.discord"),
        github: t("hero.github"),
      }}
    />
  );
}

/**
 * Renders the home title button and pulses its neon glow in sync with BPM bar beats.
 */
function HeroTitleButton() {
  const { t } = useTranslation();
  const goHome = useAppStore((s) => s.goHome);
  const heroTitleBpmSyncEnabled = useAppStore((s) => s.heroTitleBpmSyncEnabled);
  const isRunning = useAppStore((s) => s.isRunning);
  const isPaused = useAppStore((s) => s.isPaused);
  // Only subscribe to pulse ticks when title BPM sync is enabled.
  const pulseId = useAppStore((s) =>
    s.heroTitleBpmSyncEnabled ? s.vizStatsPulseId : 0,
  );
  const titleRef = useRef<HTMLButtonElement | null>(null);
  const lastPulseIdRef = useRef(0);

  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) {
      return;
    }
    if (!heroTitleBpmSyncEnabled || pulseId <= 0 || isPaused) {
      el.classList.remove("is-bpm-pulse", "is-bpm-pulse-strong");
      lastPulseIdRef.current = pulseId;
      return;
    }
    if (pulseId === lastPulseIdRef.current) {
      return;
    }
    lastPulseIdRef.current = pulseId;

    const state = useAppStore.getState();
    const pulseKind = resolveHeroTitleBeatPulse(
      {
        bpmBarTimeSignatureMode: state.bpmBarTimeSignatureMode,
        bpmBarNumerator: state.bpmBarNumerator,
        bpmBarDenominator: state.bpmBarDenominator,
        bpmBarGrouping: state.bpmBarGrouping,
        bpmBarBeatOffset: state.bpmBarBeatOffset,
        multiTrackEnabled: state.multiTrackEnabled,
        coverSyncEnabled: state.coverSyncEnabled,
        timeSignatureBranchingEnabled: state.timeSignatureBranchingEnabled,
        timeSignatureBranchMode: state.timeSignatureBranchMode,
        timeSignatureNumerator: state.timeSignatureNumerator,
        timeSignatureDenominator: state.timeSignatureDenominator,
        timeSignatureTrackOffsets: state.timeSignatureTrackOffsets,
        timeSignatureSimilarityRestrictEnabled:
          state.timeSignatureSimilarityRestrictEnabled,
        timeSignatureSimilarityNumerator: state.timeSignatureSimilarityNumerator,
        timeSignatureSimilarityDenominator:
          state.timeSignatureSimilarityDenominator,
        barAlignmentMode: state.barAlignmentMode,
        meterSections: state.multiTrackEnabled ? null : state.meterMapSections,
        metronomeEnabled: state.metronomeEnabled,
        metronomeDetectedBeatsPerBar: state.metronomeDetectedBeatsPerBar,
      },
      state.vizStatsPulseBeatIndex,
      state.vizStatsPulseBeat,
      state.vizData?.beats,
    );

    el.classList.remove("is-bpm-pulse", "is-bpm-pulse-strong");
    if (!pulseKind) {
      return;
    }
    // Force reflow so the CSS keyframe animation restarts cleanly on each beat.
    void el.offsetWidth;
    el.classList.add(
      pulseKind === "strong" ? "is-bpm-pulse-strong" : "is-bpm-pulse",
    );
  }, [heroTitleBpmSyncEnabled, isPaused, pulseId]);

  return (
    <button
      id="hero-title-home"
      ref={titleRef}
      className={
        heroTitleBpmSyncEnabled && isRunning
          ? "hero-title is-bpm-synced"
          : "hero-title"
      }
      type="button"
      aria-label={t("navigation.goToTopTracks")}
      onClick={() => goHome()}
    >
      <h1 className="hero-title-neon">
        FOREVER <span className="hero-title-jukebox">JUKEBOX</span>
      </h1>
    </button>
  );
}

export function Hero() {
  return (
    <header className="hero">
      <div className="hero-actions">
        <HeroSocials />
        <SettingsButton className="settings-button settings-button-hero" />
      </div>
      <div className="hero-main">
        <HeroTitleButton />
        <TabBar />
      </div>
    </header>
  );
}
