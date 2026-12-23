//! Audio capture with cpal (WASAPI on Windows).
//!
//! - System audio: an *input* stream opened on the default *output* device.
//!   cpal's WASAPI host adds `AUDCLNT_STREAMFLAGS_LOOPBACK` for render
//!   endpoints, so this records whatever the speakers play.
//! - Microphone: the default input device.
//!
//! Each capture runs on its own thread (cpal streams are not `Send`). The
//! callback converts to 16 kHz mono and hands chunks to the STT engine through
//! a bounded channel; if the engine falls behind, chunks are dropped rather
//! than blocking the audio thread.

use overlay_core::stt::Speaker;
use std::sync::mpsc as std_mpsc;
use tokio::sync::mpsc;

/// Stops the capture thread when dropped.
pub struct CaptureHandle {
    stop: Option<std_mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
    /// Set when the chosen device was missing and the default was used.
    pub warning: Option<String>,
}

impl CaptureHandle {
    /// `thread` ends when `stop` is dropped.
    pub fn new(stop: std_mpsc::Sender<()>, thread: std::thread::JoinHandle<()>) -> Self {
        Self {
            stop: Some(stop),
            thread: Some(thread),
            warning: None,
        }
    }
}

impl Drop for CaptureHandle {
    fn drop(&mut self) {
        drop(self.stop.take());
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Audio devices the user can pick in settings.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceList {
    /// Playback devices; their audio is captured with WASAPI loopback.
    pub outputs: Vec<String>,
    pub inputs: Vec<String>,
    pub default_output: Option<String>,
    pub default_input: Option<String>,
}

#[cfg(windows)]
fn device_name(d: &cpal::Device) -> Option<String> {
    use cpal::traits::DeviceTrait;
    d.description().ok().map(|desc| desc.name().to_string())
}

#[cfg(windows)]
pub fn list_devices() -> DeviceList {
    use cpal::traits::HostTrait;
    let host = cpal::default_host();
    let names = |it: Option<Vec<cpal::Device>>| -> Vec<String> {
        it.unwrap_or_default().iter().filter_map(device_name).collect()
    };
    DeviceList {
        outputs: names(host.output_devices().ok().map(|d| d.collect())),
        inputs: names(host.input_devices().ok().map(|d| d.collect())),
        default_output: host.default_output_device().as_ref().and_then(device_name),
        default_input: host.default_input_device().as_ref().and_then(device_name),
    }
}

#[cfg(not(windows))]
pub fn list_devices() -> DeviceList {
    DeviceList::default()
}

/// Accumulates 16 kHz samples and reports their RMS level every 100 ms.
#[derive(Default)]
pub struct LevelMeter {
    sum_sq: f64,
    count: usize,
}

impl LevelMeter {
    const WINDOW: usize = 1_600;

    pub fn push(&mut self, samples: &[f32], report: &mut impl FnMut(f32)) {
        for &x in samples {
            self.sum_sq += f64::from(x) * f64::from(x);
            self.count += 1;
            if self.count == Self::WINDOW {
                report((self.sum_sq / Self::WINDOW as f64).sqrt() as f32);
                self.sum_sq = 0.0;
                self.count = 0;
            }
        }
    }
}

/// Start capturing for `speaker` from the named device (empty = Windows default).
/// Returns once the stream is running (or failed to start). `on_error`
/// receives problems reported later by the device; `on_level` gets the RMS
/// level (0..1) of the captured audio every 100 ms.
#[cfg(windows)]
pub fn start(
    speaker: Speaker,
    device_name_wanted: &str,
    tx: mpsc::Sender<Vec<f32>>,
    clock: overlay_core::latency::SampleClock,
    tuning: std::sync::Arc<overlay_core::tuning::Tuning>,
    on_error: impl Fn(String) + Send + 'static,
    mut on_level: impl FnMut(f32) + Send + 'static,
) -> Result<CaptureHandle, String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{ErrorKind, SampleFormat};
    use overlay_core::dsp::MonoResampler;

    if let Some(dir) = crate::soak::audio_dir() {
        return crate::soak::play(&dir, speaker, tx, clock, tuning, on_level);
    }
    let (ready_tx, ready_rx) = std_mpsc::channel::<Result<Option<String>, String>>();
    let (stop_tx, stop_rx) = std_mpsc::channel::<()>();
    let wanted = device_name_wanted.trim().to_string();

    let span = tracing::info_span!("capture", ?speaker);

    let thread = std::thread::Builder::new()
        .name(format!("capture-{speaker:?}"))
        .spawn(move || {
            let _in_capture = span.clone().entered();
            // Returns the stream and, if the chosen device was missing, a warning.
            let build = || -> Result<(cpal::Stream, Option<String>), String> {
                let host = cpal::default_host();
                let loopback = speaker == Speaker::Them;
                let mut warning = None;
                let named = if wanted.is_empty() {
                    None
                } else {
                    let list = if loopback {
                        host.output_devices().map(|d| d.collect::<Vec<_>>())
                    } else {
                        host.input_devices().map(|d| d.collect::<Vec<_>>())
                    };
                    let found = list
                        .unwrap_or_default()
                        .into_iter()
                        .find(|d| device_name(d).as_deref() == Some(wanted.as_str()));
                    if found.is_none() {
                        warning = Some(format!("找不到裝置「{wanted}」，改用 Windows 預設裝置"));
                    }
                    found
                };
                let device = match named {
                    Some(d) => d,
                    None if loopback => host.default_output_device().ok_or("找不到預設的播放裝置")?,
                    None => host.default_input_device().ok_or("找不到麥克風")?,
                };
                let supported = if loopback {
                    device
                        .default_output_config()
                        .map_err(|e| format!("無法讀取播放裝置格式：{e}"))?
                } else {
                    device
                        .default_input_config()
                        .map_err(|e| format!("無法讀取麥克風格式：{e}"))?
                };
                let format = supported.sample_format();
                let config: cpal::StreamConfig = supported.into();
                let mut resampler = MonoResampler::new(config.sample_rate, config.channels);
                let mut meter = LevelMeter::default();
                let err_cb = move |e: cpal::Error| match e.kind() {
                    // A glitch (WASAPI reports a data discontinuity, common when
                    // playback starts after silence) or an automatic re-route:
                    // capture continues, so there is nothing to tell the user.
                    ErrorKind::Xrun | ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied => {}
                    ErrorKind::DeviceNotAvailable => {
                        on_error("音訊裝置已中斷（被拔除或停用），請重新開始聆聽".into())
                    }
                    ErrorKind::StreamInvalidated => on_error("音訊裝置設定改變了，請重新開始聆聽".into()),
                    _ => on_error(format!("音訊裝置錯誤：{e}")),
                };

                macro_rules! stream_for {
                    ($t:ty) => {{
                        let tx = tx.clone();
                        let clock = clock.clone();
                        let tuning = tuning.clone();
                        device.build_input_stream::<$t, _, _>(
                            config.clone(),
                            move |data: &[$t], _| {
                                let floats: Vec<f32> = data
                                    .iter()
                                    .map(|&s| <f32 as cpal::FromSample<$t>>::from_sample_(s))
                                    .collect();
                                let mut out = resampler.process(&floats);
                                if !out.is_empty() {
                                    // Gain first: the meter, VAD and STT all see it.
                                    overlay_core::tuning::apply_gain(&mut out, tuning.gain.get());
                                    meter.push(&out, &mut on_level);
                                    // Note when each chunk the engine will see was captured:
                                    // loopback sends nothing during silence, so engine time
                                    // alone drifts from the clock (#36).
                                    let samples = out.len();
                                    if tx.try_send(out).is_ok() {
                                        clock.record(samples, std::time::Instant::now());
                                    }
                                }
                            },
                            err_cb,
                            None,
                        )
                    }};
                }
                let stream = match format {
                    SampleFormat::F32 => stream_for!(f32),
                    SampleFormat::I16 => stream_for!(i16),
                    SampleFormat::I32 => stream_for!(i32),
                    SampleFormat::U16 => stream_for!(u16),
                    SampleFormat::F64 => stream_for!(f64),
                    other => return Err(format!("不支援的音訊格式：{other}")),
                }
                .map_err(|e| format!("無法開啟音訊串流：{e}"))?;
                stream.play().map_err(|e| format!("無法開始錄音：{e}"))?;
                tracing::info!(
                    rate = config.sample_rate,
                    channels = config.channels,
                    format = %format,
                    "device opened"
                );
                Ok((stream, warning))
            };
            match build() {
                Ok((stream, warning)) => {
                    let _ = ready_tx.send(Ok(warning));
                    // Park until the handle is dropped (sender closes).
                    let _ = stop_rx.recv();
                    drop(stream);
                    tracing::info!("device closed");
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
            // `tx` (moved into the closure) drops here, which tells the STT
            // engine that audio has ended.
        })
        .map_err(|e| e.to_string())?;

    match ready_rx.recv() {
        Ok(Ok(warning)) => Ok(CaptureHandle {
            stop: Some(stop_tx),
            thread: Some(thread),
            warning,
        }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(_) => Err("音訊執行緒意外結束".into()),
    }
}

#[cfg(not(windows))]
pub fn start(
    _speaker: Speaker,
    _device: &str,
    _tx: mpsc::Sender<Vec<f32>>,
    _clock: overlay_core::latency::SampleClock,
    _tuning: std::sync::Arc<overlay_core::tuning::Tuning>,
    _on_error: impl Fn(String) + Send + 'static,
    _on_level: impl FnMut(f32) + Send + 'static,
) -> Result<CaptureHandle, String> {
    Err("audio capture is only implemented on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::LevelMeter;
    use std::cell::RefCell;

    #[test]
    fn level_meter_reports_rms_every_100ms() {
        let got = RefCell::new(Vec::new());
        let mut m = LevelMeter::default();
        let mut report = |v: f32| got.borrow_mut().push(v);
        m.push(&vec![0.5; 1_000], &mut report);
        assert!(got.borrow().is_empty());
        m.push(&vec![0.5; 2_500], &mut report); // 3500 samples -> 2 windows
        let got = got.into_inner();
        assert_eq!(got.len(), 2);
        assert!(got.iter().all(|v| (v - 0.5).abs() < 1e-6));
    }
}
