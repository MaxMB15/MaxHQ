// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The names of files and folders that hold keys, tokens or sign-ins, such
//! as `.env`, `.ssh` and `id_ed25519`. `maxd` asks before an agent's command
//! reads one, and keeps no copy of a file that looks like one.

/// Whether a lower-cased name holds keys or tokens.
pub fn holds_secrets(name: &str) -> bool {
    matches!(
        name,
        ".ssh"
            | ".aws"
            | ".gnupg"
            | ".netrc"
            | ".kube"
            | ".docker"
            | ".git-credentials"
            | ".pgpass"
            | ".npmrc"
            | ".pypirc"
            | ".tauri"
            | ".appstoreconnect"
            | ".terraform.d"
            | ".vault-token"
            | ".claude.json"
            | ".credentials.json"
            | "auth.json"
            | "credentials.toml"
            | "keychains"
            | "credentials"
            | "credentials.json"
            | "secrets"
    ) || name.starts_with(".env")
        || ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"]
            .iter()
            .any(|key| name.starts_with(key))
        || [".pem", ".key", ".p8", ".token"]
            .iter()
            .any(|end| name.ends_with(end))
}

/// Folders [`holds_secrets`] names that a project also uses for code, such
/// as a `secrets` module.
const ALSO_CODE: &[&str] = &["secrets", "credentials", "keychains", ".docker", ".kube"];

/// The ends of names that are code or prose, which is what a `secrets`
/// folder in a project's source holds. A script isn't one, since it can
/// set a token.
const CODE: &[&str] = &[
    "c", "cc", "clj", "cpp", "cs", "css", "cjs", "dart", "erl", "ex", "exs", "fs", "go", "graphql",
    "h", "hpp", "hs", "html", "java", "js", "jsx", "kt", "kts", "lua", "m", "md", "mdx", "mjs",
    "ml", "mm", "nix", "php", "proto", "py", "rb", "rs", "rst", "scala", "scss", "sql", "svelte",
    "swift", "ts", "tsx", "vue", "zig",
];

/// The ends of names that settings and data come under.
const SETTINGS: &[&str] = &[
    "cfg",
    "conf",
    "env",
    "ini",
    "json",
    "plist",
    "properties",
    "toml",
    "txt",
    "xml",
    "yaml",
    "yml",
];

/// Whether the file at `path` in a checkout, with `/` between its parts,
/// looks like it holds a secret by its name or a folder's. It goes past
/// [`holds_secrets`] to the files projects keep theirs in, since a copy that
/// shouldn't be there costs more than one that's missing.
pub fn looks_secret(path: &str) -> bool {
    let path = path.to_lowercase();
    let (folders, name) = path.rsplit_once('/').unwrap_or(("", &path));
    let name = template_of(name);
    let end = name.rsplit_once('.').map_or("", |(_, end)| end);
    let in_one = folders.split('/').any(|folder| {
        holds_secrets(folder) && !(ALSO_CODE.contains(&folder) && CODE.contains(&end))
    });
    in_one || holds_secrets(name) || is_project_secret(name, end) || path.split('/').any(is_passing)
}

/// Whether a lower-cased `name` is one MaxHQ gives a file for the moment it
/// changes places with another. It says nothing of what's in it, which may be
/// a secret's new text, and nobody means to keep it.
pub fn is_passing(name: &str) -> bool {
    name.starts_with(".maxhq-")
        && [".part", ".new", ".old", ".aside"]
            .iter()
            .any(|end| name.ends_with(end))
}

/// The name to judge the file `name` by. An env file's template, such as
/// `.env.example`, is shared with everyone who has the project and names
/// the settings with no secret in them.
fn template_of(name: &str) -> &str {
    let template = name.starts_with(".env")
        && [".example", ".sample", ".template", ".dist"]
            .iter()
            .any(|end| name.ends_with(end));
    if template {
        "env-template"
    } else {
        name
    }
}

/// Whether a lower-cased file name is one a project or a tool keeps a
/// secret under.
fn is_project_secret(name: &str, end: &str) -> bool {
    let named = matches!(
        name,
        ".dev.vars"
            | "_netrc"
            | ".htpasswd"
            | ".dockercfg"
            | ".boto"
            | ".s3cfg"
            | ".sentryclirc"
            | "kubeconfig"
            | "key.properties"
            | "keystore.properties"
    );
    let kind = matches!(
        end,
        "agekey"
            | "jks"
            | "kdbx"
            | "keystore"
            | "ovpn"
            | "p12"
            | "pfx"
            | "pkcs12"
            | "pkcs8"
            | "ppk"
            | "tfstate"
            | "tfvars"
    );
    // Such as secrets.yml, appsettings.Secrets.json and
    // client_secret_123.json.
    let says_so = SETTINGS.contains(&end)
        && name.split('.').any(|part| {
            matches!(part, "secret" | "secrets" | "credentials" | "creds")
                || ["client_secret", "service-account", "service_account"]
                    .iter()
                    .any(|start| part.starts_with(start))
        });
    named || kind || says_so || name.contains(".tfstate.") || name.ends_with(".tfvars.json")
}

/// How much of a file [`is_private_key`] needs.
pub const KEY_HEAD: usize = 256;

/// Whether a file that starts with `head` is a private key, whatever its
/// name.
pub fn is_private_key(head: &[u8]) -> bool {
    let head = &head[..head.len().min(KEY_HEAD)];
    let Some(first) = head
        .trim_ascii_start()
        .split(|&byte| byte == b'\n' || byte == b'\r')
        .next()
    else {
        return false;
    };
    let says = |words: &[u8]| first.windows(words.len()).any(|at| at == words);
    (first.starts_with(b"-----BEGIN ") && says(b"PRIVATE KEY"))
        || first.starts_with(b"PuTTY-User-Key-File")
        || first.starts_with(b"AGE-SECRET-KEY-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_files_keys_and_sign_ins_look_secret_in_any_folder() {
        for path in [
            ".env",
            "apps/web/.env.production",
            ".envrc",
            "worker/.dev.vars",
            "deploy/id_ed25519",
            "certs/server.PEM",
            "ios/AuthKey_ABC.p8",
            "android/release.jks",
            "android/key.properties",
            ".npmrc",
            "home/.aws/config",
            "infra/prod.tfvars",
            "infra/terraform.tfstate.backup",
            "config/secrets.yml",
            "api/appsettings.Secrets.json",
            "keys/client_secret_123.json",
            "service-account.json",
            "secrets/db_password",
            "secrets/prod.yaml",
            "secrets/deploy.sh",
            ".docker/config.json",
        ] {
            assert!(looks_secret(path), "{path}");
        }
        for pattern in maxhq_protocol::worktrees::DEFAULT_COPIED {
            let file = pattern.replace('*', "local");
            assert!(looks_secret(&file), "{file}");
        }
    }

    #[test]
    fn code_about_secrets_is_code() {
        for path in [
            "src/main.rs",
            "crates/daemon/src/secrets/mod.rs",
            "app/credentials/index.ts",
            ".docker/README.md",
            "src/secret_names.rs",
            "docs/environment.md",
            "tokens.css",
            "package.json",
            "src/credentials.tsx",
            "keyboard.rs",
            ".env.example",
            "apps/web/.env.local.sample",
            ".env.template",
            ".env.dist",
        ] {
            assert!(!looks_secret(path), "{path}");
        }
        assert!(looks_secret(".env.example.local"));
        // A folder that only ever holds keys keeps even code out.
        assert!(looks_secret("home/.ssh/rc.py"));
    }

    #[test]
    fn a_private_key_is_known_by_its_first_line() {
        for head in [
            "-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl",
            "\n-----BEGIN RSA PRIVATE KEY-----\r\nMII",
            "-----BEGIN PRIVATE KEY-----",
            "PuTTY-User-Key-File-3: ssh-ed25519",
            "AGE-SECRET-KEY-1ABC",
        ] {
            assert!(is_private_key(head.as_bytes()), "{head}");
        }
        for head in [
            "",
            "-----BEGIN CERTIFICATE-----\nMII",
            "const PEM: &str = \"-----BEGIN PRIVATE KEY-----\";",
            "-----BEGIN PUBLIC KEY-----\nPRIVATE KEY",
        ] {
            assert!(!is_private_key(head.as_bytes()), "{head}");
        }
    }
}
