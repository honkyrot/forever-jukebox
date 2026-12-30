from dataclasses import dataclass, field


@dataclass
class SegmentationConfig:
    min_segment_duration: float = 0.25
    # 32 frames at 44.1 kHz / hop 256 (~5.8 ms/frame) preserves the ~186 ms novelty window.
    novelty_smoothing: int = 32
    peak_threshold: float = 0.3
    peak_prominence: float = 0.2
    max_segments_per_second: float = 2.5
    beat_snap_tolerance: float = 0.12


@dataclass
class FeatureConfig:
    # Full 44.1 kHz mono decode with 256-sample hop yields ~5.8 ms frames (~172 fps) and full bandwidth.
    sample_rate: int = 44100
    frame_size: int = 2048
    hop_size: int = 256


@dataclass
class AnalysisConfig:
    segmentation: SegmentationConfig = field(default_factory=SegmentationConfig)
    features: FeatureConfig = field(default_factory=FeatureConfig)
    tatums_per_beat: int = 2
    time_signature: int = 4
