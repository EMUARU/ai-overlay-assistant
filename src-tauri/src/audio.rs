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
}

impl Drop for CaptureHandle {
    fn drop(&mut self) {
        drop(self.stop.take());
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Start capturing for `speaker`. Returns once the stream is running (or failed
/// to start). `on_error` receives errors reported later by the device.
#[cfg(windows)]
pub fn start(
    speaker: Speaker,
    tx: mpsc::Sender<Vec<f32>>,
    on_error: impl Fn(String) + Send + 'static,
) -> Result<CaptureHandle, String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::SampleFormat;
    use overlay_core::dsp::MonoResampler;

    let (ready_tx, ready_rx) = std_mpsc::channel::<Result<(), String>>();
    let (stop_tx, stop_rx) = std_mpsc::channel::<()>();

    let thread = std::thread::Builder::new()
        .name(format!("capture-{speaker:?}"))
        .spawn(move || {
            let build = || -> Result<cpal::Stream, String> {
                let host = cpal::default_host();
                let (device, supported) = match speaker {
                    Speaker::Them => {
                        let d = host.default_output_device().ok_or("找不到預設的播放裝置")?;
                        let c = d
                            .default_output_config()
                            .map_err(|e| format!("無法讀取播放裝置格式：{e}"))?;
                        (d, c)
                    }
                    Speaker::Me => {
                        let d = host.default_input_device().ok_or("找不到麥克風")?;
                        let c = d
                            .default_input_config()
                            .map_err(|e| format!("無法讀取麥克風格式：{e}"))?;
                        (d, c)
                    }
                };
                let format = supported.sample_format();
                let config: cpal::StreamConfig = supported.into();
                let mut resampler = MonoResampler::new(config.sample_rate, config.channels);
                let err_cb = move |e: cpal::Error| on_error(format!("音訊裝置錯誤：{e}"));

                macro_rules! stream_for {
                    ($t:ty) => {{
                        let tx = tx.clone();
                        device.build_input_stream::<$t, _, _>(
                            config.clone(),
                            move |data: &[$t], _| {
                                let floats: Vec<f32> = data
                                    .iter()
                                    .map(|&s| <f32 as cpal::FromSample<$t>>::from_sample_(s))
                                    .collect();
                                let out = resampler.process(&floats);
                                if !out.is_empty() {
                                    let _ = tx.try_send(out);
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
                Ok(stream)
            };
            match build() {
                Ok(stream) => {
                    let _ = ready_tx.send(Ok(()));
                    // Park until the handle is dropped (sender closes).
                    let _ = stop_rx.recv();
                    drop(stream);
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
        Ok(Ok(())) => Ok(CaptureHandle {
            stop: Some(stop_tx),
            thread: Some(thread),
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
    _tx: mpsc::Sender<Vec<f32>>,
    _on_error: impl Fn(String) + Send + 'static,
) -> Result<CaptureHandle, String> {
    Err("audio capture is only implemented on Windows".into())
}
