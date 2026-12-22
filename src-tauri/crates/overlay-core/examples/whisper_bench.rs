//! Whisper benchmark (#37): speed, memory and accuracy of the models the app
//! offers, on the CPU and the GPU, with the same code the app runs.
//!
//!   cargo run --release -p overlay-core --features whisper --example whisper_bench -- \
//!     --models <folder with ggml-*.bin> [--clips <folder>] [--only base] [--runs 3] [--out result.md]
//!
//! Without options it uses the models the app has downloaded and the clips next
//! to the program. Each model runs in its own process, so its memory can be read.

use overlay_core::accuracy::{errors, units};
use overlay_core::models::{self, MODELS};
use overlay_core::whisper::{first_gpu, WhisperEngine};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Instant;

struct Clip {
    name: String,
    language: String,
    said: String,
    samples: Vec<f32>,
}

struct Options {
    models: PathBuf,
    clips: PathBuf,
    only: Vec<String>,
    runs: usize,
    out: Option<PathBuf>,
    /// Set for the child process: model file and whether to use the GPU.
    one: Option<(String, bool)>,
}

fn options() -> Result<Options, String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_default();
    let beside = exe_dir.join("speech");
    let mut o = Options {
        models: std::env::var_os("APPDATA")
            .map(|d| {
                PathBuf::from(d)
                    .join("dev.personal.ai-overlay-assistant")
                    .join("models")
            })
            .unwrap_or_else(|| "models".into()),
        clips: if beside.is_dir() {
            beside
        } else {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/speech")
        },
        only: Vec::new(),
        runs: 3,
        out: None,
        one: None,
    };
    let mut args = std::env::args().skip(1);
    while let Some(name) = args.next() {
        let mut value = || args.next().ok_or(format!("{name} needs a value"));
        match name.as_str() {
            "--models" => o.models = value()?.into(),
            "--clips" => o.clips = value()?.into(),
            "--only" => o.only.push(value()?),
            "--runs" => o.runs = value()?.parse().map_err(|_| "--runs needs a number")?,
            "--out" => o.out = Some(value()?.into()),
            "--one" => o.one = Some((value()?, value()? == "gpu")),
            _ => return Err(format!("unknown option {name}")),
        }
    }
    o.runs = o.runs.max(1);
    Ok(o)
}

fn load_clips(dir: &Path) -> Result<Vec<Clip>, String> {
    let list = std::fs::read_to_string(dir.join("clips.tsv"))
        .map_err(|e| format!("no clips.tsv in {}: {e}", dir.display()))?;
    list.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|line| {
            let mut f = line.split('\t');
            let (Some(name), Some(language), Some(said)) = (f.next(), f.next(), f.next()) else {
                return Err(format!("bad line in clips.tsv: {line}"));
            };
            let mut wav = hound::WavReader::open(dir.join(name)).map_err(|e| format!("{name}: {e}"))?;
            let spec = wav.spec();
            if (spec.sample_rate, spec.channels) != (16_000, 1) {
                return Err(format!("{name} must be 16 kHz mono"));
            }
            let samples: Result<Vec<f32>, _> = wav
                .samples::<i16>()
                .map(|s| s.map(|s| s as f32 / 32768.0))
                .collect();
            Ok(Clip {
                name: name.into(),
                language: language.into(),
                said: said.into(),
                samples: samples.map_err(|e| format!("{name}: {e}"))?,
            })
        })
        .collect()
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

/// Measure one model on one device; the result goes to stdout as one JSON line.
fn measure(file: &Path, gpu: bool, clips: &[Clip], runs: usize) -> Result<Value, String> {
    let mut results = serde_json::Map::new();
    let mut waits = Vec::new();
    let (mut audio, mut decode, mut load) = (0.0, 0.0, 0.0f64);
    let mut backend = String::new();
    let mut transcripts = Vec::new();
    let mut languages: Vec<&str> = clips.iter().map(|c| c.language.as_str()).collect();
    languages.sort_unstable();
    languages.dedup();
    for language in languages {
        let began = Instant::now();
        let engine = WhisperEngine::load(file, language, gpu)?;
        load = load.max(began.elapsed().as_secs_f64());
        backend = engine.backend().to_string();
        let (mut wrong, mut total) = (0, 0);
        let mine: Vec<&Clip> = clips.iter().filter(|c| c.language == language).collect();
        engine.transcribe(&mine[0].samples)?; // the first decode also sets things up
        for clip in mine {
            let mut times = Vec::new();
            let mut heard = String::new();
            for _ in 0..runs {
                let began = Instant::now();
                heard = engine.transcribe(&clip.samples)?;
                times.push(began.elapsed().as_secs_f64());
            }
            times.sort_by(f64::total_cmp);
            let time = percentile(&times, 0.5);
            audio += clip.samples.len() as f64 / 16_000.0;
            decode += time;
            waits.push(time);
            let said = units(&clip.said);
            let errors = errors(&said, &units(&heard));
            wrong += errors;
            total += said.len();
            transcripts.push(json!({
                "clip": clip.name, "said": clip.said, "heard": heard,
                "errors": errors, "units": said.len(), "seconds": time,
            }));
        }
        results.insert(language.into(), json!(wrong as f64 / total.max(1) as f64));
    }
    waits.sort_by(f64::total_cmp);
    Ok(json!({
        "backend": backend,
        "loadSeconds": load,
        "realTimeFactor": decode / audio,
        "waitP50": percentile(&waits, 0.5),
        "waitMax": percentile(&waits, 1.0),
        "peakMemoryMb": peak_memory_mb(),
        "errorRate": results,
        "clips": transcripts,
    }))
}

/// Most memory this process has used. Memory on a graphics card is not in it.
#[cfg(windows)]
fn peak_memory_mb() -> Option<u64> {
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: a zeroed struct of the given size, filled in by the call.
    unsafe {
        let mut m: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        (K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m, size) != 0)
            .then_some(m.PeakWorkingSetSize as u64 / 1_000_000)
    }
}

#[cfg(not(windows))]
fn peak_memory_mb() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|l| l.starts_with("VmHWM:"))?;
    line.split_whitespace()
        .nth(1)?
        .parse::<u64>()
        .ok()
        .map(|kb| kb / 1_000)
}

fn cpu_name() -> String {
    std::fs::read_to_string("/proc/cpuinfo")
        .ok()
        .and_then(|t| {
            t.lines()
                .find(|l| l.starts_with("model name"))
                .and_then(|l| Some(l.split_once(':')?.1.trim().to_string()))
        })
        .or_else(|| std::env::var("PROCESSOR_IDENTIFIER").ok())
        .unwrap_or_else(|| "unknown CPU".into())
}

fn report(rows: &[(String, Value)], clips: &[Clip]) -> String {
    let seconds: f64 = clips.iter().map(|c| c.samples.len() as f64 / 16_000.0).sum();
    let mut out = format!(
        "### Whisper benchmark\n\n{} · {} threads · {} clips, {seconds:.0} s of speech\n\n",
        cpu_name(),
        std::thread::available_parallelism().map_or(0, |n| n.get()),
        clips.len(),
    );
    out += "| Model | Runs on | Real-time factor | Wait p50 | Wait max | Load | Memory | CER 中文 | WER English |\n|---|---|---|---|---|---|---|---|---|\n";
    let percent = |v: &Value| v.as_f64().map_or("—".into(), |v| format!("{:.1}%", v * 100.0));
    for (model, r) in rows {
        out += &format!(
            "| {model} | {} | {:.2}× | {:.2} s | {:.2} s | {:.1} s | {} MB | {} | {} |\n",
            r["backend"].as_str().unwrap_or("?"),
            r["realTimeFactor"].as_f64().unwrap_or(f64::NAN),
            r["waitP50"].as_f64().unwrap_or(f64::NAN),
            r["waitMax"].as_f64().unwrap_or(f64::NAN),
            r["loadSeconds"].as_f64().unwrap_or(f64::NAN),
            r["peakMemoryMb"],
            percent(&r["errorRate"]["zh-TW"]),
            percent(&r["errorRate"]["en"]),
        );
    }
    out + "\nReal-time factor: decoding time / length of the speech, lower is faster. Wait: from the end of a sentence to its text, without the pause detection. Memory: main memory only.\n"
}

fn run() -> Result<(), String> {
    let o = options()?;
    let clips = load_clips(&o.clips)?;
    if clips.is_empty() {
        return Err(format!("no clips in {}", o.clips.display()));
    }
    if let Some((file, gpu)) = &o.one {
        println!("{}", measure(Path::new(file), *gpu, &clips, o.runs)?);
        return Ok(());
    }
    let mut devices = vec![false];
    if cfg!(feature = "vulkan") && first_gpu().is_some() {
        devices.push(true);
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut rows = Vec::new();
    for m in &MODELS {
        let name = m.file.trim_start_matches("ggml-").trim_end_matches(".bin");
        let file = models::path_in(&o.models, m.id);
        if !file.is_file() || (!o.only.is_empty() && !o.only.iter().any(|n| n == name)) {
            continue;
        }
        for gpu in &devices {
            let device = if *gpu { "gpu" } else { "cpu" };
            eprintln!("{name} on the {device} …");
            let done = std::process::Command::new(&exe)
                .args(["--one".as_ref(), file.as_os_str(), device.as_ref()])
                .args(["--clips".as_ref(), o.clips.as_os_str()])
                .args(["--runs", &o.runs.to_string()])
                .stderr(std::process::Stdio::inherit())
                .output()
                .map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&done.stdout);
            // whisper.cpp may print to stdout too.
            let result = text
                .lines()
                .rev()
                .find_map(|l| serde_json::from_str::<Value>(l).ok());
            match result {
                Some(r) if done.status.success() => rows.push((name.to_string(), r)),
                _ => return Err(format!("{name} on the {device} failed: {}", done.status)),
            }
        }
    }
    if rows.is_empty() {
        return Err(format!("no models in {}", o.models.display()));
    }
    let table = report(&rows, &clips);
    println!("{table}");
    if let Some(path) = &o.out {
        std::fs::write(path, &table).map_err(|e| e.to_string())?;
        let all: serde_json::Map<String, Value> = rows
            .into_iter()
            .map(|(m, r)| (format!("{m} {}", r["backend"].as_str().unwrap_or("")), r))
            .collect();
        let json = serde_json::to_string_pretty(&all).unwrap_or_default();
        std::fs::write(path.with_extension("json"), json).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
