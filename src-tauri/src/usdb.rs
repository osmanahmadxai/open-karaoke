//! UltraStar song files from USDB (usdb.animux.de): syllable-timed lyrics
//! with the exact note of every syllable, written by the UltraStar community.
//!
//! USDB needs a (free) account. The user's login is kept on this computer
//! only (`usdb.json` in the app's data folder) and sent only to USDB. The
//! requests mirror the open-source USDB Syncer: log in with the site's login
//! form, search with its song list form, read a song's text file from its
//! "get txt" page.
use crate::meta::{clean_title, primary_artist};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const BASE: &str = "https://usdb.animux.de/index.php";
const NOT_LOGGED_IN: &str = "You are not logged in";
const LOGIN_INVALID: &str = "Login or Password invalid";

#[derive(Serialize, Deserialize, Clone)]
struct Account {
    user: String,
    pass: String,
}

/// A song found on USDB, with its UltraStar text file.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UsdbSong {
    pub id: u32,
    pub artist: String,
    pub title: String,
    pub txt: String,
}

#[derive(Debug, Clone)]
struct Hit {
    id: u32,
    artist: String,
    title: String,
}

/// Session cookie of the current login.
static COOKIE: Mutex<Option<String>> = Mutex::new(None);

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("Open Karaoke/", env!("CARGO_PKG_VERSION"), " (open-source karaoke)"))
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(30))
        // The login answers with its cookie before redirecting: keep it.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("http client")
}

fn account_file(data: &Path) -> PathBuf {
    data.join("usdb.json")
}

fn load(data: &Path) -> Option<Account> {
    serde_json::from_slice(&std::fs::read(account_file(data)).ok()?).ok()
}

/// The USDB user name, if an account is set up.
pub fn account(data: &Path) -> Option<String> {
    load(data).map(|a| a.user)
}

pub fn forget(data: &Path) {
    let _ = std::fs::remove_file(account_file(data));
    *COOKIE.lock().unwrap() = None;
}

fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn form(fields: &[(&str, &str)]) -> String {
    fields.iter().map(|(k, v)| format!("{}={}", encode(k), encode(v))).collect::<Vec<_>>().join("&")
}

/// Decode HTML entities (USDB escapes titles and the song text).
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest[..rest.len().min(12)].find(';') else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    unescape(out.trim())
}

/// Log in and return the session cookie.
async fn login(acc: &Account) -> Result<String, String> {
    let resp = client()
        .post(BASE)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form(&[("user", &acc.user), ("pass", &acc.pass), ("login", "Login")]))
        .send()
        .await
        .map_err(|e| format!("USDB is unreachable: {e}"))?;
    let cookies: Vec<String> = resp
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|v| v.split(';').next())
        .map(|v| v.trim().to_string())
        .collect();
    let page = String::from_utf8_lossy(&resp.bytes().await.map_err(|e| e.to_string())?).into_owned();
    if page.contains(LOGIN_INVALID) {
        return Err("USDB: wrong user name or password.".into());
    }
    if cookies.is_empty() {
        return Err("USDB did not open a session.".into());
    }
    Ok(cookies.join("; "))
}

/// Check the account, and remember it if it works.
pub async fn sign_in(data: &Path, user: &str, pass: &str) -> Result<String, String> {
    let acc = Account { user: user.trim().to_string(), pass: pass.to_string() };
    if acc.user.is_empty() || acc.pass.is_empty() {
        return Err("Enter your USDB user name and password.".into());
    }
    let cookie = login(&acc).await?;
    // A page that needs a login proves the session works.
    let check = fetch(&cookie, "link=gettxt&id=1", form(&[("wd", "1")])).await?;
    if check.contains(NOT_LOGGED_IN) {
        return Err("USDB refused the login.".into());
    }
    *COOKIE.lock().unwrap() = Some(cookie);
    std::fs::create_dir_all(data).map_err(|e| e.to_string())?;
    std::fs::write(account_file(data), serde_json::to_vec(&acc).unwrap()).map_err(|e| e.to_string())?;
    Ok(acc.user)
}

async fn fetch(cookie: &str, query: &str, body: String) -> Result<String, String> {
    let resp = client()
        .post(format!("{BASE}?{query}"))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Cookie", cookie)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("USDB is unreachable: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("USDB answered {}", resp.status()));
    }
    Ok(String::from_utf8_lossy(&resp.bytes().await.map_err(|e| e.to_string())?).into_owned())
}

/// A USDB page, logging in (again) when the session is missing or expired.
async fn page(data: &Path, query: &str, body: String) -> Result<String, String> {
    let acc = load(data).ok_or("No USDB account set up.")?;
    let cached = COOKIE.lock().unwrap().clone();
    if let Some(cookie) = cached {
        let p = fetch(&cookie, query, body.clone()).await?;
        if !p.contains(NOT_LOGGED_IN) {
            return Ok(p);
        }
    }
    let cookie = login(&acc).await?;
    *COOKIE.lock().unwrap() = Some(cookie.clone());
    let p = fetch(&cookie, query, body).await?;
    if p.contains(NOT_LOGGED_IN) {
        return Err("USDB refused the login.".into());
    }
    Ok(p)
}

/// Rows of USDB's song list: id, artist, title.
fn parse_list(html: &str) -> Vec<Hit> {
    let mut hits = Vec::new();
    for chunk in html.split("data-songid=\"").skip(1) {
        let Some(id) = chunk.split('"').next().and_then(|s| s.parse().ok()) else { continue };
        let row = &chunk[..chunk.find("</tr>").unwrap_or(chunk.len())];
        let cells: Vec<String> = row.split("<td").skip(1).map(|c| strip_tags(&format!("<td{}", c.split("</td>").next().unwrap_or("")))).collect();
        // [sample, cover, artist, title, genre, year, edition, golden, language, ...]
        if cells.len() >= 4 {
            hits.push(Hit { id, artist: cells[2].clone(), title: cells[3].clone() });
        }
    }
    hits
}

async fn search(data: &Path, artist: &str, title: &str) -> Result<Vec<Hit>, String> {
    let body = form(&[("interpret", artist), ("title", title), ("details", "1"), ("limit", "100"), ("order", "rating"), ("ud", "desc"), ("start", "0")]);
    Ok(parse_list(&page(data, "link=list", body).await?))
}

/// Lowercase letters and digits only, accents removed.
fn norm(s: &str) -> String {
    s.chars()
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            c => c,
        })
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// How well a USDB entry matches the song; 0 = not this song.
fn score(hit: &Hit, artist: &str, title: &str) -> u32 {
    let (ht, t) = (norm(&clean_title(&hit.title)), norm(title));
    let (ha, a) = (norm(&hit.artist), norm(artist));
    if ht.is_empty() || t.is_empty() {
        return 0;
    }
    let title_score = if ht == t { 4 } else if ht.contains(&t) || t.contains(&ht) { 2 } else { return 0 };
    let artist_score = if ha == a { 3 } else if !a.is_empty() && (ha.contains(&a) || a.contains(&ha)) { 2 } else { 0 };
    if artist_score == 0 {
        return 0;
    }
    title_score + artist_score
}

/// The best USDB song for this artist and title, with its text file.
pub async fn find(data: &Path, artist: &str, title: &str) -> Result<Option<UsdbSong>, String> {
    let title_c = clean_title(title);
    let artist_c = primary_artist(artist);
    let mut best: Option<(u32, Hit)> = None;
    // Exact fields first, then looser searches (accents and spellings differ).
    for (a, t) in [(artist_c.as_str(), title_c.as_str()), ("", title_c.as_str()), (artist_c.as_str(), "")] {
        for hit in search(data, a, t).await? {
            let s = score(&hit, artist, &title_c).max(score(&hit, &artist_c, &title_c));
            // Results come best-rated first: keep the first of equal scores.
            if s > 0 && best.as_ref().map(|b| s > b.0).unwrap_or(true) {
                best = Some((s, hit));
            }
        }
        if best.as_ref().map(|b| b.0 >= 6).unwrap_or(false) {
            break;
        }
    }
    let Some((_, hit)) = best else { return Ok(None) };
    let html = page(data, &format!("link=gettxt&id={}", hit.id), form(&[("wd", "1")])).await?;
    let txt = html
        .find("<textarea")
        .and_then(|i| html[i..].find('>').map(|j| i + j + 1))
        .and_then(|start| html[start..].find("</textarea>").map(|end| unescape(&html[start..start + end])))
        .ok_or("USDB returned no song file.")?;
    if !txt.contains("#BPM") {
        return Err("USDB returned an unreadable song file.".into());
    }
    Ok(Some(UsdbSong { id: hit.id, artist: hit.artist, title: hit.title, txt }))
}

#[derive(Serialize, Deserialize)]
struct Cached {
    /// Unix seconds of the lookup.
    at: u64,
    song: Option<UsdbSong>,
}

/// Songs without an UltraStar file are looked up again after this long.
const RETRY_MISSING: u64 = 14 * 24 * 3600;

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// `find`, remembered on disk (`usdb/` in the app data) so a song is looked
/// up once; `refresh` asks USDB again.
pub async fn find_cached(data: &Path, artist: &str, title: &str, refresh: bool) -> Result<Option<UsdbSong>, String> {
    use sha2::{Digest, Sha256};
    let dir = data.join("usdb");
    let key: String = Sha256::digest(format!("{}|{}", norm(&primary_artist(artist)), norm(&clean_title(title))).as_bytes())
        .iter()
        .take(10)
        .map(|b| format!("{b:02x}"))
        .collect();
    let path = dir.join(format!("{key}.json"));
    if !refresh {
        if let Some(c) = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Cached>(&b).ok()) {
            if c.song.is_some() || now().saturating_sub(c.at) < RETRY_MISSING {
                return Ok(c.song);
            }
        }
    }
    let song = find(data, artist, title).await?;
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&path, serde_json::to_vec(&Cached { at: now(), song: song.clone() }).unwrap_or_default());
    Ok(song)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_list_rows() {
        let html = "<tr class=\"list_tr1\"  data-songid=\"1994\" data-lastchange=\"1\"><td></td><td><img src=\"x\"></td><td>Psy</td>\n<td><a href=\"?link=detail&id=1994\">Gangnam Style</a></td>\n<td>Pop</td></tr>";
        let hits = parse_list(html);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, 1994);
        assert_eq!(hits[0].artist, "Psy");
        assert_eq!(hits[0].title, "Gangnam Style");
    }

    #[test]
    fn matches_songs() {
        let hit = Hit { id: 1, artist: "Joe Dassin".into(), title: "Les Champs-Elysees".into() };
        assert!(score(&hit, "Joe Dassin", "Les Champs-Élysées") >= 6);
        assert_eq!(score(&hit, "Someone Else", "Les Champs-Élysées"), 0);
        assert_eq!(unescape("Rock &amp; Roll &#039;n&#x27;"), "Rock & Roll 'n'");
    }
}
