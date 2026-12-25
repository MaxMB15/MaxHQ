# Turns a checkout into the variant that keeps the JSON Schema out of every
# build but the protocol's own tests. With `ts` it drops the TypeScript
# exporter's derive too, which only the protocol itself then builds with.
import os, re, subprocess, sys

root, ts = sys.argv[1], sys.argv[2:] == ["ts"]
os.chdir(root)

def edit(path, change):
    text = open(path).read()
    new = change(text)
    assert new != text, path
    open(path, "w").write(new)

if not ts:
    os.makedirs("crates/no-schema/src", exist_ok=True)
    open("crates/no-schema/Cargo.toml", "w").write(
        '[package]\nname = "maxhq-no-schema"\nversion.workspace = true\nedition.workspace = true\n'
        'license.workspace = true\npublish.workspace = true\n\n[lib]\nproc-macro = true\n')
    open("crates/no-schema/src/lib.rs", "w").write(
        "use proc_macro::TokenStream;\n\n"
        "#[proc_macro_derive(JsonSchema)]\npub fn none(_: TokenStream) -> TokenStream {\n    TokenStream::new()\n}\n\n"
        "#[proc_macro_derive(Type, attributes(specta))]\npub fn no_type(_: TokenStream) -> TokenStream {\n    TokenStream::new()\n}\n")
    # The workflow crate's own schemas hold two of the protocol's types, so
    # those keep the real derive.
    edit("crates/protocol/Cargo.toml", lambda t: t.replace(
        "schemars.workspace = true\n", 'schemars.workspace = true\nmaxhq-no-schema = { path = "../no-schema" }\n', 1))
    def keep(text):
        for name in ["NodeStatus", "Tone"]:
            at = text.index(f"pub enum {name} ")
            derive = text.rindex("JsonSchema", 0, at)
            assert at - derive < 400, name
            text = text[:derive] + "schemars::" + text[derive:]
        return text
    edit("crates/protocol/src/workflow.rs", keep)
    files = subprocess.run(["git", "grep", "-l", "use schemars::JsonSchema;", "--", "crates/protocol/src"],
                           capture_output=True, text=True, check=True).stdout.split()
    for path in files:
        edit(path, lambda t: t.replace("use schemars::JsonSchema;", "use crate::schema::JsonSchema;"))
    edit("crates/protocol/src/schema.rs", lambda t: t.replace(
        "use schemars::{schema_for, Schema};", "#[cfg(not(test))]\npub use maxhq_no_schema::JsonSchema;\n"
        "#[cfg(test)]\npub use schemars::JsonSchema;\n#[cfg(test)]\nuse schemars::{schema_for, Schema};").replace(
        "use crate::message", "#[cfg(test)]\nuse crate::message").replace("pub fn ", "#[cfg(test)]\npub fn "))
    os.remove("crates/protocol/tests/generated.rs")
    print(len(files), "files")
else:
    files = subprocess.run(["git", "grep", "-l", "use specta::Type;", "--", "crates/protocol/src"],
                           capture_output=True, text=True, check=True).stdout.split()
    for path in files:
        edit(path, lambda t: t.replace("use specta::Type;", "use maxhq_no_schema::Type;"))
    print(len(files), "files without the TypeScript derive")
