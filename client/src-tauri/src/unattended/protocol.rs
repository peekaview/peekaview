//! Messages between the PeekaView service and its clients. Windows: a named pipe between the
//! service (LocalSystem), the helper in the console session and the user's app. macOS: a Unix socket
//! between the daemon (root), the agents (login window: root, user session: the user) and the app.
//!
//! Every message is a little-endian u32 length followed by that many bytes of JSON. Both sides
//! parse strictly: unknown message types and unknown fields are rejected, and nothing longer than
//! [`MAX`] is read – the pipe leads into a SYSTEM process.

use std::io::{self, Read, Write};

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::pin_guard::{Failure, Gate};

/// Largest message in either direction.
pub const MAX: usize = 64 * 1024;

/// What a client asks the service for.
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "t", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Request {
    // struct variants (not unit variants): only these reject unknown fields when tagged
    /// Strg+Alt+Entf (secure attention sequence). Only the SYSTEM helper may ask for it.
    Sas {},
    /// Is the service running, which version, does a helper run in the console session?
    Status {},
    /// The links for access without sign-in changed (written by the elevated install step).
    Reload {},
    /// Stop serving these links (ids) right away: they were deleted, renewed or got another PIN.
    /// Giving access up needs no administrator, handing over the new version does.
    Withdraw { rooms: Vec<String> },
    /// Unlock a link (id) that is locked after too many wrong PINs.
    Unlock { room: String },
    /// macOS: the links for the agent (it may run as a user who must not read the store file).
    /// Only for PeekaView itself (code signature checked).
    Links {},
    /// macOS: may a PIN be tried on this link (id)? A wrong / the right one was entered. The daemon
    /// counts: the agent runs as the user on the screen, who must not be able to change the
    /// counters. Only for the agent.
    PinGate { room: String },
    PinWrong { room: String },
    PinRight { room: String },
    /// macOS: an entry for the access log (written by the daemon). Only for PeekaView itself.
    Log { link: String, viewer: String, event: String },
    /// macOS: restart the Mac; with a FileVault user's name and password as authenticated restart
    /// (`fdesetup authrestart`). Only for PeekaView itself. Never logged.
    Restart {
        #[serde(default)]
        user: Option<String>,
        #[serde(default)]
        password: Option<String>,
    },
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "t", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Response {
    Ok {},
    Error { message: String },
    Status {
        version: String,
        helper: bool,
        session: u32,
        rooms: u32,
        /// links (ids) locked after too many wrong PINs
        #[serde(default)]
        locked: Vec<String>,
        /// macOS: FileVault is on (after a restart the Mac waits for the password before anything runs)
        #[serde(default)]
        filevault: bool,
        /// macOS: `fdesetup authrestart` is possible
        #[serde(default)]
        authrestart: bool,
    },
    Links { store: super::store::Store },
    PinGate { gate: Gate },
    PinWrong { failure: Failure },
}

impl std::fmt::Debug for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // never the password (a request may end up in an error message)
        match self {
            Request::Sas {} => f.write_str("Sas"),
            Request::Status {} => f.write_str("Status"),
            Request::Reload {} => f.write_str("Reload"),
            Request::Links {} => f.write_str("Links"),
            Request::Withdraw { rooms } => write!(f, "Withdraw {rooms:?}"),
            Request::Unlock { room } => write!(f, "Unlock {room:?}"),
            Request::PinGate { .. } => f.write_str("PinGate"),
            Request::PinWrong { .. } => f.write_str("PinWrong"),
            Request::PinRight { .. } => f.write_str("PinRight"),
            Request::Log { .. } => f.write_str("Log"),
            Request::Restart { user, password } => write!(f, "Restart {{ user: {}, password: {} }}", user.is_some(), password.is_some()),
        }
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
/// Who connects to the macOS daemon (checked on the socket, see `mac::peer`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Caller {
    /// runs as root (the elevated setup step, or the agent at the login window)
    pub root: bool,
    /// PeekaView's agent for the session on the screen: signed like the daemon, the installed copy,
    /// and the user who owns the console
    pub agent: bool,
    /// PeekaView itself, run by the user who owns the console: the app, or the agent
    pub app: bool,
}

/// May `caller` make `req` of the macOS daemon? The links (with keys and PIN hashes), counting
/// PINs, the log and restarting are only for the agent on the screen; giving links up and unlocking
/// them for the app of the user on the screen; reloading only for root.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn permitted(req: &Request, caller: Caller) -> bool {
    match req {
        Request::Status {} => true,
        Request::Reload {} => caller.root,
        Request::Withdraw { .. } | Request::Unlock { .. } => caller.app,
        Request::Links {} | Request::Log { .. } | Request::Restart { .. } => caller.agent,
        Request::PinGate { .. } | Request::PinWrong { .. } | Request::PinRight { .. } => caller.agent,
        // Strg+Alt+Entf does not exist on a Mac
        Request::Sas {} => false,
    }
}

/// Who is a connecting process? `signed`: its code signature satisfies the daemon's own
/// requirement; `installed`: it runs from the installed copy; `uid`/`console`: its user and the
/// owner of the console.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn identify(signed: bool, installed: bool, uid: u32, console: Option<u32>) -> Caller {
    let app = signed && console == Some(uid);
    Caller { root: uid == 0, agent: app && installed, app }
}

/// The bytes of one message on the pipe.
pub fn encode<T: Serialize>(msg: &T) -> Vec<u8> {
    let body = serde_json::to_vec(msg).expect("serializable message");
    let mut out = Vec::with_capacity(body.len() + 4);
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    out
}

pub fn write<T: Serialize>(w: &mut impl Write, msg: &T) -> io::Result<()> {
    let bytes = encode(msg);
    if bytes.len() - 4 > MAX {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "message too long"));
    }
    w.write_all(&bytes)?;
    w.flush()
}

/// Reads one message; anything too long or malformed is an error (the connection is closed then).
pub fn read<T: DeserializeOwned>(r: &mut impl Read) -> io::Result<T> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len)?;
    let len = u32::from_le_bytes(len) as usize;
    if len == 0 || len > MAX {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "bad message length"));
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body)?;
    serde_json::from_slice(&body).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let log = Request::Log { link: "Büro".into(), viewer: "Anna".into(), event: "verbunden".into() };
        let restart = Request::Restart { user: Some("anna".into()), password: Some("geheim".into()) };
        let room = || "r1".to_string();
        let links = [Request::Withdraw { rooms: vec![room()] }, Request::Unlock { room: room() }];
        let pins = [Request::PinGate { room: room() }, Request::PinWrong { room: room() }, Request::PinRight { room: room() }];
        for req in [Request::Sas {}, Request::Status {}, Request::Reload {}, Request::Links {}, log, restart].into_iter().chain(links).chain(pins) {
            let bytes = encode(&req);
            assert_eq!(u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize, bytes.len() - 4);
            assert_eq!(read::<Request>(&mut &bytes[..]).unwrap(), req);
        }
        let status = Response::Status { version: "2.0.0".into(), helper: true, session: 1, rooms: 2, locked: vec!["r1".into()], filevault: true, authrestart: false };
        assert!(matches!(read::<Response>(&mut &encode(&status)[..]).unwrap(), Response::Status { filevault: true, rooms: 2, locked, .. } if locked == ["r1"]));
        for gate in [Gate::Open, Gate::Wait(3), Gate::Locked] {
            let bytes = encode(&Response::PinGate { gate });
            assert!(matches!(read::<Response>(&mut &bytes[..]).unwrap(), Response::PinGate { gate: g } if g == gate));
        }
        // an older service without the macOS fields
        let old = framed(r#"{"t":"status","version":"1","helper":false,"session":0,"rooms":0}"#);
        assert!(matches!(read::<Response>(&mut &old[..]).unwrap(), Response::Status { filevault: false, .. }));
        // a restart without credentials
        assert_eq!(read::<Request>(&mut &framed(r#"{"t":"restart"}"#)[..]).unwrap(), Request::Restart { user: None, password: None });
        assert_eq!(std::str::from_utf8(&encode(&Request::Sas {})[4..]).unwrap(), r#"{"t":"sas"}"#);
    }

    fn framed(json: &str) -> Vec<u8> {
        let mut out = (json.len() as u32).to_le_bytes().to_vec();
        out.extend_from_slice(json.as_bytes());
        out
    }

    #[test]
    fn rejects_unknown_types_and_fields() {
        assert!(read::<Request>(&mut &framed(r#"{"t":"exec","cmd":"calc"}"#)[..]).is_err());
        assert!(read::<Request>(&mut &framed(r#"{"t":"sas","session":2}"#)[..]).is_err());
        assert!(read::<Request>(&mut &framed(r#"{}"#)[..]).is_err());
        assert!(read::<Request>(&mut &framed(r#"not json"#)[..]).is_err());
        assert!(read::<Request>(&mut &framed(r#"{"t":"links","all":true}"#)[..]).is_err());
        assert!(read::<Request>(&mut &framed(r#"{"t":"restart","password":"x","cmd":"rm"}"#)[..]).is_err());
        assert!(read::<Request>(&mut &framed(r#"{"t":"log","link":"a","viewer":"b"}"#)[..]).is_err(), "missing field");
    }

    #[test]
    fn mac_daemon_rules() {
        let nobody = Caller::default();
        let root = Caller { root: true, ..nobody };
        let app = Caller { app: true, ..nobody };
        let agent = Caller { agent: true, app: true, ..nobody };
        let room = || "r1".to_string();
        let (gate, wrong, right) = (Request::PinGate { room: room() }, Request::PinWrong { room: room() }, Request::PinRight { room: room() });
        let restart = Request::Restart { user: None, password: None };
        let log = Request::Log { link: String::new(), viewer: String::new(), event: String::new() };
        assert!(permitted(&Request::Status {}, nobody));
        for req in [&Request::Links {}, &log, &restart, &gate, &wrong, &right] {
            assert!(!permitted(req, nobody), "{req:?}");
            assert!(!permitted(req, app), "the app in /Applications is not the agent: {req:?}");
            assert!(!permitted(req, root), "root alone is not the agent: {req:?}");
            assert!(permitted(req, agent), "{req:?}");
        }
        for req in [&Request::Withdraw { rooms: vec![room()] }, &Request::Unlock { room: room() }] {
            assert!(!permitted(req, nobody), "another program on this Mac: {req:?}");
            assert!(permitted(req, app), "{req:?}");
        }
        assert!(permitted(&Request::Reload {}, root));
        assert!(!permitted(&Request::Reload {}, agent));
        assert!(!permitted(&Request::Sas {}, Caller { root: true, agent: true, app: true }));
    }

    #[test]
    fn only_the_console_users_signed_agent() {
        let who = |signed, installed, uid, console| {
            let c = identify(signed, installed, uid, console);
            (c.app, c.agent)
        };
        assert_eq!(who(true, true, 501, Some(501)), (true, true));
        assert_eq!(who(true, true, 0, Some(0)), (true, true), "login window");
        assert_eq!(who(true, true, 502, Some(501)), (false, false), "another user's session (fast user switching)");
        assert_eq!(who(false, true, 501, Some(501)), (false, false), "not signed like the daemon");
        assert_eq!(who(true, false, 501, Some(501)), (true, false), "the app in /Applications, not the agent");
        assert_eq!(who(true, true, 501, None), (false, false));
    }

    #[test]
    fn passwords_stay_out_of_debug_output() {
        let s = format!("{:?}", Request::Restart { user: Some("anna".into()), password: Some("geheim".into()) });
        assert!(!s.contains("geheim") && !s.contains("anna"), "{s}");
    }

    #[test]
    fn rejects_bad_lengths() {
        let mut huge = ((MAX + 1) as u32).to_le_bytes().to_vec();
        huge.extend(std::iter::repeat_n(b' ', 16));
        assert!(read::<Request>(&mut &huge[..]).is_err());
        assert!(read::<Request>(&mut &0u32.to_le_bytes()[..]).is_err());
        // announced more than arrives
        let mut short = framed(r#"{"t":"sas"}"#);
        short.truncate(8);
        assert!(read::<Request>(&mut &short[..]).is_err());
    }
}
