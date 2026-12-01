// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Routes through other hosts: `ProxyJump` hosts, each a login of its own
//! that forwards to the next, and a `ProxyCommand` whose pipes carry the
//! login.

use super::*;

const JUMP1: &str = "jump1.example";
const JUMP2: &str = "jump2.example";

/// What `ssh -G` says about a jump host at `host`.
fn hop(host: &str) -> SshConfig {
    SshConfig {
        user: Some("dev".into()),
        host_name: host.into(),
        strict_host_key_checking: Some("true".into()),
        identity_files: vec!["~/id_ed25519".into()],
        known_hosts_files: vec!["~/known_hosts".into()],
        ..SshConfig::default()
    }
}

/// The devbox behind two jump hosts, jump1 with host key 4 and jump2 with
/// host key 5, which let `dev` in with key 2 and forward. `known_hosts`
/// keeps all three keys.
fn jump_rig() -> Rig {
    let rig = Rig::new();
    for (host, seed) in [(JUMP1, 4), (JUMP2, 5)] {
        let server = Server {
            forwards: true,
            ..Server::new(key(seed), &key(2))
        };
        rig.net.add(host, 22, server);
    }
    rig.resolves("jump1", hop(JUMP1));
    rig.resolves("jump2", hop(JUMP2));
    rig.know(&[(NAME, &key(1)), (JUMP1, &key(4)), (JUMP2, &key(5))]);
    rig
}

/// The devbox's config, through `hops`.
fn through(hops: &[&str]) -> SshConfig {
    SshConfig {
        proxy_jump: hops.iter().map(|hop| (*hop).to_owned()).collect(),
        ..Rig::config("true")
    }
}

#[tokio::test]
async fn a_jump_host_carries_the_login() {
    let rig = jump_rig();
    let config = through(&["jump1"]);
    let conn = rig.dial_with(&config).await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    let again = rig.dial_with(&config).await.unwrap();
    assert_eq!(read_all(again).await, "ran maxd proxy\n");
    // Both logins were reused, and the devbox was reached only through
    // the jump host.
    assert_eq!(rig.net.direct(JUMP1), 1);
    assert_eq!(rig.net.reached(DEVBOX), 1);
    assert_eq!(rig.net.direct(DEVBOX), 0);
}

#[tokio::test]
async fn a_chain_of_jump_hosts_is_followed_in_order() {
    let rig = jump_rig();
    let conn = rig.dial_with(&through(&["jump1", "jump2"])).await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    assert_eq!(rig.net.direct(JUMP1), 1);
    assert_eq!(rig.net.reached(JUMP2), 1);
    assert_eq!(rig.net.direct(JUMP2), 0);
    assert_eq!(rig.net.reached(DEVBOX), 1);
}

#[tokio::test]
async fn a_jump_hosts_own_proxy_jump_is_followed() {
    let rig = jump_rig();
    rig.resolves(
        "jump2",
        SshConfig {
            proxy_jump: vec!["jump1".into()],
            ..hop(JUMP2)
        },
    );
    let conn = rig.dial_with(&through(&["jump2"])).await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    assert_eq!(rig.net.direct(JUMP1), 1);
    assert_eq!(rig.net.direct(JUMP2), 0);
    assert_eq!(rig.net.reached(DEVBOX), 1);
}

#[tokio::test]
async fn jump_hosts_that_name_each_other_are_refused() {
    let rig = jump_rig();
    for (name, host, other) in [("jump1", JUMP1, "jump2"), ("jump2", JUMP2, "jump1")] {
        rig.resolves(
            name,
            SshConfig {
                proxy_jump: vec![other.into()],
                ..hop(host)
            },
        );
    }
    let refused = reason(rig.dial_with(&through(&["jump1"])).await);
    assert_eq!(refused, "the route goes through too many jump hosts");
    assert_eq!(rig.net.direct(JUMP1) + rig.net.direct(JUMP2), 0);
}

#[tokio::test]
async fn a_jump_host_that_doesnt_forward_is_named() {
    let rig = jump_rig();
    rig.net.change(JUMP1, 22, |server| server.forwards = false);
    let refused = reason(rig.dial_with(&through(&["jump1"])).await);
    assert_eq!(refused, "jump host jump1 doesn't allow forwarding");
}

#[tokio::test]
async fn a_jump_hosts_own_host_key_is_checked() {
    let rig = jump_rig();
    rig.know(&[(NAME, &key(1)), (JUMP1, &key(9))]);
    let refused = reason(rig.dial_with(&through(&["jump1"])).await);
    assert_eq!(
        refused,
        "jump host jump1: the host key isn't trusted, so ssh to it once by hand"
    );
    assert_eq!(rig.net.reached(DEVBOX), 0);
}

#[tokio::test]
async fn a_target_the_jump_host_cant_reach_is_named() {
    let rig = jump_rig();
    let config = SshConfig {
        host_name: "nowhere.example".into(),
        ..through(&["jump1"])
    };
    let refused = rig.dial_with(&config).await;
    let Err(err) = refused else {
        panic!("the login went through");
    };
    assert_eq!(
        err.reason,
        "jump host jump1 couldn't reach nowhere.example:2222"
    );
    assert!(err.host_down);
}

#[tokio::test]
async fn a_jump_host_that_isnt_an_ssh_host_is_refused() {
    let rig = jump_rig();
    let refused = reason(rig.dial_with(&through(&["-oProxyCommand=x"])).await);
    assert_eq!(refused, "a jump host isn't an SSH host name");
}

#[test]
fn a_plan_takes_proxy_jump_over_proxy_command() {
    let config = SshConfig {
        user: Some("dev".into()),
        host_name: DEVBOX.into(),
        proxy_jump: vec!["jump1".into(), "jump2".into()],
        proxy_command: Some("nc %h %p".into()),
        ..SshConfig::default()
    };
    let plan = Plan::from_config("devbox", &config, &windows_env()).unwrap();
    assert_eq!(
        plan.proxy,
        Proxy::Jump(vec!["jump1".into(), "jump2".into()])
    );
}

#[test]
fn a_proxy_command_has_its_tokens_filled() {
    let config = SshConfig {
        user: Some("dev".into()),
        host_name: DEVBOX.into(),
        proxy_command: Some("connect %r@%h:%p via %n 100%%".into()),
        ..SshConfig::default()
    };
    let plan = Plan::from_config("box", &config, &windows_env()).unwrap();
    assert_eq!(
        plan.proxy,
        Proxy::Command("connect dev@devbox.example:22 via box 100%".into())
    );

    let unfilled = SshConfig {
        proxy_command: Some("connect %C".into()),
        ..config
    };
    let refused = Plan::from_config("box", &unfilled, &windows_env()).unwrap_err();
    assert_eq!(
        refused.reason,
        "the ProxyCommand has a % token MaxHQ can't fill"
    );
}

/// A command that writes `said` to stderr and fails, in the shell
/// `ProxyCommand`s run in.
#[cfg(unix)]
fn failing(said: &str) -> String {
    format!("sh -c 'echo {said} >&2; exit 1'")
}

#[cfg(windows)]
fn failing(said: &str) -> String {
    format!("echo {said}>&2 & exit 1")
}

#[tokio::test]
async fn a_proxy_command_that_fails_says_why() {
    let rig = Rig::new();
    rig.trust();
    let config = SshConfig {
        proxy_command: Some(failing("the far side said no")),
        ..Rig::config("true")
    };
    let refused = reason(rig.dial_with(&config).await);
    assert_eq!(refused, "the ProxyCommand failed: the far side said no");
    assert_eq!(rig.connections(), 0);
}

/// Runs the devbox's server on a local TCP port, for a `ProxyCommand` to
/// reach, and returns the port.
async fn devbox_on_tcp(rig: &Rig) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let net = Arc::clone(&rig.net);
    let server = Server::new(rig.host_key.clone(), &key(2));
    tokio::spawn(async move {
        if let Ok((stream, _)) = listener.accept().await {
            net.serve(server, stream);
        }
    });
    port
}

/// A `ProxyCommand` that joins its pipes to the local port `%p`, as `nc`
/// would.
#[cfg(unix)]
const BRIDGE: &str = "bash -c 'exec 3<>/dev/tcp/127.0.0.1/%p; cat <&3 & exec cat >&3'";

#[cfg(windows)]
const BRIDGE: &str = concat!(
    "powershell -NoProfile -NonInteractive -Command \"",
    "$c = New-Object Net.Sockets.TcpClient('127.0.0.1', %p); $s = $c.GetStream(); ",
    "$null = [Console]::OpenStandardInput().CopyToAsync($s); ",
    "$s.CopyTo([Console]::OpenStandardOutput())\"",
);

#[tokio::test]
async fn a_proxy_command_carries_the_login() {
    let rig = Rig::new();
    let port = devbox_on_tcp(&rig).await;
    rig.know(&[(&format!("[{DEVBOX}]:{port}"), &rig.host_key)]);
    let config = SshConfig {
        port: Some(port),
        proxy_command: Some(BRIDGE.into()),
        ..Rig::config("true")
    };
    let conn = rig.dial_with(&config).await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    assert_eq!(rig.connections(), 0);
}
