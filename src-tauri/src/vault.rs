// 密码本：独立加密文件 vault.dat（pet.ini 同目录，不进明文 stash/、不进 pet.ini）。
// 主密码经 PBKDF2-HMAC-SHA256（600k 轮）派生密钥，ChaCha20 加密 + HMAC-SHA256 认证
// （encrypt-then-MAC）。忘主密码无法找回——无后门，界面明示。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const ITERS: u32 = 600_000;

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct VaultEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub account: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub ts: i64,
}

#[derive(Serialize, Deserialize)]
struct VaultFile {
    v: u32,
    iters: u32,
    salt: String,  // hex 16B
    nonce: String, // hex 12B
    ct: String,    // hex
    tag: String,   // hex HMAC(salt|nonce|ct)
}

pub struct VaultState {
    pub key: Option<[u8; 32]>,
    pub entries: Vec<VaultEntry>,
    pub last_active_ms: i64,
    pub fails: u32,
    pub lockout_until_ms: i64,
}

pub fn state() -> &'static Mutex<VaultState> {
    static S: OnceLock<Mutex<VaultState>> = OnceLock::new();
    S.get_or_init(|| {
        Mutex::new(VaultState {
            key: None,
            entries: Vec::new(),
            last_active_ms: 0,
            fails: 0,
            lockout_until_ms: 0,
        })
    })
}

pub fn vault_path(cfg_path: &Path) -> PathBuf {
    cfg_path
        .parent()
        .map(|d| d.join("vault.dat"))
        .unwrap_or_else(|| PathBuf::from("vault.dat"))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    #[cfg(windows)]
    {
        use windows::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
        let mut buf = vec![0u8; n];
        let st = unsafe { BCryptGenRandom(None, &mut buf, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
        if st.is_ok() {
            return buf;
        }
    }
    #[cfg(not(windows))]
    {
        use std::io::Read;
        let mut buf = vec![0u8; n];
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            if f.read_exact(&mut buf).is_ok() {
                return buf;
            }
        }
    }
    // 兜底（理论上到不了）：时间+pid+地址哈希链
    let mut out = Vec::new();
    let mut seed = format!("{}-{}-{:p}", now_ms(), std::process::id(), &out);
    while out.len() < n {
        let mut h = Sha256::new();
        h.update(seed.as_bytes());
        let d = h.finalize();
        out.extend_from_slice(&d);
        seed = hex::encode(d);
    }
    out.truncate(n);
    out
}

fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        let mut h = Sha256::new();
        h.update(key);
        k[..32].copy_from_slice(&h.finalize());
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let ipad: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    let mut h = Sha256::new();
    h.update(&ipad);
    for p in parts {
        h.update(p);
    }
    let inner = h.finalize();
    let mut h2 = Sha256::new();
    h2.update(&opad);
    h2.update(inner);
    h2.finalize().into()
}

pub fn derive_key(password: &str, salt: &[u8], iters: u32) -> [u8; 32] {
    // PBKDF2-HMAC-SHA256，单块 32B
    let mut msg = salt.to_vec();
    msg.extend_from_slice(&1u32.to_be_bytes());
    let mut u = hmac_sha256(password.as_bytes(), &[&msg]);
    let mut out = u;
    for _ in 1..iters.max(1) {
        u = hmac_sha256(password.as_bytes(), &[&u]);
        for i in 0..32 {
            out[i] ^= u[i];
        }
    }
    out
}

fn chacha20_block(key: &[u8; 32], nonce: &[u8; 12], counter: u32) -> [u8; 64] {
    let consts: [u32; 4] = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
    let mut st = [0u32; 16];
    st[..4].copy_from_slice(&consts);
    for i in 0..8 {
        st[4 + i] = u32::from_le_bytes(key[i * 4..i * 4 + 4].try_into().unwrap());
    }
    st[12] = counter;
    for i in 0..3 {
        st[13 + i] = u32::from_le_bytes(nonce[i * 4..i * 4 + 4].try_into().unwrap());
    }
    let orig = st;
    fn qr(st: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
        st[a] = st[a].wrapping_add(st[b]);
        st[d] = (st[d] ^ st[a]).rotate_left(16);
        st[c] = st[c].wrapping_add(st[d]);
        st[b] = (st[b] ^ st[c]).rotate_left(12);
        st[a] = st[a].wrapping_add(st[b]);
        st[d] = (st[d] ^ st[a]).rotate_left(8);
        st[c] = st[c].wrapping_add(st[d]);
        st[b] = (st[b] ^ st[c]).rotate_left(7);
    }
    for _ in 0..10 {
        qr(&mut st, 0, 4, 8, 12);
        qr(&mut st, 1, 5, 9, 13);
        qr(&mut st, 2, 6, 10, 14);
        qr(&mut st, 3, 7, 11, 15);
        qr(&mut st, 0, 5, 10, 15);
        qr(&mut st, 1, 6, 11, 12);
        qr(&mut st, 2, 7, 8, 13);
        qr(&mut st, 3, 4, 9, 14);
    }
    let mut out = [0u8; 64];
    for i in 0..16 {
        out[i * 4..i * 4 + 4].copy_from_slice(&st[i].wrapping_add(orig[i]).to_le_bytes());
    }
    out
}

fn chacha20_xor(key: &[u8; 32], nonce: &[u8; 12], data: &mut [u8]) {
    for (i, chunk) in data.chunks_mut(64).enumerate() {
        let ks = chacha20_block(key, nonce, i as u32);
        for (j, b) in chunk.iter_mut().enumerate() {
            *b ^= ks[j];
        }
    }
}

pub fn encrypt_entries(
    key: &[u8; 32],
    salt: &[u8],
    entries: &[VaultEntry],
) -> Result<String, String> {
    let plain = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
    let nonce_v = random_bytes(12);
    let nonce: [u8; 12] = nonce_v.clone().try_into().unwrap();
    let mut ct = plain;
    chacha20_xor(key, &nonce, &mut ct);
    let tag = hmac_sha256(key, &[salt, &nonce, &ct]);
    let f = VaultFile {
        v: 1,
        iters: ITERS,
        salt: hex::encode(salt),
        nonce: hex::encode(nonce),
        ct: hex::encode(&ct),
        tag: hex::encode(tag),
    };
    serde_json::to_string(&f).map_err(|e| e.to_string())
}

pub fn decrypt_file(password: &str, text: &str) -> Result<([u8; 32], Vec<u8>, Vec<VaultEntry>), String> {
    let f: VaultFile = serde_json::from_str(text).map_err(|_| "密码本文件损坏或不是备份文件".to_string())?;
    if f.v != 1 {
        return Err("密码本版本不支持".into());
    }
    let salt = hex::decode(&f.salt).map_err(|_| "文件损坏".to_string())?;
    let nonce_v = hex::decode(&f.nonce).map_err(|_| "文件损坏".to_string())?;
    let nonce: [u8; 12] = nonce_v.try_into().map_err(|_| "文件损坏".to_string())?;
    let mut ct = hex::decode(&f.ct).map_err(|_| "文件损坏".to_string())?;
    let tag = hex::decode(&f.tag).map_err(|_| "文件损坏".to_string())?;
    let key = derive_key(password, &salt, f.iters);
    let expect = hmac_sha256(&key, &[&salt, &nonce, &ct]);
    if expect.as_slice() != tag.as_slice() {
        return Err("主密码不对".into());
    }
    chacha20_xor(&key, &nonce, &mut ct);
    let entries: Vec<VaultEntry> =
        serde_json::from_slice(&ct).map_err(|_| "密码本内容损坏".to_string())?;
    Ok((key, salt, entries))
}

pub fn save(cfg_path: &Path, key: &[u8; 32], salt: &[u8], entries: &[VaultEntry]) -> Result<(), String> {
    let text = encrypt_entries(key, salt, entries)?;
    let path = vault_path(cfg_path);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("dat.tmp");
    std::fs::write(&tmp, &text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// 当前盐：从文件读（改密/保存时用）；无文件返回 None
pub fn file_salt(cfg_path: &Path) -> Option<Vec<u8>> {
    let text = std::fs::read_to_string(vault_path(cfg_path)).ok()?;
    let f: VaultFile = serde_json::from_str(&text).ok()?;
    hex::decode(&f.salt).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn entry() -> Vec<VaultEntry> {
        vec![VaultEntry { id: "v1".into(), name: "邮箱".into(), account: "a@b.c".into(), password: "s3cret!密码".into(), note: "n".into(), ts: 1 }]
    }
    #[test]
    fn roundtrip_and_wrong_password() {
        let salt = random_bytes(16);
        let key = derive_key("master-pw", &salt, 1000);
        // encrypt_entries 用正式 ITERS 写文件头，解密按文件头轮数派生——
        // 这里直接验底层往返：同 key 解密、错 key tag 不符
        let text = encrypt_entries(&key, &salt, &entry()).unwrap();
        assert!(!text.contains("s3cret"), "密文不得含明文密码");
        // 文件头 iters=600k，须用同轮数派生的 key 才能解：重派生验证
        let key2 = derive_key("master-pw", &salt, ITERS);
        let text2 = encrypt_entries(&key2, &salt, &entry()).unwrap();
        let (_k, _s, got) = decrypt_file("master-pw", &text2).unwrap();
        assert_eq!(got[0].password, "s3cret!密码");
        assert!(decrypt_file("wrong-pw", &text2).is_err(), "错主密码必须拒绝");
    }
    #[test]
    fn chacha20_rfc8439_vector() {
        // RFC 8439 A.1 向量 1：全零 key/nonce/counter 首块
        let ks = chacha20_block(&[0u8; 32], &[0u8; 12], 0);
        assert_eq!(hex::encode(&ks[..16]), "76b8e0ada0f13d90405d6ae55386bd28");
    }
    #[test]
    fn change_password_old_fails() {
        let salt = random_bytes(16);
        let key = derive_key("old-pw-123", &salt, ITERS);
        let text = encrypt_entries(&key, &salt, &entry()).unwrap();
        let (_k, _s, entries) = decrypt_file("old-pw-123", &text).unwrap();
        let salt2 = random_bytes(16);
        let key2 = derive_key("new-pw-456", &salt2, ITERS);
        let text2 = encrypt_entries(&key2, &salt2, &entries).unwrap();
        assert!(decrypt_file("old-pw-123", &text2).is_err(), "改密后旧密码失效");
        assert!(decrypt_file("new-pw-456", &text2).is_ok());
    }
}
