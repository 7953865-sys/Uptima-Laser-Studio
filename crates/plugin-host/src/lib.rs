//! Sandboxed laser plug-ins (docs/PLUGINS.md §6): a manufacturer's plug-in is a WebAssembly module that PiLight runs
//! with wasmi. It can only call the functions below: write to and read from its own laser's link, write in the
//! Console, report the laser's state and the job's progress. No files, no network, no clock, no other lasers.
//!
//! ABI version 1 (`PLUGIN_API`). The plug-in exports:
//!
//! | export                         | when the host calls it                                                     |
//! |--------------------------------|----------------------------------------------------------------------------|
//! | `memory`                       | its linear memory (the host copies text in and out of it)                  |
//! | `pilight_api() -> i32`         | once, at load: the ABI version it was built for                            |
//! | `pilight_alloc(len) -> ptr`    | before passing text in: room for `len` bytes, which the plug-in then owns  |
//! | `open() -> i32`                | the link is open (say hello, read the banner); 1 = give up, 0 = carry on   |
//! | `line(ptr, len)`               | a line the user typed (Console, macros, jog), UTF-8                        |
//! | `job(ptr, len)`                | a job: G-code lines, `\n` between them                                     |
//! | `stop()`                       | the user pressed Stop: stop the laser now                                  |
//! | `poll() -> i32`                | between commands, over and over: send ahead, listen; 1 = connection lost   |
//! | `close()`                      | the connection is ending: leave the laser safe                             |
//!
//! `pilight_api`, `pilight_alloc`, `memory` and `poll` are required; the others are optional (a missing one is
//! ignored). It imports from module `pilight`:
//!
//! | import                               | what it does                                                         |
//! |--------------------------------------|----------------------------------------------------------------------|
//! | `link_write(ptr, len) -> i32`        | send bytes to the laser: 0 sent, -1 the link failed, -2 refused      |
//! | `link_read(ptr, cap) -> i32`         | bytes the laser sent (waits briefly): count, 0 none yet, -1 failed   |
//! | `console(kind, ptr, len)`            | a Console line: kind 0 info, 1 error, 2 sent, 3 received             |
//! | `status(ptr, len)`                   | the laser's state, JSON `Status`                                     |
//! | `progress(ptr, len)`                 | the job's progress, JSON `Progress`                                  |
//! | `job_done()`                         | the job is over (finished or stopped)                                |
//!
//! Safety (PLUGINS.md §3, rule 2): the laser fires only from the user's action in PiLight. A plug-in may write to
//! the link while it handles `open`, `line`, `job`, `stop` or `close`, and during `poll` only while a job PiLight gave
//! it is running (from `job` until it calls `job_done` or the user stops). Any other write is refused (-2) and said
//! in the Console once. Every call has an instruction budget and a time limit, and the plug-in's memory is capped;
//! a plug-in that breaks one, traps or sends PiLight something it can't read is stopped (`Fault`), and the host
//! closes the connection. Stop always works: if the plug-in's `stop` fails, the host closes the link.

use std::io;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use wasmi::{Caller, Config, Engine, Extern, Instance, Linker, Memory, Module, Store, StoreLimits, StoreLimitsBuilder, TypedFunc};

/// The plug-in ABI this PiLight runs.
pub const PLUGIN_API: u32 = 1;
/// A plug-in's memory, at most (a job's G-code is copied in whole).
pub const MAX_MEMORY: usize = 64 << 20;
/// Instructions one call may run.
pub const CALL_FUEL: u64 = 50_000_000;
/// How long one call may take, waits for the laser included.
pub const CALL_TIME: Duration = Duration::from_secs(2);
/// How long `stop` may take before the host closes the link.
pub const STOP_TIME: Duration = Duration::from_secs(1);
/// The most a plug-in may hand PiLight in one message (a Console line, a status) or read at once.
const MAX_MESSAGE: usize = 64 << 10;

/// `plugin.json`, next to the plug-in's `.wasm`.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    /// shown in the Console and in Laser Settings
    pub name: String,
    pub version: String,
    /// the ABI it was built for (`PLUGIN_API`)
    pub plugin_api: u32,
    /// the driver ids it serves (a device names its driver)
    pub drivers: Vec<String>,
    /// the module's file name next to `plugin.json`
    #[serde(default = "default_wasm")]
    pub wasm: String,
}

fn default_wasm() -> String {
    "plugin.wasm".into()
}

impl Manifest {
    pub fn parse(json: &str) -> Result<Manifest, String> {
        let m: Manifest = serde_json::from_str(json).map_err(|e| format!("plugin.json: {e}"))?;
        if m.id.is_empty() || !m.id.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c)) {
            return Err(format!("plugin.json: id {:?} must be letters, digits, '-', '.' or '_'", m.id));
        }
        if m.plugin_api != PLUGIN_API {
            return Err(format!("{} is built for plug-in API {}; this PiLight runs API {PLUGIN_API}.", m.name, m.plugin_api));
        }
        if m.drivers.is_empty() {
            return Err(format!("{}: plugin.json names no drivers.", m.name));
        }
        if m.wasm.contains('/') || m.wasm.contains('\\') || m.wasm.starts_with('.') {
            return Err(format!("{}: plugin.json's wasm must be a file name next to it.", m.name));
        }
        Ok(m)
    }
}

/// The laser's state as a plug-in reports it.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// "Idle", "Run", "Hold", "Alarm" …
    pub state: String,
    /// the head's position in machine mm, when the laser reports it
    #[serde(default)]
    pub pos: Option<[f64; 3]>,
}

/// The job's progress as a plug-in reports it.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub running: bool,
    #[serde(default)]
    pub sent: usize,
    #[serde(default)]
    pub acked: usize,
    #[serde(default)]
    pub total: usize,
    #[serde(default)]
    pub errors: usize,
}

/// Console line kinds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Console {
    Info,
    Error,
    Sent,
    Received,
}

/// What the host gives a plug-in: its laser's link and the app's events.
pub trait Io {
    fn write(&mut self, b: &[u8]) -> io::Result<()>;
    /// 0 when nothing arrived within a short wait
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize>;
    fn console(&mut self, kind: Console, text: &str);
    fn status(&mut self, s: Status);
    fn progress(&mut self, p: Progress);
}

/// The plug-in broke a rule or failed; it is stopped for good.
#[derive(Debug, Clone, PartialEq)]
pub struct Fault(pub String);

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// After a call: carry on, or the plug-in says the connection is lost.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    Go,
    Quit,
}

/// Which host command is running (decides whether the plug-in may write to the link).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Call {
    None,
    Command,
    Poll,
}

struct Ctx<I: Io> {
    io: I,
    limits: StoreLimits,
    call: Call,
    deadline: Instant,
    /// from `job` until `job_done` or Stop
    job_running: bool,
    /// a refused write was said in the Console already
    told_refused: bool,
    /// why the call was stopped, when a host function stopped it
    fault: Option<String>,
}

pub struct Plugin<I: Io> {
    pub manifest: Manifest,
    store: Store<Ctx<I>>,
    memory: Memory,
    alloc: TypedFunc<i32, i32>,
    open: Option<TypedFunc<(), i32>>,
    line: Option<TypedFunc<(i32, i32), ()>>,
    job: Option<TypedFunc<(i32, i32), ()>>,
    stop: Option<TypedFunc<(), ()>>,
    poll: TypedFunc<(), i32>,
    close: Option<TypedFunc<(), ()>>,
    dead: Option<Fault>,
}

fn memory_of<I: Io>(c: &Caller<Ctx<I>>) -> Result<Memory, wasmi::Error> {
    match c.get_export("memory") {
        Some(Extern::Memory(m)) => Ok(m),
        _ => Err(wasmi::Error::new("the plug-in has no memory")),
    }
}

/// Stop the call from a host function, saying why.
fn halt<I: Io>(c: &mut Caller<Ctx<I>>, why: String) -> wasmi::Error {
    c.data_mut().fault = Some(why.clone());
    wasmi::Error::new(why)
}

/// Bytes the plug-in handed over, checked.
fn guest_bytes<I: Io>(c: &mut Caller<Ctx<I>>, ptr: i32, len: i32, max: usize) -> Result<Vec<u8>, wasmi::Error> {
    let mem = memory_of(c)?;
    let (ptr, len) = (ptr as u32 as usize, len as u32 as usize);
    if len > max {
        return Err(halt(c, format!("it handed over {len} bytes at once (at most {max})")));
    }
    match mem.data(&*c).get(ptr..ptr + len) {
        Some(b) => Ok(b.to_vec()),
        None => Err(halt(c, "it pointed outside its memory".into())),
    }
}

fn check_time<I: Io>(c: &mut Caller<Ctx<I>>) -> Result<(), wasmi::Error> {
    if Instant::now() > c.data().deadline {
        return Err(halt(c, "it took too long to answer".into()));
    }
    Ok(())
}

fn text<I: Io>(c: &mut Caller<Ctx<I>>, ptr: i32, len: i32) -> Result<String, wasmi::Error> {
    let b = guest_bytes(c, ptr, len, MAX_MESSAGE)?;
    String::from_utf8(b).map_err(|_| halt(c, "it sent text that isn't UTF-8".into()))
}

fn linker<I: Io + 'static>(engine: &Engine) -> Result<Linker<Ctx<I>>, String> {
    let mut l = Linker::<Ctx<I>>::new(engine);
    let e = |e: wasmi::errors::LinkerError| e.to_string();
    l.func_wrap("pilight", "link_write", |mut c: Caller<Ctx<I>>, ptr: i32, len: i32| -> Result<i32, wasmi::Error> {
        check_time(&mut c)?;
        let bytes = guest_bytes(&mut c, ptr, len, MAX_MEMORY)?;
        let d = c.data_mut();
        let allowed = match d.call {
            Call::Command => true,
            Call::Poll => d.job_running,
            Call::None => false,
        };
        if !allowed {
            if !d.told_refused {
                d.told_refused = true;
                d.io.console(Console::Error, "The plug-in tried to send to the laser with no job or command running. PiLight refused it.");
            }
            return Ok(-2);
        }
        Ok(match d.io.write(&bytes) {
            Ok(()) => 0,
            Err(_) => -1,
        })
    })
    .map_err(e)?;
    l.func_wrap("pilight", "link_read", |mut c: Caller<Ctx<I>>, ptr: i32, cap: i32| -> Result<i32, wasmi::Error> {
        check_time(&mut c)?;
        let mem = memory_of(&c)?;
        let (ptr, cap) = (ptr as u32 as usize, (cap as u32 as usize).min(MAX_MESSAGE));
        if mem.data(&c).len() < ptr + cap {
            return Err(halt(&mut c, "it pointed outside its memory".into()));
        }
        let mut buf = vec![0u8; cap];
        let n = match c.data_mut().io.read(&mut buf) {
            Ok(n) => n.min(cap),
            Err(_) => return Ok(-1),
        };
        mem.data_mut(&mut c)[ptr..ptr + n].copy_from_slice(&buf[..n]);
        Ok(n as i32)
    })
    .map_err(e)?;
    l.func_wrap("pilight", "console", |mut c: Caller<Ctx<I>>, kind: i32, ptr: i32, len: i32| -> Result<(), wasmi::Error> {
        let t = text(&mut c, ptr, len)?;
        let kind = match kind {
            1 => Console::Error,
            2 => Console::Sent,
            3 => Console::Received,
            _ => Console::Info,
        };
        c.data_mut().io.console(kind, &t);
        Ok(())
    })
    .map_err(e)?;
    l.func_wrap("pilight", "status", |mut c: Caller<Ctx<I>>, ptr: i32, len: i32| -> Result<(), wasmi::Error> {
        let t = text(&mut c, ptr, len)?;
        let s: Status = serde_json::from_str(&t).map_err(|err| halt(&mut c, format!("its status isn't readable: {err}")))?;
        c.data_mut().io.status(s);
        Ok(())
    })
    .map_err(e)?;
    l.func_wrap("pilight", "progress", |mut c: Caller<Ctx<I>>, ptr: i32, len: i32| -> Result<(), wasmi::Error> {
        let t = text(&mut c, ptr, len)?;
        let p: Progress = serde_json::from_str(&t).map_err(|err| halt(&mut c, format!("its progress isn't readable: {err}")))?;
        c.data_mut().io.progress(p);
        Ok(())
    })
    .map_err(e)?;
    l.func_wrap("pilight", "job_done", |mut c: Caller<Ctx<I>>| {
        c.data_mut().job_running = false;
    })
    .map_err(e)?;
    Ok(l)
}

impl<I: Io + 'static> Plugin<I> {
    /// Load a plug-in: check its manifest and module, link it to `io`.
    pub fn load(manifest: Manifest, wasm: &[u8], io: I) -> Result<Self, String> {
        let name = manifest.name.clone();
        let bad = |why: String| format!("The {name} plug-in can't be loaded: {why}");
        let mut config = Config::default();
        config.consume_fuel(true);
        let engine = Engine::new(&config);
        let module = Module::new(&engine, wasm).map_err(|e| bad(e.to_string()))?;
        let limits = StoreLimitsBuilder::new().memory_size(MAX_MEMORY).memories(1).tables(4).instances(1).build();
        let ctx = Ctx { io, limits, call: Call::None, deadline: Instant::now() + CALL_TIME, job_running: false, told_refused: false, fault: None };
        let mut store = Store::new(&engine, ctx);
        store.limiter(|c| &mut c.limits);
        store.set_fuel(CALL_FUEL).map_err(|e| bad(e.to_string()))?;
        let instance: Instance = linker::<I>(&engine).map_err(&bad)?.instantiate_and_start(&mut store, &module).map_err(|e| bad(e.to_string()))?;
        let memory = instance.get_memory(&store, "memory").ok_or_else(|| bad("it has no memory export".into()))?;
        let need = |name: &str| bad(format!("it has no `{name}` function of the right kind"));
        let api: TypedFunc<(), i32> = instance.get_typed_func(&store, "pilight_api").map_err(|_| need("pilight_api"))?;
        let v = api.call(&mut store, ()).map_err(|e| bad(e.to_string()))?;
        if v as u32 != PLUGIN_API || manifest.plugin_api != PLUGIN_API {
            return Err(bad(format!("it is built for plug-in API {v}; this PiLight runs API {PLUGIN_API}")));
        }
        let alloc = instance.get_typed_func(&store, "pilight_alloc").map_err(|_| need("pilight_alloc"))?;
        let poll = instance.get_typed_func(&store, "poll").map_err(|_| need("poll"))?;
        // optional, but if present they must have the right shape
        macro_rules! opt {
            ($n:literal) => {
                match instance.get_export(&store, $n) {
                    None => None,
                    Some(_) => Some(instance.get_typed_func(&store, $n).map_err(|_| need($n))?),
                }
            };
        }
        Ok(Plugin {
            open: opt!("open"),
            line: opt!("line"),
            job: opt!("job"),
            stop: opt!("stop"),
            close: opt!("close"),
            manifest,
            store,
            memory,
            alloc,
            poll,
            dead: None,
        })
    }

    pub fn io(&mut self) -> &mut I {
        &mut self.store.data_mut().io
    }

    /// Why the plug-in was stopped, or `None` while it runs.
    pub fn fault(&self) -> Option<&Fault> {
        self.dead.as_ref()
    }

    /// Whether a job the plug-in was given is still running.
    pub fn job_running(&self) -> bool {
        self.store.data().job_running
    }

    fn die(&mut self, why: &str) -> Fault {
        let f = Fault(format!("The {} plug-in stopped working: {why}.", self.manifest.name));
        self.dead = Some(f.clone());
        self.store.data_mut().job_running = false;
        f
    }

    /// Run one export under the limits; any failure stops the plug-in for good.
    fn guard<T>(&mut self, call: Call, time: Duration, f: impl FnOnce(&mut Store<Ctx<I>>) -> Result<T, wasmi::Error>) -> Result<T, Fault> {
        if let Some(d) = &self.dead {
            return Err(d.clone());
        }
        {
            let d = self.store.data_mut();
            d.call = call;
            d.deadline = Instant::now() + time;
            d.fault = None;
        }
        let r = match self.store.set_fuel(CALL_FUEL) {
            Err(e) => Err(e.to_string()),
            Ok(()) => f(&mut self.store).map_err(|e| {
                if let Some(why) = self.store.data_mut().fault.take() {
                    why
                } else if e.as_trap_code() == Some(wasmi::TrapCode::OutOfFuel) {
                    "it ran too long without answering".into()
                } else {
                    format!("it failed ({e})")
                }
            }),
        };
        self.store.data_mut().call = Call::None;
        r.map_err(|why| self.die(&why))
    }

    /// Copy text into the plug-in's memory (it owns it from then on).
    fn pass(&mut self, s: &str) -> Result<(i32, i32), Fault> {
        let len = s.len();
        if len > MAX_MEMORY / 2 {
            return Err(Fault(format!("The job is too big for the {} plug-in.", self.manifest.name)));
        }
        let alloc = self.alloc;
        let ptr = self.guard(Call::None, CALL_TIME, |st| alloc.call(st, len as i32))?;
        let mem = self.memory;
        let at = ptr as u32 as usize;
        match mem.data_mut(&mut self.store).get_mut(at..at + len) {
            Some(dst) => {
                dst.copy_from_slice(s.as_bytes());
                Ok((ptr, len as i32))
            }
            None => Err(self.die("it gave PiLight room outside its memory")),
        }
    }

    fn quit_or_go(v: i32) -> Next {
        if v == 1 { Next::Quit } else { Next::Go }
    }

    pub fn open(&mut self) -> Result<Next, Fault> {
        match self.open {
            Some(f) => self.guard(Call::Command, CALL_TIME, |st| f.call(st, ())).map(Self::quit_or_go),
            None => Ok(Next::Go),
        }
    }

    pub fn line(&mut self, line: &str) -> Result<(), Fault> {
        let Some(f) = self.line else { return Ok(()) };
        let (p, n) = self.pass(line)?;
        self.guard(Call::Command, CALL_TIME, |st| f.call(st, (p, n)))
    }

    pub fn job(&mut self, lines: &[String]) -> Result<(), Fault> {
        let Some(f) = self.job else {
            self.io().console(Console::Error, "This plug-in doesn't run jobs.");
            return Ok(());
        };
        let (p, n) = self.pass(&lines.join("\n"))?;
        let d = self.store.data_mut();
        d.job_running = true;
        d.told_refused = false;
        self.guard(Call::Command, CALL_TIME, |st| f.call(st, (p, n)))
    }

    /// Stop the laser. The job is over whatever the plug-in does; if it fails, the caller closes the link.
    pub fn stop(&mut self) -> Result<(), Fault> {
        let r = match (self.stop, &self.dead) {
            (_, Some(d)) => Err(d.clone()),
            (Some(f), None) => self.guard(Call::Command, STOP_TIME, |st| f.call(st, ())),
            (None, None) => Ok(()),
        };
        self.store.data_mut().job_running = false;
        r
    }

    pub fn poll(&mut self) -> Result<Next, Fault> {
        let f = self.poll;
        self.guard(Call::Poll, CALL_TIME, |st| f.call(st, ())).map(Self::quit_or_go)
    }

    /// The connection is ending: let the plug-in leave the laser safe (if it still runs).
    pub fn close(&mut self) {
        if let Some(f) = self.close {
            let _ = self.guard(Call::Command, STOP_TIME, |st| f.call(st, ()));
        }
        self.store.data_mut().job_running = false;
    }
}
