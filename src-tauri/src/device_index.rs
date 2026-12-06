//! PiLight's online laser device index (docs/PIDEV.md §10.1): a list of `.pidev` packages in a public GitHub repo,
//! read only when the user asks (Look Online…). `index.json` is signed with PiLight's key (Ed25519; the signature is
//! `index.json.sig`, base64) and lists each package's SHA-256, so a package is used only if it is the one PiLight
//! listed. Manufacturers never hold keys: a package they sent is marked as theirs in the signed index.

use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde_json::Value;

type R<T> = Result<T, String>;

/// Where the index lives (the repo's files over HTTPS)
const INDEX_URL: &str = "https://raw.githubusercontent.com/stevemakeseverything/PiLight-devices/main/";

/// PiLight's index keys: Ed25519 public keys, raw 32 bytes in base64 (`npm run device-index -- new-key` prints one).
/// More than one lets a new key take over from an old one.
const INDEX_KEYS: &[&str] = &[
    // PiLight's key, made 2026-12-06 (the private half is kept by the maintainer, never in a repo)
    "2Uke5WQsN9G/fWJHoBxZ03w4YO1akMz0TrEaEvOmNI0=",
];

const MAX_INDEX: u64 = 4 << 20;
const MAX_PACKAGE: u64 = 32 << 20;

/// The last index that passed its signature check: packages are fetched only from it.
static LAST: Mutex<Option<Value>> = Mutex::new(None);

fn base() -> String {
    // a test index (a folder or another address) in debug builds only
    let given = if cfg!(debug_assertions) { std::env::var("PILIGHT_DEVICE_INDEX").ok().filter(|u| !u.is_empty()) } else { None };
    let mut b = given.unwrap_or_else(|| INDEX_URL.to_string());
    if !b.ends_with('/') {
        b.push('/');
    }
    b
}

fn keys() -> Vec<Vec<u8>> {
    let mut ks: Vec<String> = INDEX_KEYS.iter().map(|k| k.to_string()).collect();
    if cfg!(debug_assertions) {
        if let Ok(k) = std::env::var("PILIGHT_DEVICE_INDEX_KEY") {
            ks.push(k);
        }
    }
    ks.iter().filter_map(|k| base64::engine::general_purpose::STANDARD.decode(k.trim()).ok()).filter(|k| k.len() == 32).collect()
}

fn get(rel: &str, max: u64) -> R<Vec<u8>> {
    let b = base();
    let mut out = Vec::new();
    if b.starts_with("http://") || b.starts_with("https://") {
        let res = ureq::get(&format!("{b}{rel}")).timeout(Duration::from_secs(30)).call().map_err(|e| match e {
            ureq::Error::Status(404, _) => format!("PiLight's device list has no {rel}"),
            ureq::Error::Status(c, _) => format!("PiLight's device list answered {c} for {rel}"),
            e => format!("Couldn't reach PiLight's device list: {e}"),
        })?;
        res.into_reader().take(max + 1).read_to_end(&mut out).map_err(|e| e.to_string())?;
    } else {
        std::fs::File::open(format!("{b}{rel}")).and_then(|f| f.take(max + 1).read_to_end(&mut out)).map_err(|e| format!("{rel}: {e}"))?;
    }
    if out.len() as u64 > max {
        return Err(format!("{rel} is too big"));
    }
    Ok(out)
}

/// The index, if its signature is from one of `keys`.
pub fn verify_index(index: &[u8], sig_b64: &[u8], keys: &[Vec<u8>]) -> R<Value> {
    if keys.is_empty() {
        return Err("This PiLight has no key for the online device list yet.".into());
    }
    let sig = base64::engine::general_purpose::STANDARD
        .decode(String::from_utf8_lossy(sig_b64).trim())
        .map_err(|_| "The device list's signature can't be read.".to_string())?;
    if !keys.iter().any(|k| UnparsedPublicKey::new(&ED25519, k).verify(index, &sig).is_ok()) {
        return Err("The device list isn't signed by PiLight, so it wasn't used.".into());
    }
    let v: Value = serde_json::from_slice(index).map_err(|e| format!("The device list can't be read: {e}"))?;
    if v.get("format").and_then(Value::as_u64) != Some(1) || !v.get("packages").map(Value::is_array).unwrap_or(false) {
        return Err("The device list is in a format this PiLight doesn't know. A newer PiLight may read it.".into());
    }
    Ok(v)
}

/// The package `file` from `index`, if its size and SHA-256 are the ones listed.
pub fn check_package(index: &Value, file: &str, bytes: &[u8]) -> R<()> {
    let e = listed(index, file)?;
    if e.get("size").and_then(Value::as_u64) != Some(bytes.len() as u64) {
        return Err(format!("{file} isn't the size the device list says"));
    }
    let want = e.get("sha256").and_then(Value::as_str).unwrap_or("");
    let got: String = ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect();
    if !want.eq_ignore_ascii_case(&got) {
        return Err(format!("{file} isn't the file the device list names (its checksum differs), so it wasn't used"));
    }
    Ok(())
}

fn listed<'a>(index: &'a Value, file: &str) -> R<&'a Value> {
    let ok_name = file.starts_with("packages/")
        && file.ends_with(".pidev")
        && file["packages/".len()..].bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        && !file.contains("..");
    if !ok_name {
        return Err(format!("\"{file}\" isn't a package name PiLight accepts"));
    }
    index["packages"]
        .as_array()
        .and_then(|ps| ps.iter().find(|p| p.get("file").and_then(Value::as_str) == Some(file)))
        .ok_or_else(|| format!("{file} isn't in the device list"))
}

/// Look Online…: the signed index (its packages: id, manufacturer, model, version, from, file, size, sha256 …).
#[tauri::command]
pub async fn device_index_fetch() -> R<Value> {
    tauri::async_runtime::spawn_blocking(|| {
        let index = get("index.json", MAX_INDEX)?;
        let sig = get("index.json.sig", 4096)?;
        let v = verify_index(&index, &sig, &keys())?;
        *LAST.lock().unwrap() = Some(v.clone());
        Ok(v)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One package from the last checked index, as base64, after its size and checksum are checked.
#[tauri::command]
pub async fn device_package_fetch(file: String) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let index = LAST.lock().unwrap().clone().ok_or("Read the device list first.")?;
        let size = listed(&index, &file)?.get("size").and_then(Value::as_u64).unwrap_or(MAX_PACKAGE).min(MAX_PACKAGE);
        let bytes = get(&file, size)?;
        check_package(&index, &file, &bytes)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn pair(seed: u8) -> Ed25519KeyPair {
        Ed25519KeyPair::from_seed_unchecked(&[seed; 32]).unwrap()
    }

    #[test]
    fn index_needs_pilights_signature() {
        let (k, other) = (pair(1), pair(2));
        let pk = vec![k.public_key().as_ref().to_vec()];
        let pkg = b"PK zip bytes";
        let sha: String = ring::digest::digest(&ring::digest::SHA256, pkg).as_ref().iter().map(|b| format!("{b:02x}")).collect();
        let index = format!(r#"{{"format":1,"packages":[{{"id":"com.x.y","file":"packages/com.x.y-1.0.pidev","size":{},"sha256":"{sha}"}}]}}"#, pkg.len());
        let sign = |kp: &Ed25519KeyPair, b: &[u8]| base64::engine::general_purpose::STANDARD.encode(kp.sign(b).as_ref());
        let v = verify_index(index.as_bytes(), sign(&k, index.as_bytes()).as_bytes(), &pk).unwrap();
        assert!(verify_index(index.as_bytes(), sign(&other, index.as_bytes()).as_bytes(), &pk).is_err(), "another key");
        let changed = index.replace("com.x.y\"", "com.x.z\"");
        assert!(verify_index(changed.as_bytes(), sign(&k, index.as_bytes()).as_bytes(), &pk).is_err(), "a changed index");
        assert!(verify_index(index.as_bytes(), sign(&k, index.as_bytes()).as_bytes(), &[]).unwrap_err().contains("no key"));
        let f = "packages/com.x.y-1.0.pidev";
        check_package(&v, f, pkg).unwrap();
        assert!(check_package(&v, f, b"PK zip bytez").unwrap_err().contains("checksum"));
        assert!(check_package(&v, f, b"short").unwrap_err().contains("size"));
        assert!(check_package(&v, "packages/other.pidev", pkg).unwrap_err().contains("isn't in"));
        assert!(check_package(&v, "packages/../x.pidev", pkg).unwrap_err().contains("isn't a package name"));
        let v2 = r#"{"format":2,"packages":[]}"#;
        assert!(verify_index(v2.as_bytes(), sign(&k, v2.as_bytes()).as_bytes(), &pk).unwrap_err().contains("newer PiLight"));
    }

    #[test]
    fn reads_what_the_index_script_signs() {
        // signed by scripts/device-index.ts (Node's Ed25519) with a throwaway key
        let pk = base64::engine::general_purpose::STANDARD.decode("0Zv0bmmmVrKMAWuCD6w11K5lQEj50NlG5NEsvYjPQbA=").unwrap();
        let sig = b"GxSNWvhABSqWqEzOHgx+ntsPAEGqSTgv03Wc4gaY20xQX+Z7WX02H8RBzwLnAyAXJLkrEpxdecR7MPJg7C8eCQ==\n";
        verify_index(b"{\"format\":1,\"packages\":[]}\n", sig, &[pk]).unwrap();
    }
}
